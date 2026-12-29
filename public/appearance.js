// Isolated world, top frame only. The browser releases the preview port
// when the panel closes, even if it disappears without a pagehide event.
(() => {
  if (globalThis.appearanceInstalled && chrome.runtime.id === globalThis.appearanceInstalled) return;
  globalThis.appearanceInstalled = chrome.runtime.id;
  const sheet = new CSSStyleSheet();
  let saved = '';
  let preview;
  let revision = 0;
  function paint(css) {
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
