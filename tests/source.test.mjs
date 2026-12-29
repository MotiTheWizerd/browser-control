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
let activated;
let navigated;
const reads = [];
globalThis.document = { querySelector: node };
globalThis.location = { hash: '#7' };
globalThis.chrome = {
  tabs: {
    query: async () => [{ id: 7, url }],
    onActivated: { addListener: listener => { activated = listener; } },
    onUpdated: { addListener: listener => { navigated = listener; } },
  },
  windows: { onRemoved: { addListener() {} } },
  scripting: {
    executeScript: async ({ args }) => {
      if (args[0].startsWith('https:')) return [{ result: { site: new URL(url).hostname, text: 'Hello' } }];
      reads.push(args[0]);
      return [{ result: { title: args[0], body: '', media: [], comments: [], readable: 0, shortened: false } }];
    },
  },
};
const { resetSource, sourceContext } = await import('../dist/popup/source.js');
const signal = new AbortController().signal;
async function go(next, id = 7) {
  if (id === 7) url = next;
  await navigated(id, { status: 'complete' }, { id, url: next, active: id === 7, windowId: 7 });
  await new Promise(resolve => setImmediate(resolve));
}
function setThread(checked) {
  node('#use-thread').checked = checked;
  node('#use-thread').dispatchEvent(new Event('change'));
}

test('an open chat follows its tab from the feed into posts', async () => {
  await go(feed);
  assert.equal((await sourceContext(signal)).kind, 'page');
  assert.equal(node('#include').hidden, false);
  await go(first);
  assert.equal(node('#site').textContent, 'r/one');
  assert.equal(node('#include').hidden, false);
  assert.equal((await sourceContext(signal)).postId, 'abc1');
  await go(second, 8);
  assert.equal(node('#site').textContent, 'r/one', 'other tabs are ignored');
  await go(second);
  assert.equal((await sourceContext(signal)).postId, 'abc2');
  assert.deepEqual(reads, ['abc1', 'abc2']);
});

test('unchecking Include thread survives navigation until a new chat', async () => {
  setThread(false);
  await go(first);
  assert.equal(await sourceContext(signal), undefined);
  resetSource('new');
  assert.equal((await sourceContext(signal)).postId, 'abc1');
});

test('pop-out follows the parent window across sites and skips internal pages', async () => {
  url = 'https://example.org/article';
  await activated({ windowId: 7 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(node('#site').textContent, 'example.org');
  assert.equal(node('#include-images').hidden, true);
  assert.equal(JSON.parse((await sourceContext(signal)).data).text, 'Hello');
  setThread(false);
  await go('https://example.net/');
  assert.equal(await sourceContext(signal), undefined);
  await go('chrome://settings/');
  assert.equal(node('#include').hidden, true);
  assert.match(node('#site').textContent, /not shared/);
  assert.equal(await sourceContext(signal), undefined);
});
