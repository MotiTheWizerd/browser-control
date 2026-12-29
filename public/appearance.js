// Isolated world, top frame only. The browser releases the preview port
// when the panel closes, even if it disappears without a pagehide event.
(() => {
  if (globalThis.appearanceInstalled && chrome.runtime.id === globalThis.appearanceInstalled) return;
  globalThis.appearanceInstalled = chrome.runtime.id;
  const sheet = new CSSStyleSheet();
  let saved = '';
  let preview;
  let revision = 0;
  // Match labels in the isolated world, including nested spans and SVG icons.
  const buttons = 'button, summary, [role="button"]';
  const marker = 'data-quill-button';
  function label(el) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('svg, [aria-hidden="true"], [hidden]').forEach(child => child.remove());
    return (copy.textContent.trim() || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').toLowerCase();
  }
  globalThis.quillButtonLabels = () => Array.from(document.querySelectorAll(buttons), label);
  let labels = new Set();
  function updateButton(el) {
    const name = el.matches(buttons) ? label(el) : '';
    if (labels.has(name)) el.setAttribute(marker, name);
    else el.removeAttribute(marker);
  }
  const observer = new MutationObserver(changes => {
    const dirty = new Set();
    for (const change of changes) {
      const target = change.target.nodeType === Node.TEXT_NODE ? change.target.parentElement : change.target;
      const button = target?.closest(buttons + ', [' + marker + ']');
      if (button) dirty.add(button);
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(buttons)) dirty.add(node);
        node.querySelectorAll(buttons).forEach(el => dirty.add(el));
      }
    }
    dirty.forEach(updateButton);
  });
  function paint(css) {
    observer.disconnect();
    const previous = labels;
    labels = new Set(Array.from(css.matchAll(/data-quill-button="([^"]+)"/g), m => m[1]));
    if (previous.size) document.querySelectorAll('[' + marker + ']').forEach(el => el.removeAttribute(marker));
    if (labels.size) document.querySelectorAll(buttons).forEach(updateButton);
    if (labels.size) observer.observe(document, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['aria-label', 'role'] });

    sheet.replaceSync(css);
    if (css && !document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets.push(sheet);
    if (!css) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
  }
  async function refresh() {
    const request = ++revision;
    const css = await chrome.runtime.sendMessage({ type: 'appearance.read' }).catch(() => undefined);
    if (request !== revision || typeof css !== 'string') return;
    saved = css;
    if (!preview && (css || sheet.cssRules.length)) paint(css);
  }
  chrome.runtime.onMessage.addListener(message => {
    if (message.type === 'appearance.refresh') void refresh();
  });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'appearance') return;
    port.onMessage.addListener(({ css }) => {
      if (preview && preview !== port) preview.disconnect();
      preview = port;
      paint(css);
      port.postMessage('applied');
    });
    port.onDisconnect.addListener(() => {
      if (preview !== port) return;
      preview = undefined;
      paint(saved);
      void refresh();
    });
  });
  window.addEventListener('pageshow', e => { if (e.persisted) void refresh(); });
  void refresh();
})();
