import assert from 'node:assert/strict';
import test from 'node:test';
import { compileDesign, styleKey } from '../dist/shared/styles.js';

const rule = { selector: '.sidebar', property: 'display', value: 'none' };

test('site styles round-trip and only address the exact host', () => {
  const design = compileDesign([rule, { selector: 'body', property: 'color', value: '#abcdef' }]);
  assert.equal(design.css, '.sidebar { display: none !important; }\nbody { color: #abcdef !important; }');
  assert.deepEqual(compileDesign(JSON.parse(JSON.stringify(design.rules))), design);
  assert.notEqual(styleKey('example.org'), styleKey('www.example.org'));
});

test('site styles reject unlisted targets, arbitrary CSS and resource loads', () => {
  assert.throws(() => compileDesign([rule], new Set(['body'])));
  for (const invalid of [
    { selector: 'body, *' }, { selector: 'input[value]' }, { selector: 'a:visited' },
    { selector: 'body{}@import' }, { value: 'none;position:fixed' },
    { property: 'background-image', value: 'url(https://example.org)' },
    { property: 'color', value: 'var(--custom)' }, { property: 'content', value: 'hello' },
    { property: 'constructor' }, { value: ['none'] },
  ]) assert.throws(() => compileDesign([rule, { ...rule, ...invalid }]));
  for (const invalid of [null, [], Array(61).fill(rule)]) assert.throws(() => compileDesign(invalid));
});

test('named buttons compile to constrained label targets', () => {
  const named = { ...rule, selector: 'button:code' };
  assert.match(compileDesign([named]).css, /data-quill-button="code"/);
  assert.throws(() => compileDesign([named], new Set(['button:other'])));
  assert.throws(() => compileDesign([{ ...rule, selector: 'button:x"], body' }]));
});
