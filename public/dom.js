// Isolated top-frame DOM editor. Model arguments never become selectors or script.
(() => {
  if (globalThis.quillDomReady) return;
  globalThis.quillDomReady = true;
  let nextId = 0;
  const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36) + '-';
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
  function sensitive(el) {
    const metadata = [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), el.getAttribute('placeholder'),
      el.getAttribute('aria-label'), el.getAttribute('type')].join(' ');
    return /password|passcode|one.time|otp|cc-|credit|card.?number|cvc|cvv|secret|token|api.?key|auth.?code|payment/i.test(metadata);
  }
  function available(el) {
    if (!(el instanceof HTMLElement) || !document.body.contains(el) || el.closest('[hidden],[aria-hidden=true],[inert]')) return false;
    const control = field(el) || el.matches('input[type=checkbox],input[type=radio],input[type=submit],input[type=button]');
    return control ? !sensitive(el) : eligible(el);
  }
  function caption(el) {
    if (eligible(el)) return title(el);
    return clean(el.getAttribute('aria-label') || (el.labels?.[0] && title(el.labels[0])) || el.getAttribute('placeholder') || el.name || el.type || el.localName);
  }
  function interact(name, args, el, approved, approval) {
    if (!available(el) || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') throw Error('Inspect the visible control again.');
    if (el.matches(':disabled,[aria-disabled=true]')) throw Error('Control disabled.');
    const { key, value, action } = args;
    const label = caption(el);
    if (approved && (approval?.el !== el || approval.name !== name || approval.href !== el.closest('a[href]')?.href)) throw Error('Control changed. Inspect again.');
    if (name === 'click' || name === 'press_key' && key === 'Enter') {
      const link = name === 'click' && el.closest('a[href]');
      if (link) {
        const url = new URL(link.href);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Unsupported link.');
        if (!link.hasAttribute('download') && !/delete|unsubscribe|logout|signout|confirm|purchase|checkout|submit|publish/i.test(label)) {
          return { destination: url.href };
        }
      }
      if (!el.matches('summary') || key === 'Enter' || link) {
        const description = (name === 'click' ? 'Click' : 'Press Enter on') + ' “' + (label || el.localName) + '”? This can trigger a site action.';
        if (!approved) return { approval: description };
        if (approval?.el !== el || approval.description !== description || approval.name !== name) throw Error('Control changed. Inspect again.');
      }
    }
    if (name === 'focus_element') {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      if (action === 'focus') el.focus();
      if (action === 'hover') {
        for (const type of ['mouseover','mouseenter','mousemove']) el.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter' }));
      }
      return { output: { action, label, focused: document.activeElement === el } };
    }
    if (name === 'click') {
      el.click();
      return { output: { dispatched: 'click', label, expanded: el.getAttribute('aria-expanded'), checked: el.checked } };
    }
    if (name === 'press_key') {
      el.focus();
      const proceed = el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
      if (proceed && key === 'Enter' && el instanceof HTMLInputElement && el.form) el.form.requestSubmit();
      el.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }));
      return { output: { dispatched: key, prevented: !proceed } };
    }
    if (!field(el) || el.readOnly) throw Error('Choose an ordinary editable field.');
    if (name === 'select_option') {
      if (!(el instanceof HTMLSelectElement)) throw Error('Inspect a select element.');
      const match = Array.from(el.options).find(option => !option.disabled && option.label === args.label);
      if (!match) throw Error('No matching option.');
      el.value = match.value;
    } else if (name === 'fill') {
      el.focus();
      if (el.isContentEditable) {
        if (el.querySelector('input,textarea,button,iframe,select,img')) throw Error('This editor contains other controls.');
        el.textContent = value;
      } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const prototype = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
      } else throw Error('Use select_option for a dropdown.');
    } else throw Error('Unknown action.');
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { output: { updated: name === 'fill' ? (el.isContentEditable ? el.textContent : el.value) === value : el.selectedOptions[0]?.label === args.label } };
  }
  function inspect(query, nodes) {
    if (nodes.size > 500) nodes.clear();
    const hits = [];
    const needle = String(query).trim().toLowerCase();
    const landmarks = 'body,main,article,aside,header,footer,nav,h1,h2,button,summary,[role=button],input,textarea,select,[contenteditable]';
    for (const el of document.querySelectorAll(needle ? 'body,body *' : landmarks)) {
      if (!available(el) || !el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible') continue;
      const label = caption(el);
      const tag = el.localName;
      const classes = String(el.className).slice(0, 120);
      if (needle && ![tag, label, classes, el.id, el.getAttribute('aria-label') || ''].some(v => v.toLowerCase().includes(needle))) continue;
      const id = prefix + (++nextId);

      hits.push({ el, id, tag, label, field: field(el) || undefined, type: el.type,
        options: el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 25).map(o => clean(o.label)) : undefined,
        role: el.getAttribute('role'), classes, parent: el.parentElement.localName,
        nearby: title(el.parentElement), background: style.backgroundColor, color: style.color,
        fontSize: style.fontSize, leaf: !el.childElementCount });
      if (hits.length >= 250) break;
    }
    const rank = hit => Number(hit.label.toLowerCase() === needle) * 2 + Number(['button','summary'].includes(hit.tag));
    return hits.sort((a,b) => rank(b) - rank(a)).slice(0, 35).map(({ el, ...hit }) => {
      nodes.set(hit.id, el);
      return hit;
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
    let approval;
    port.onMessage.addListener(({ requestId, name, args, url, approved }) => {
      try {
        if (url !== location.href) throw Error('Page changed.');
        if (name === 'inspect_dom') return port.postMessage({ requestId, output: inspect(args.query, nodes) });
        if (name !== 'edit_dom') {
          const el = nodes.get(args.id);
          const result = interact(name, args, el, approved, approval);
          approval = result.approval ? { el, name, href: el.closest('a[href]')?.href, description: result.approval } : undefined;
          return port.postMessage({ requestId, ...result });
        }
        if (owner && owner !== port) throw Error('Another preview is active.');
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
        port.postMessage({ requestId, edits, output });
      } catch (err) { port.postMessage({ requestId, error: err.message }); }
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
