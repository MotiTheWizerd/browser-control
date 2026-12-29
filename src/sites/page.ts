// Runs in the isolated world of the active tab. Keep all helpers local.
export function readPage(expectedUrl: string) {
  if (location.href !== expectedUrl || !document.body) return;
  const limit = 24000;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      if (node.matches('script,style,noscript,template,input,textarea,select,[contenteditable],[role="textbox"],[aria-hidden="true"]')
        || getComputedStyle(node).display === 'none') return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  let text = '';
  const range = document.createRange();
  for (let node = walker.nextNode(); node && text.length <= limit; node = walker.nextNode()) {
    const value = node.textContent?.trim();
    if (!value || getComputedStyle(node.parentElement!).visibility !== 'visible') continue;
    range.selectNodeContents(node);
    if (!range.getClientRects().length) continue;
    text += (text ? '\n' : '') + value.slice(0, limit + 1);
  }
  if (!text) return;
  return { site: location.hostname, title: document.title.split(/[?#]/, 1)[0].slice(0, 500), text: text.slice(0, limit), shortened: text.length > limit };
}
