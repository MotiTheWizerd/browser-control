import MarkdownIt from '../vendor/markdown-it.mjs';

const parser = new MarkdownIt({ html: false, breaks: true });

// A model response can quote untrusted page text. Only deliberate clicks
// should leave the popup. In particular, never fetch remote Markdown images.
parser.validateLink = href => {
  if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return false;
  const url = new URL(href);
  return !url.username && !url.password;
};
parser.renderer.rules.image = (tokens, index) => parser.utils.escapeHtml(tokens[index].content);
parser.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, index, options);
};

export function formatMarkdown(source: string) {
  return parser.render(source);
}

export function renderReply(node: HTMLElement, source: string) {
  const template = document.createElement('template');
  template.innerHTML = formatMarkdown(source);
  // Keep unchanged blocks in place while the next paragraph streams in.
  const blocks = template.content;
  let old = node.firstChild;
  while (old && blocks.firstChild && old.isEqualNode(blocks.firstChild)) {
    old = old.nextSibling;
    blocks.firstChild.remove();
  }
  while (old) {
    const next = old.nextSibling;
    old.remove();
    old = next;
  }
  node.append(blocks);
}
