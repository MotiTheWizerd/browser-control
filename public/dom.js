// Isolated top-frame DOM editor. Model arguments never become selectors or script.
(() => {
  if (globalThis.quillDomReady) return;
  globalThis.quillDomReady = true;
  let nextId = 0;
  let saved = [], pending = [], undo = [], owner, revision = 0;
  const skip = 'script,style,template,noscript,textarea,input,select,iframe,[contenteditable],[role=textbox],[hidden],[aria-hidden=true]';
  const clean = text => text.replace(/\s+/g, ' ').trim().slice(0, 90);
  function title(el) {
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
  function inspect(query, nodes) {
    const hits = [];
    const needle = String(query).trim().toLowerCase();
    const landmarks = 'body,main,article,aside,header,footer,nav,h1,h2,button,summary,[role=button]';
    for (const el of document.querySelectorAll(needle ? 'body,body *' : landmarks)) {
      if (!eligible(el) || !el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible') continue;
      const label = title(el);
      const tag = el.localName;
      const classes = String(el.className).slice(0, 120);
      if (needle && ![tag, label, classes, el.id, el.getAttribute('aria-label') || ''].some(v => v.toLowerCase().includes(needle))) continue;
      const id = String(++nextId);
      nodes.set(id, el);
      hits.push({ id, tag, label, role: el.getAttribute('role'), classes, parent: el.parentElement.localName,
        nearby: title(el.parentElement), background: style.backgroundColor, color: style.color,
        fontSize: style.fontSize, leaf: !el.childElementCount });
      if (hits.length >= 250) break;
    }
    const rank = hit => Number(hit.label.toLowerCase() === needle) * 2 + Number(['button','summary'].includes(hit.tag));
    return hits.sort((a,b) => rank(b) - rank(a)).slice(0, 35);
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
  const observer = new MutationObserver(() => {
    if (saved.some(e => e.node ? !e.node.isConnected : eligible(document.querySelector(e.path))
      && (!e.label || title(document.querySelector(e.path)) === e.label))) restore();
  });
  function restore() {
    observer.disconnect();
    for (const revert of undo.reverse()) revert();
    undo = [];
    const edits = [...saved, ...pending];
    for (const edit of edits) {
      const el = document.querySelector(edit.path);
      edit.node = eligible(el) && el.localName === edit.tag && (!edit.label || title(el) === edit.label) ? el : null;
    }
    for (const edit of edits) if (edit.node) undo.push(apply(edit, edit.node));
    if (saved.length && !pending.length) observer.observe(document, { childList: true, subtree: true });
  }
  async function refresh() {
    const request = ++revision;
    const data = await chrome.runtime.sendMessage({ type: 'dom.read' }).catch(() => undefined);
    if (request !== revision || !Array.isArray(data)) return;
    saved = data;
    if (!pending.length && (saved.length || undo.length)) restore();
  }
  chrome.runtime.onMessage.addListener(message => { if (message.type === 'dom.refresh') void refresh(); });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'dom') return;
    const nodes = new Map();
    port.onMessage.addListener(({ name, args, url }) => {
      try {
        if (url !== location.href) throw Error('Page changed.');
        if (name === 'inspect_dom') return port.postMessage({ output: inspect(args.query, nodes) });
        if (name !== 'edit_dom' || (owner && owner !== port)) throw Error('Another preview is active.');
        for (const [id, el] of nodes) if (!el.isConnected) nodes.delete(id);
        const changes = args.changes.map(({ id, property, value }) => {
          const el = nodes.get(id);
          if (!eligible(el)) throw Error('Inspect the target again.');
          if (property === 'text' && el.childElementCount) throw Error('Choose a leaf text node.');
          const original = [...saved, ...pending].find(e => e.node === el);
          return { node: el, path: path(el), tag: el.localName, property, value,
            label: original?.label ?? (el.matches('button,summary,a,[role=button]') || property === 'text' ? title(el) : '') };
        });
        if (saved.length + pending.length + changes.length > 100) throw Error('Too many edits.');
        owner = port;
        observer.disconnect();
        for (const edit of changes) {
          undo.push(apply(edit, edit.node));
          pending.push(edit);
        }
        const edits = [...saved, ...pending].filter((e,i,all) =>
          !all.slice(i+1).some(other => other.path === e.path && other.property === e.property))
          .map(({ node, ...edit }) => edit);
        const output = changes.map(({ node, property }) => ({ applied: true, tag: node.localName, property,
          actual: property === 'text' ? title(node) : getComputedStyle(node).getPropertyValue(property) }));
        port.postMessage({ edits, output });
      } catch (err) { port.postMessage({ output: { error: err.message } }); }
    });
    port.onDisconnect.addListener(() => {
      if (owner !== port) return;
      owner = undefined;
      pending = [];
      restore();
      void refresh();
    });
  });
  void refresh();
})();
