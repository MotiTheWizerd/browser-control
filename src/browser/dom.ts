import { compileDesign, styleKey } from '../shared/styles.js';
import { BrowserContext, consequentialLink, pause, webUrl, type Target } from './context.js';
import { choice, list, record, Registry, text } from './registry.js';

type Session = { port: chrome.runtime.Port; edits?: unknown[] };
type Reply = { requestId: string; edits?: unknown[]; output?: unknown; approval?: string; destination?: string; error?: string };
const sessions = new Map<string, Session>();

function release(documentId: string) {
  const session = sessions.get(documentId);
  sessions.delete(documentId);
  session?.port.disconnect();
}

async function connect(page: Target) {
  const { tabId, documentId } = page;
  const session = sessions.get(documentId);
  if (session) return session;
  // Also works on pages that were open before the extension was reloaded.
  await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files: ['dom.js'] });
  const port = chrome.tabs.connect(tabId, { name: 'dom', documentId });
  const created: Session = { port };
  sessions.set(documentId, created);
  port.onDisconnect.addListener(() => {
    if (sessions.get(documentId) === created) sessions.delete(documentId);
  });
  return created;
}

function request(session: Session, page: Target, signal: AbortSignal, name: string, args: object, approved = false) {
  signal.throwIfAborted();
  const { port } = session;
  const requestId = crypto.randomUUID();
  return new Promise<Reply>((resolve, reject) => {
    const timer = setTimeout(() => { fail(); release(page.documentId); }, 7000);
    function clear() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(fail);
    }
    function fail() {
      clear();
      reject(Error('Page action interrupted. Check the page before retrying.'));
    }
    function receive(result: Reply) {
      if (result.requestId !== requestId) return;
      clear();
      if (result.edits) session.edits = result.edits;
      if (result.error) reject(Error(result.error));
      else resolve(result);
    }
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(fail);
    signal.addEventListener('abort', fail, { once: true });
    try { port.postMessage({ requestId, name, args, url: page.url, approved }); } catch { fail(); }
  });
}

export function registerDom(registry: Registry, ctx: BrowserContext) {
  async function act(name: string, args: object) {
    const page = await ctx.document();
    const session = await connect(page);
    await ctx.check();
    let result = await request(session, page, ctx.signal, name, args);
    if (result.approval) {
      await ctx.approve(new URL(page.url).host + ' · ' + result.approval);
      await ctx.check();
      result = await request(session, page, ctx.signal, name, args, true);
    }
    if (result.destination) {
      const link = webUrl(result.destination);
      if (!link) throw Error('Unsupported destination.');
      if (consequentialLink(link)) await ctx.approve('Follow a link to ' + link.host + link.pathname.slice(0, 120) + '? It may trigger a site action.');
      await ctx.check();
      await chrome.tabs.update(page.tabId, { url: link.href });
      return ctx.arrive(page.tabId, page.url);
    }
    if (name === 'click' || name === 'press_key') {
      await pause(150, ctx.signal);
      const tab = await chrome.tabs.get(page.tabId);
      if (!tab.active) return { result: result.output, notice: 'Another tab became active. Stop here.' };
      if (tab.url !== page.url || tab.status === 'loading') return { result: result.output, tab: await ctx.arrive(tab.id!, page.url) };
    }
    return result.output;
  }

  const id = text(40);
  registry.add('inspect_dom', 'Find visible elements, controls and ordinary input fields by short label, tag, class or ID substring. Empty query lists landmarks. Returns live node IDs and styles.',
    { query: text(200) }, args => act('inspect_dom', args));
  registry.add('edit_dom', 'Change inspected nodes in a live reversible preview. Supported: background-color/color/border-color (#rrggbb), display (none), font-size/width/max-width/padding/gap/border-radius (px), font-weight (100-900), text-align, margin-inline (auto), text (replace plain leaf text). One entry per property.',
    { changes: list(record({ id, property: text(32), value: text(500) }), 40) }, async args => {
      for (const { property, value } of args.changes) {
        if (property !== 'text') compileDesign([{ selector: 'body', property, value }]);
      }
      return act('edit_dom', args);
    });
  registry.add('click', 'Follow an inspected web link or click an inspected control. The extension requests approval for non-navigation controls.',
    { id }, args => act('click', args));
  registry.add('focus_element', 'Scroll an inspected node into view, focus it or hover over it.', { id, action: choice('show','focus','hover') },
    args => act('focus_element', args));
  registry.add('fill', 'Replace the contents of an inspected ordinary text field or plain text editor. Does not press Enter. Never enter secrets.',
    { id, value: text(10000) }, args => act('fill', args));
  registry.add('select_option', 'Select an option in an inspected dropdown by exact visible label.', { id, label: text(300) }, args => act('select_option', args));
  registry.add('press_key', 'Dispatch a key to an inspected control. Enter may submit a form and requires approval. Some pages ignore synthetic keys.',
    { id, key: choice('Enter','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End') }, args => act('press_key', args));

  registry.add('site_edits', 'Manage local visual changes to the current site. status shows counts, save persists preview, undo drops unsaved edits, reset clears all saved changes including legacy styles.',
    { action: choice('status','save','undo','reset') }, async ({ action }) => {
      const page = await ctx.document();
      const host = new URL(page.url).hostname;
      const key = 'dom:' + host;
      const legacy = styleKey(host);
      const session = sessions.get(page.documentId);
      const prefs = await chrome.storage.local.get([key, legacy]);
      await ctx.check();
      if (action === 'status') return { host, saved: Array.isArray(prefs[key]) ? prefs[key].length : 0,
        legacy: Array.isArray(prefs[legacy]) ? prefs[legacy].length : 0, preview: !!session?.edits };
      if (action === 'reset') {
        await ctx.approve('Remove all saved website changes for ' + host + '?');
        await ctx.check();
        await chrome.storage.local.remove([key, legacy]);
      } else {
        if (!session?.edits) throw Error('No active preview on this page. Use status to check saved edits.');
        if (action === 'save') await chrome.storage.local.set({ [key]: session.edits });
      }
      release(page.documentId);
      return { host, action, completed: true };
    });
}
