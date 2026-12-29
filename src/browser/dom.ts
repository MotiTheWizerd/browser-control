import { compileDesign, styleKey } from '../shared/styles.js';
import { BrowserContext, consequentialLink, pause, webUrl, type Target } from './context.js';
import { captureView } from './pages.js';
import { conditions, operations, type Condition, type TargetRef } from '../shared/controls.js';
import { choice, integer, list, oneOf, record, Registry, text } from './registry.js';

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
    const timer = setTimeout(fail, 14000);
    function clear() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(fail);
    }
    function fail() {
      clear();
      try { port.postMessage({ cancel: requestId }); } catch { /* Disconnected document. */ }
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
    if (name === 'act' && 'action' in args && ['click','double_click','press_key','select','toggle','check','uncheck'].includes(String(args.action))) {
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
  registry.add('replace_text', 'Rename one exact visible label on an inspected control or text element, including nested text. Preserves icons and updates accessible labels. Returns a live preview and a fresh handle. Use site_edits save to persist for this host and verify after reload when requested.',
    { id, from: text(500), to: text(500) }, args => act('replace_text', args));
  registry.add('edit_dom', 'Change inspected nodes in a live reversible preview. Supported: background-color/color/border-color (#rrggbb), display (none), font-size/width/max-width/padding/gap/border-radius (px), font-weight (100-900), text-align, margin-inline (auto), text (for nested labels prefer replace_text). One entry per property.',
    { changes: list(record({ id, property: text(32), value: text(500) }), 40) }, async args => {
      for (const { property, value } of args.changes) {
        if (property !== 'text') compileDesign([{ selector: 'body', property, value }]);
      }
      return act('edit_dom', args);
    });
  const target = oneOf(id, record({ role: text(50), name: text(200), context: text(260), selector: text(180) }),
    record({ capture: text(40), x: integer(0, 32000), y: integer(0, 32000) }));
  registry.add('inspect_page', 'Live map of rendered controls. Filter by role, name/text query and nearby context. Empty strings mean any, offset starts at 0. Returns IDs, roles, names, states, bounds and nextOffset.',
    { query: text(200), role: text(50), context: text(200), offset: integer(0, 10000) }, args => act('inspect_page', args));
  registry.add('act', 'Operate one target: handle string, locator (empty strings for unused fields), or last-resort screenshot point. Value: text to fill or append (type), key, exact option label, numeric slider position, drag destination ID or x,y, resize dx,dy, else empty. Verify the outcome.',
    { target, action: choice(...operations), value: text(10000) }, args => act('act', args));

  async function check(name: string, args: { condition: Condition; target: TargetRef; expected: string; timeout_ms?: number }) {
    if (['loaded','navigation','url_contains'].includes(args.condition)) {
      return ctx.waitForPage(args.condition, args.expected, args.timeout_ms ?? 0);
    }
    if (args.condition === 'visual') return captureView(ctx, { expected: args.expected });
    const result = await act(name, args);
    if (name === 'verify' && result && typeof result === 'object' && 'needsVision' in result && result.needsVision) {
      return captureView(ctx, result);
    }
    return result;
  }
  registry.add('wait_for', 'Wait for an outcome up to 10000 ms. Target a locator for a new menu/dialog or a prior ID for changed. Empty target for loaded, navigation or url_contains. Expected is text/value/URL substring or empty.',
    { target, condition: choice(...conditions), expected: text(500), timeout_ms: integer(1, 10000) }, args => check('wait_for', args));
  registry.add('verify', 'Reinspect one target, returning verified and current state. Expected is text/value/URL substring or empty. Use visual and empty target for a fresh screenshot when the DOM cannot prove the result.',
    { target, condition: choice(...conditions, 'visual'), expected: text(500) }, args => check('verify', args));

  // Earlier clients use these aliases. All interactions share the same resolver.
  registry.add('click', 'Click one inspected ID. Prefer act.', { id }, args => act('act', { target: args.id, action: 'click', value: '' }));
  registry.add('focus_element', 'Show, focus or hover an inspected ID.', { id, action: choice('show','focus','hover') },
    args => act('act', { target: args.id, action: args.action === 'show' ? 'scroll_to' : args.action, value: '' }));
  registry.add('fill', 'Replace ordinary field text without submitting.', { id, value: text(10000) },
    args => act('act', { target: args.id, action: 'fill', value: args.value }));
  registry.add('select_option', 'Select by exact label.', { id, label: text(300) },
    args => act('act', { target: args.id, action: 'select', value: args.label }));
  registry.add('press_key', 'Press a navigation or editing key.', { id, key: text(20) },
    args => act('act', { target: args.id, action: 'press_key', value: args.key }));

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
        if (action === 'save') {
          await chrome.storage.local.set({ [key]: session.edits });
          await request(session, page, ctx.signal, 'commit_preview', {});
        }
      }
      release(page.documentId);
      return { host, action, completed: true };
    });
}
