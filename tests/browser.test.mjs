import assert from 'node:assert/strict';
import test from 'node:test';
import { browserAgent } from '../dist/browser/index.js';
import { Registry, text } from '../dist/browser/registry.js';
import { streamReply } from '../dist/popup/chat-api.js';
import { SearchTurn } from '../dist/popup/web-search.js';

async function setup(approve = async () => { throw Error('declined'); }) {
  const tabs = [
    { id: 1, url: 'https://chatgpt.com/a?unique_field_729', windowId: 4, active: true },
    { id: 2, url: 'https://www.reddit.com/r/test/', windowId: 4, active: false, title: 'Discussion' },
    { id: 3, url: 'https://reddit.com.evil.example/', windowId: 4, active: false },
    { id: 4, url: 'https://www.reddit.com/', windowId: 7, active: true },
  ];
  const reads = [];
  const controller = new AbortController();
  globalThis.chrome = {
    tabs: {
      query: async ({ windowId, active }) => tabs.filter(t => t.windowId === windowId && (!active || t.active)),
      get: async id => tabs.find(t => t.id === id),
      update: async (id, props) => {
        if (props.active) for (const tab of tabs) if (tab.windowId === 4) tab.active = tab.id === id;
        return Object.assign(await chrome.tabs.get(id), props);
      },
      create: async props => {
        const tab = { ...props, id: tabs.length + 1 };
        tabs.push(tab);
        return chrome.tabs.update(tab.id, props);
      },
    },
    scripting: { executeScript: async ({ target, args }) => {
      const tab = await chrome.tabs.get(target.tabId);
      if (!args) return [{ documentId: 'doc' + tab.id, result: tab.url }];
      assert.deepEqual(target.documentIds, ['doc' + tab.id]);
      reads.push(tab.id);
      return [{ result: { text: 'example' + tab.id } }];
    } },
  };
  const { agent } = await browserAgent(4, controller.signal, approve, () => {});
  return { agent, controller, reads, tabs };
}

test('domain reuse chooses the correct tab and switches the read target in the same turn', async () => {
  const { agent, tabs, reads } = await setup();
  assert.doesNotMatch(agent.instructions, /unique_field_729/);
  assert.equal((await agent.call('navigate', { url: 'reddit.com', mode: 'reuse' })).id, 2);
  assert.equal(tabs.length, 4);
  assert.deepEqual(reads, []);
  assert.equal((await agent.call('read_page', { mode: 'auto' })).text, 'example2');
  await agent.call('switch_tab', { id: 1 });
  assert.equal((await agent.call('read_page', { mode: 'auto' })).text, 'example1');
  assert.deepEqual(reads, [2, 1]);
});

test('reuse opens a missing domain and navigation works on an unreadable tab', async () => {
  const { tabs } = await setup();
  tabs[0].url = undefined;
  const { agent } = await browserAgent(4, new AbortController().signal, async () => {}, () => {});
  const result = await agent.call('navigate', { url: 'example.org', mode: 'reuse' });
  assert.equal(result.host, 'example.org');
  assert.equal(tabs.length, 5);
});

test('rejects unsupported URLs, unknown tools, cross-window tabs and malformed arguments', async () => {
  const { agent, tabs } = await setup();
  for (const url of ['javascript:alert(1)','data:text/plain,test','chrome://settings/','file:///secret','https://me:password@example.org']) {
    await assert.rejects(agent.call('navigate', { mode: 'current', url }));
  }
  await assert.rejects(agent.call('switch_tab', { id: 4 }));
  await assert.rejects(agent.call('switch_tab', { id: '2' }));
  await assert.rejects(agent.call('tab_action', { action: 'close', approved: true }));
  await assert.rejects(agent.call('arbitrary_script', {}));
  assert.ok(tabs[0].active);
  const registry = new Registry();
  registry.add('x','x',{ name: text() }, async () => {});
  assert.throws(() => registry.add('x','y',{}, async () => {}));
});

test('stop or a manual tab switch blocks subsequent actions', async () => {
  const { agent, controller } = await setup();
  await chrome.tabs.update(2, { active: true });
  await assert.rejects(agent.call('read_page', { mode: 'auto' }), /changed/);
  controller.abort();
  await assert.rejects(agent.call('list_tabs', { query: '' }), /aborted/);
});

test('denied close keeps the tab and approval is rechecked against the original page', async () => {
  const { agent } = await setup();
  await assert.rejects(agent.call('tab_action', { action: 'close' }), /declined/);
  await assert.rejects(agent.call('switch_tab', { id: 2 }), /declined/);
  const changed = await setup(async () => { await chrome.tabs.update(2, { active: true }); });
  await assert.rejects(changed.agent.call('tab_action', { action: 'close' }), /changed/);
});

