import { compileDesign, designPrompt, styleKey } from '../shared/styles.js';
import { ChatError, streamReply, type Selection } from './chat-api.js';
import { readCredential } from './credentials.js';
import { sourceWindow } from './source.js';

// Runs only for a preview request. No innerText, URLs or field values.
function inspectDesign(expectedHost: string) {
  if (location.hostname !== expectedHost) return;
  const names = new Set<string>(['html', 'body']);
  const elements = document.getElementsByTagName('*');
  for (let i = 0; i < Math.min(elements.length, 4000); i++) {
    const el = elements[i];
    if (!(el instanceof HTMLElement) || !el.closest('body') || el.matches('script,style,noscript')) continue;
    names.add(el.localName);
    if (names.size > 400) continue;
    if (/^[a-zA-Z_][\w-]{0,63}$/.test(el.id)) names.add('#' + el.id);
    for (const name of Array.from(el.classList).slice(0, 5)) {
      if (/^[a-zA-Z_][\w-]{0,63}$/.test(name)) names.add('.' + name);
    }
  }
  return [...names].slice(0, 500);
}

export function setupDesigner(selection: () => Selection) {
  const button = (id: string) => document.querySelector<HTMLButtonElement>('#design-' + id)!;
  const dialog = document.querySelector<HTMLDialogElement>('#designer')!;
  const request = document.querySelector<HTMLTextAreaElement>('#design-request')!;
  const status = document.querySelector('#design-status')!;
  const details = document.querySelector('#design-rules')!;
  const save = button('save'), cancel = button('cancel'), remove = button('remove');
  let host = '';
  let tabId: number;
  let saved: ReturnType<typeof compileDesign> | undefined;
  let draft: typeof saved;
  let controller: AbortController | undefined;
  let port: chrome.runtime.Port | undefined;

  async function active() {
    const [tab] = await chrome.tabs.query({ active: true, windowId: await sourceWindow });
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) throw new ChatError('Open a website to customize it.');
    return { id: tab.id, host: new URL(tab.url).hostname };
  }

  function render() {
    details.textContent = (draft ?? saved)?.css.replaceAll(' !important', '') ?? '';
    save.hidden = cancel.hidden = !draft;
    remove.hidden = !saved || !!draft;
    for (const b of [save, cancel, remove, button('preview')]) b.disabled = !!controller || !host;
  }

  function discard() {
    port?.disconnect();
    port = draft = undefined;
    render();
    status.textContent = saved ? 'Saved changes active.' : '';
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (controller) return;
    const task = controller = new AbortController();
    render();
    try {
      await action(task.signal);
    } catch (error) {
      if (!task.signal.aborted) status.textContent = error instanceof ChatError ? error.message
        : 'Could not customize this page. Reload the website and try again.';
    } finally {
      if (controller === task) {
        controller = undefined;
        render();
      }
    }
  }

  document.querySelector('#customize')!.addEventListener('click', () => {
    host = request.value = '';
    saved = undefined;
    document.querySelector('#design-host')!.textContent = '';
    status.textContent = '';
    dialog.showModal();
    request.focus();
    void run(async signal => {
      const tab = await active();
      const key = styleKey(tab.host);
      const rules = (await chrome.storage.local.get(key))[key];
      signal.throwIfAborted();
      host = tab.host;
      tabId = tab.id;
      document.querySelector('#design-host')!.textContent = host;
      saved = rules ? compileDesign(rules) : undefined;
      discard();
    });
  });

  async function checkTab(signal: AbortSignal) {
    const tab = await active();
    signal.throwIfAborted();
    if (tab.id !== tabId || tab.host !== host) throw new ChatError('Switch back to the original tab or reopen Customize.');
  }

  async function preview(signal: AbortSignal) {
    await checkTab(signal);
    const model = selection();
    const key = await readCredential(model.provider);
    if (!key || !model.model) throw new ChatError('Choose a model and API key in Settings first.');
    status.textContent = 'Preparing preview…';
    const target = { tabId };
    // Install on tabs already open when the extension was updated.
    await chrome.scripting.executeScript({ target, files: ['appearance.js'] });
    const [page] = await chrome.scripting.executeScript({ target, func: inspectDesign, args: [host] });
    await checkTab(signal);
    if (!page?.documentId || !page.result) throw new ChatError('Cannot inspect this page.');
    const rules = (draft ?? saved)?.rules ?? [];
    const data = JSON.stringify({ host, selectors: page.result, rules });
    const content = designPrompt + '\nSite data: ' + data + '\nUser request: ' + request.value.trim();
    let response = '';
    for await (const chunk of streamReply(model, key, [{ role: 'user', content }], signal)) {
      response += chunk;
      if (response.length > 20000) throw new ChatError('Try a smaller change.');
    }
    const allowed = new Set([...page.result, ...rules.map(r => r.selector)]);
    let design;
    try {
      design = compileDesign(JSON.parse(response.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')), allowed);
    } catch {
      throw new ChatError('No supported design returned. Try a simpler change to color, size, spacing or visibility.');
    }
    await checkTab(signal);
    const connection = chrome.tabs.connect(tabId, { documentId: page.documentId, name: 'appearance' });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { connection.disconnect(); reject(new Error()); }, 3000);
      connection.onDisconnect.addListener(() => {
        clearTimeout(timeout);
        if (port === connection) {
          port = draft = undefined;
          render();
          status.textContent = 'Preview ended. Generate another preview to continue.';
        }
        reject(new Error());
      });
      connection.onMessage.addListener(() => {
        clearTimeout(timeout);
        resolve();
      });
      connection.postMessage({ css: design.css });
    });
    if (signal.aborted) { connection.disconnect(); return; }
    port?.disconnect();
    port = connection;
    draft = design;
    status.textContent = 'Preview active. Review the page, refine your request or save.';
  }

  document.querySelector('#design-form')!.addEventListener('submit', event => {
    event.preventDefault();
    if (host && request.value.trim()) void run(preview);
  });
  save.onclick = () => void run(async signal => {
    await checkTab(signal);
    if (!draft) return;
    const design = draft;
    await chrome.storage.local.set({ [styleKey(host)]: design.rules });
    signal.throwIfAborted();
    saved = design;
    discard();
  });
  remove.onclick = () => void run(async signal => {
    await checkTab(signal);
    await chrome.storage.local.remove(styleKey(host));
    signal.throwIfAborted();
    saved = undefined;
    discard();
    status.textContent = 'Saved changes removed.';
  });
  cancel.onclick = discard;
  button('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    controller?.abort();
    controller = undefined;
    discard();
  };
}
