import assert from 'node:assert/strict';
import test from 'node:test';
const nodes = {};
globalThis.document = { querySelector: key => nodes[key] ??= {} };
globalThis.location = { hash: '#7' };
let onActivated, onUpdated;
let url = 'https://www.reddit.com/';
globalThis.chrome = {
  tabs: {
    query: async args => { assert.equal(args.windowId, 7); return [{ id: 42, url }]; },
    onActivated: { addListener: fn => { onActivated = fn; } },
    onUpdated: { addListener: fn => { onUpdated = fn; } },
  },
  windows: { onRemoved: { addListener() {} } },
};
const { docked } = await import('../dist/popup/source.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
test('pop-out follows only its parent window without reading page contents', async () => {
  assert.equal(docked, false);
  await tick();
  assert.equal(nodes['#site'].textContent, 'www.reddit.com');
  url = 'https://www.reddit.com/r/test/comments/abc1/title/';
  await onUpdated(42, { status: 'complete' }, { active: true, windowId: 7 });
  await tick();
  assert.equal(nodes['#site'].textContent, 'r/test');
  url = 'https://example.org/page';
  await onActivated({ windowId: 8 });
  await tick();
  assert.equal(nodes['#site'].textContent, 'r/test');
  await onActivated({ windowId: 7 });
  await tick();
  assert.equal(nodes['#site'].textContent, 'example.org');
  url = 'chrome://settings/';
  await onActivated({ windowId: 7 });
  await tick();
  assert.equal(nodes['#site'].textContent, 'Browser page');
});