for (const provider of ['anthropic','openai']) {
  test(provider + ' exposes browser tools with web search off and handles navigation before page reads', async t => {
    const { agent, reads } = await setup();
    const claude = provider === 'anthropic';
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_, opts) => {
      const payload = JSON.parse(opts.body);
      bodies.push(payload);
      assert.ok(payload.tools.some(tool => tool.name === 'navigate'));
      assert.ok(payload.tools.some(tool => tool.name === 'edit_dom'));
      assert.ok(!payload.tools.some(tool => tool.name === 'web_search' || tool.type === 'web_search'));
      const name = bodies.length === 1 ? 'navigate' : 'read_page';
      const input = name === 'navigate' ? { url: 'reddit.com', mode: 'reuse' } : { mode: 'auto' };
      const events = bodies.length === 3
        ? (claude ? [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } }, { type: 'message_stop' }]
          : [{ type: 'response.output_text.delta', delta: 'done' }, { type: 'response.completed' }])
        : (claude ? [{ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name, id: name, input } }, { type: 'message_stop' }]
          : [{ type: 'response.completed', response: { output: [{ type: 'function_call', name, call_id: name, arguments: JSON.stringify(input) }] } }]);
      return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
    });
    const answer = await Array.fromAsync(streamReply({ provider, model: 'test' }, 'fake',
      [{ role: 'user', content: 'Can you move to Reddit and read it?' }], new AbortController().signal,
      undefined, new SearchTurn('off'), undefined, agent));
    assert.deepEqual(answer, ['done']);
    assert.deepEqual(reads, [2]);
    assert.match(JSON.stringify(bodies[2]), /example2/);
    assert.doesNotMatch(JSON.stringify(bodies[0]), /example1|unique_field_729/);
  });
}

test('tab metadata strips URL parameters and fragments from browser-generated titles', async () => {
  const { tabs, agent } = await setup();
  tabs[1].title = 'www.reddit.com/?challenge=private#token';
  const result = await agent.call('list_tabs', { query: 'reddit' });
  assert.equal(result.tabs[0].title, 'www.reddit.com/');
  assert.doesNotMatch(JSON.stringify(result), /challenge|private|token/);
});

test('both providers expose semantic tools with strict target schemas', async () => {
  const { agent } = await setup();
  for (const claude of [false, true]) {
    const tools = agent.registry.definitions(claude);
    for (const name of ['inspect_page', 'act', 'wait_for', 'verify', 'replace_text']) {
      const tool = tools.find(t => t.name === name);
      const schema = claude ? tool.input_schema : tool.parameters;
      assert.equal(schema.additionalProperties, false);
      if (name === 'replace_text') assert.deepEqual(schema.required, ['id', 'from', 'to']);
      else if (name !== 'inspect_page') assert.equal(schema.properties.target.anyOf.length, 3);
    }
  }
  await assert.rejects(agent.call('act', { action: 'click', target: { x: 5, y: 5 }, value: '' }), /handle/);
  await assert.rejects(agent.call('act', { action: 'fill', target: 'id', value: 'x', approved: true }), /Invalid/);
  await assert.rejects(agent.call('act', { action: 'eval', target: 'id', value: '' }), /Choose/);
  await assert.rejects(agent.call('wait_for', { condition: 'enabled', target: 'id', expected: '', timeout_ms: 60000 }), /integer/);
});

test('wait_for requires a completed navigation and invalidates the old document', async () => {
  const { agent, tabs } = await setup();
  tabs[1].status = 'complete';
  await agent.call('switch_tab', { id: 2 });
  const target = '';
  assert.equal((await agent.call('wait_for', { target, condition: 'navigation', expected: '', timeout_ms: 100 })).verified, true);
  assert.equal((await agent.call('verify', { target, condition: 'url_contains', expected: 'wrong-host' })).verified, false);
  tabs[1].status = 'loading';
  const wait = agent.call('wait_for', { target, condition: 'url_contains', expected: '/next', timeout_ms: 1500 });
  setTimeout(() => { tabs[1].status = 'complete'; tabs[1].url = 'https://www.reddit.com/next'; }, 40);
  assert.equal((await wait).verified, true);
  assert.equal((await agent.call('read_page', { mode: 'auto' })).text, 'example2');
});

test('label replacement requires an inspected ID and a bounded literal pair', async () => {
  const { agent } = await setup();
  for (const args of [
    { id: 'handle', to: 'GeePee' },
    { id: 'handle', from: 'ChatGPT', to: 'GeePee', selector: '*' },
    { id: 'handle', from: 'ChatGPT', to: 'x'.repeat(501) },
  ]) await assert.rejects(agent.call('replace_text', args), /Invalid tool arguments|Expected text/);
});
