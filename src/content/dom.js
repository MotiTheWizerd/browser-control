import { Labels, makeLabel } from './labels.ts';
import { safe } from './targets.ts';
import { Controller } from './actions.ts';

// Isolated top-frame editor. Only the locator resolver accepts CSS selectors.
(() => {
  if (globalThis.quillDomReady) return;
  globalThis.quillDomReady = true;
  const labels = new Labels();
  let saved = [], pending = [], undo = [], owner, revision = 0;
  const skip = 'script,style,template,noscript,textarea,input,select,iframe,[contenteditable],[role=textbox],[hidden],[aria-hidden=true]';
  const clean = text => text.replace(/\s+/g, ' ').trim().slice(0, 90);
  function title(el) {
    if (el.closest(skip)) return '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        return node.matches(skip) || getComputedStyle(node).display === 'none'
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      },
    });
    let text = '';
    for (let node = walker.nextNode(); node && text.length < 90; node = walker.nextNode()) {
      if (getComputedStyle(node.parentElement).visibility === 'visible') text += ' ' + node.data.trim();
    }
    return clean(text) || clean(el.getAttribute('aria-label') || '');
  }
  const eligible = el => el instanceof HTMLElement && document.body?.contains(el) && !el.closest(skip);
  function path(el) {
    const parts = [];
    while (el && el !== document.body) {
      if (el.id && document.getElementById(el.id) === el && /^[a-zA-Z_][\w-]{0,80}$/.test(el.id)) {
        parts.unshift('#' + el.id);
        break;
      }
      let n = 1;
      for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === el.localName) n++;
      parts.unshift(CSS.escape(el.localName) + ':nth-of-type(' + n + ')');
      el = el.parentElement;
    }
    if (el === document.body) parts.unshift('body');
    return parts.join('>');
  }
  function field(el) {
    return el.matches('textarea,select,input:not([type]),input[type=text],input[type=search],input[type=url],input[type=tel],input[type=email],[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only]');
  }
  function caption(el) {
    if (eligible(el)) return title(el);
    return clean(el.getAttribute('aria-label') || (el.labels?.[0] && title(el.labels[0])) || el.getAttribute('placeholder') || el.name || el.type || el.localName);
  }
  function inspect(query, targets) {
    const hits = [];
    const needle = String(query).trim().toLowerCase();
    const landmarks = 'body,main,article,aside,header,footer,nav,h1,h2,button,summary,[role=button],input,textarea,select,[contenteditable]';
    for (const el of document.querySelectorAll(needle ? 'body,body *' : landmarks)) {
      if (!safe(el) || !el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible') continue;
      const label = caption(el);
      const tag = el.localName;
      const classes = String(el.className).slice(0, 120);
      if (needle && ![tag, label, classes, el.id, el.getAttribute('aria-label') || ''].some(v => v.toLowerCase().includes(needle))) continue;
      hits.push({ el, tag, label, field: field(el) || undefined, type: el.type,
        options: el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 25).map(o => clean(o.label)) : undefined,
        role: el.getAttribute('role'), classes, parent: el.parentElement.localName,
        nearby: title(el.parentElement), background: style.backgroundColor, color: style.color,
        fontSize: style.fontSize, leaf: !el.childElementCount });
      if (hits.length >= 250) break;
    }
    const rank = hit => Number(hit.label.toLowerCase() === needle) * 2 + Number(['button','summary'].includes(hit.tag));
    return hits.sort((a,b) => rank(b) - rank(a)).slice(0, 35).map(({ el, ...hit }) => {
      return { id: targets.remember(el), ...hit };
    });
  }
  function apply(edit, el) {
    const { property, value } = edit;
    if (property === 'text') {
      const old = el.textContent;
      el.textContent = value;
      return () => { if (!el.childElementCount && el.textContent === value) el.textContent = old; };
    }
    const old = el.style.getPropertyValue(property), priority = el.style.getPropertyPriority(property);
    el.style.setProperty(property, value, 'important');
    const set = el.style.getPropertyValue(property);
    return () => { if (el.style.getPropertyValue(property) === set) el.style.setProperty(property, old, priority); };
  }
  function merged() {
    const edits = new Map();
    for (const e of [...saved, ...pending]) {
      const key = e.scope ? ['label', e.scope, e.label] : [e.property, e.path];
      edits.set(JSON.stringify(key), e);
    }
    return Array.from(edits.values());
  }
  const observer = new MutationObserver(() => {
    if (saved.some(e => !e.scope && (e.node ? !e.node.isConnected : eligible(document.querySelector(e.path))
      && (!e.label || title(document.querySelector(e.path)) === e.label)))) restore();
  });
  function restore() {
    observer.disconnect();
    labels.reset();
    for (const revert of undo.reverse()) revert();
    undo = [];
    const edits = merged().filter(e => !e.scope);
    for (const edit of edits) {
      const el = document.querySelector(edit.path);
      edit.node = eligible(el) && el.localName === edit.tag && (!edit.label || title(el) === edit.label) ? el : null;
    }
    for (const edit of edits) if (edit.node) undo.push(apply(edit, edit.node));
    labels.reset(merged().filter(e => e.scope));
    if (edits.length && !pending.length) observer.observe(document, { childList: true, subtree: true });
  }
  async function refresh() {
    const request = ++revision;
    const data = await chrome.runtime.sendMessage({ type: 'dom.read' }).catch(() => undefined);
    if (request !== revision || !Array.isArray(data)) return;
    const changed = saved.length || data.length || undo.length;
    saved = data;
    if (!pending.length && changed) restore();
  }
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });
  chrome.runtime.onMessage.addListener(message => { if (message.type === 'dom.refresh') void refresh(); });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'dom') return;
    const controller = new Controller();
    const active = new Map();
    port.onMessage.addListener(async ({ requestId, name, args, url, approved, cancel }) => {
      if (cancel) { active.get(cancel)?.abort(); return; }
      const task = new AbortController();
      active.set(requestId, task);
      const run = { url, signal: task.signal };
      try {
        if (url !== location.href) throw Error('Page changed.');
        // A storage change arrives asynchronously. Commit the same snapshot
        // in this document before releasing the preview port, so disconnect
        // cannot briefly restore an older version of the page.
        if (name === 'commit_preview') {
          if (owner !== port || !pending.length) throw Error('The preview has ended. Check saved site edits.');
          revision++;
          saved = merged();
          pending = [];
          owner = undefined;
          restore();
          return port.postMessage({ requestId, output: { saved: saved.length } });
        }
        if (name === 'inspect_dom') return port.postMessage({ requestId, output: inspect(args.query, controller.targets) });
        if (name === 'inspect_page') return port.postMessage({ requestId, output: controller.targets.inspect(args) });
        if (name === 'verify' || name === 'wait_for') {
          const output = await controller.check(args, run);
          if (!task.signal.aborted) port.postMessage({ requestId, output });
          return;
        }
        if (name === 'act') {
          const result = await controller.act(args, approved, run);
          if (!task.signal.aborted) port.postMessage({ requestId, ...result });
          return;
        }
        if (name !== 'edit_dom' && name !== 'replace_text') throw Error('Unknown action.');
        if (owner && owner !== port) throw Error('Another preview is active.');
        const requested = name === 'replace_text' ? [{ id: args.id, property: 'text', value: args.to }] : args.changes;
        const changes = requested.map(({ id, property, value }) => {
          const el = controller.targets.resolve(id, true);
          if (!eligible(el)) throw Error('Inspect the target again.');
          if (property === 'text' && (name === 'replace_text' || el.childElementCount || (value.trim() && title(el)))) {
            const expected = args.from ?? (el.childElementCount ? title(el) : el.textContent.trim());
            return makeLabel(el, expected, value, path, merged());
          }
          const original = [...saved, ...pending].find(e => e.node === el);
          return { node: el, path: path(el), tag: el.localName, property, value,
            label: original?.label ?? (el.matches('button,summary,a,[role=button]') || property === 'text' ? title(el) : '') };
        });
        if (saved.length + pending.length + changes.length > 100) throw Error('Too many edits.');
        owner = port;
        observer.disconnect();
        for (const edit of changes) {
          if (!edit.scope) undo.push(apply(edit, edit.node));
          pending.push(edit);
        }
        const rules = merged();
        if (changes.some(e => e.scope)) labels.reset(rules.filter(e => e.scope));
        const edits = rules.map(({ node, ...edit }) => edit);
        const output = changes.map(edit => {
          const { node, property, scope } = edit;
          if (scope) {
            const observed = node && controller.targets.describe(node);
            const actual = labels.read(edit);
            return { applied: actual === edit.value, preview: true, actual, observed };
          }
          return { applied: true, tag: node.localName, property,
            actual: property === 'text' ? title(node) : getComputedStyle(node).getPropertyValue(property) };
        });
        port.postMessage({ requestId, edits, output: name === 'replace_text' ? output[0] : output });
      } catch (err) {
        if (!task.signal.aborted) port.postMessage({ requestId, error: err.message });
      } finally { active.delete(requestId); }
    });
    port.onDisconnect.addListener(() => {
      for (const task of active.values()) task.abort();
      if (owner !== port) return;
      owner = undefined;
      pending = [];
      restore();
      void refresh();
    });
  });
  void refresh();
})();
