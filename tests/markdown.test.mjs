import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMarkdown } from '../dist/popup/markdown.js';

test('formats a Reddit summary with headings, emphasis and list items', () => {
  const html = formatMarkdown('### Post summary\n\nA **claim**.\n\n- *Agreement*\n- Disagreement');
  assert.match(html, /<h3>Post summary<\/h3>/);
  assert.match(html, /<strong>claim<\/strong>/);
  assert.match(html, /<li><em>Agreement<\/em><\/li>/);
  assert.match(html, /<li>Disagreement<\/li>/);
});

test('renders quotes, code and tables without treating code as HTML', () => {
  const html = formatMarkdown('> Quote\n\n```html\n<button>Go</button>\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  assert.match(html, /<blockquote>/);
  assert.match(html, /<pre><code class="language-html">&lt;button&gt;Go&lt;\/button&gt;/);
  assert.match(html, /<td>2<\/td>/);
});

test('renders link text and image descriptions without enabling raw HTML or external embeds', () => {
  const html = formatMarkdown([
    '<script>alert(1)</script><img src=x onerror=alert(1)>',
    '![alt text](https://example.com/track.png)',
    '[no](javascript:alert(1)) [local](file:///example) [relative](/settings)',
    '[page](https://www.reddit.com/)',
  ].join('\n\n'));
  assert.doesNotMatch(html, /<(?:img|script)\b|track\.png/);
  assert.match(html, /alt text/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html, /href="https:\/\/www.reddit.com\/" target="_blank" rel="noopener noreferrer"/);
});
