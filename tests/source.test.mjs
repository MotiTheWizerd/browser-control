import assert from 'node:assert/strict';
import test from 'node:test';

const nodes = {};
function node(selector) {
  return nodes[selector] ??= Object.assign(new EventTarget(), {
    hidden: selector !== 'textarea', checked: selector === '#use-thread', disabled: false, value: '', textContent: '',
  });
}
const feed = 'https://www.reddit.com/';
const first = 'https://www.reddit.com/r/one/comments/abc1/title/';
const second = 'https://www.reddit.com/r/two/comments/abc2/title/';
let url = feed;
let closed = false;
let navigated;
const reads = [];
globalThis.document = { querySelector: node };
globalThis.location = { hash: '#7' };
globalThis.chrome = {
  tabs: {
    get: async () => { if (closed) throw new Error('No tab'); return { id: 7, url }; },
    onUpdated: { addListener: listener => { navigated = listener; } },
  },
  scripting: {
    executeScript: async ({ args }) => {
      if (closed) throw new Error('No tab');
      reads.push(args[0]);
      return [{ result: { title: args[0], body: '', media: [], comments: [], readable: 0, shortened: false } }];
    },
  },
};
const { resetSource, sourceContext } = await import('../dist/popup/source.js');
const signal = new AbortController().signal;
function go(next, id = 7) {
  if (id === 7) url = next;
  navigated(id, {}, { id, url: next });
}
function setThread(checked) {
  node('#use-thread').checked = checked;
  node('#use-thread').dispatchEvent(new Event('change'));
}

test('an open chat follows its tab from the feed into posts', async () => {
  assert.equal(await sourceContext(signal), undefined);
  assert.equal(node('#include').hidden, true);
  go(first);
  assert.equal(node('#site').textContent, 'r/one');
  assert.equal(node('#include').hidden, false);
  assert.equal((await sourceContext(signal)).postId, 'abc1');
  go(second, 8);
  assert.equal(node('#site').textContent, 'r/one', 'other tabs are ignored');
  go(second);
  assert.equal((await sourceContext(signal)).postId, 'abc2');
  assert.deepEqual(reads, ['abc1', 'abc2']);
});

test('unchecking Include thread survives navigation until a new chat', async () => {
  setThread(false);
  go(first);
  assert.equal(await sourceContext(signal), undefined);
  resetSource('new');
  assert.equal((await sourceContext(signal)).postId, 'abc1');
});

test('leaving the site stops sharing and a closed tab fails visibly', async () => {
  go(undefined);
  assert.equal(node('#include').hidden, true);
  assert.match(node('#site').textContent, /not shared/);
  assert.equal(await sourceContext(signal), undefined);
  go(first);
  closed = true;
  await assert.rejects(sourceContext(signal), /Could not read/);
});
