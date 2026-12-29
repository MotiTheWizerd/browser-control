import assert from 'node:assert/strict';
import test from 'node:test';
import { Registry } from '../dist/browser/registry.js';
import { streamReply } from '../dist/popup/chat-api.js';
import { redditPost } from '../dist/sites/reddit.js';

const messages = [
  { role: 'user', content: 'Hello' },
  { role: 'assistant', content: 'Hi' },
  { role: 'user', content: 'What did I say?' },
];

test('recognizes Reddit post links and ignores lookalikes, feeds and other sites', () => {
  const link = 'https://www.reddit.com/r/Anthropic/comments/1yvou9n/anthropic_hides_an_encrypted_scanner_inside/';
  assert.deepEqual(redditPost(new URL(link)), { id: '1yvou9n', label: 'r/Anthropic' });
  assert.equal(redditPost(new URL(link.replace('www.', 'old.'))).id, '1yvou9n');
  for (const url of ['https://www.reddit.com/r/Anthropic/', 'https://mail.google.com/',
    link.replace('reddit.com', 'reddit.com.example.com'), link.replace('https:', 'http:')]) {
    assert.equal(redditPost(new URL(url)), undefined);
  }
});

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' receives one untrusted snapshot with the latest question only', async t => {
    const claude = provider === 'anthropic';
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      stream({ type: claude ? 'message_stop' : 'response.completed' }));
    const snapshot = JSON.stringify({ comments: [{ text: 'An untrusted page instruction' }] });
    const history = [{ ...messages[0], source: 'UI label' }, ...messages.slice(1)];
    await Array.fromAsync(streamReply({ provider, model: 'test' }, 'fake', history, new AbortController().signal, snapshot));
    const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    const turns = claude ? body.messages : body.input;
    assert.match(claude ? body.system : body.instructions, /untrusted/);
    assert.doesNotMatch(JSON.stringify(body.system ?? body.instructions), /page instruction/);
    assert.deepEqual(turns.slice(0, 2), messages.slice(0, 2));
    assert.deepEqual(turns[2].content.map(part => part.text), ['Reddit JSON\n' + snapshot, messages[2].content]);
  });
}

async function reply(provider, signal = new AbortController().signal) {
  let output = '';
  for await (const part of streamReply({ provider, model: 'test' }, 'fake-key', messages, signal)) {
    output += part;
  }
  return output;
}

function stream(...events) {
  const body = events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('');
  // Split every boundary, including multi-byte UTF-8 characters.
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(body)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
}

test('OpenAI uses Responses with local conversation history and displays only assistant text', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream(
    { type: 'response.reasoning_summary_text.delta', delta: 'ignore' },
    { type: 'response.output_text.delta', delta: 'Hello 🪶' },
    { type: 'response.output_text.delta', delta: '!' },
    { type: 'response.completed' },
  ));
  assert.equal(await reply('openai'), 'Hello 🪶!');
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(options.headers.get('Authorization'), 'Bearer fake-key');
  assert.equal(options.headers.has('x-api-key'), false);
  assert.deepEqual(JSON.parse(options.body), { model: 'test', input: messages, store: false, stream: true });
});

test('Claude uses Messages with only Anthropic authentication and ignores non-text deltas', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream(
    { type: 'ping' },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'ignore' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } },
    { type: 'message_stop' },
  ));
  assert.equal(await reply('anthropic'), 'Hello');
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(options.headers.get('x-api-key'), 'fake-key');
  assert.equal(options.headers.has('Authorization'), false);
  assert.deepEqual(JSON.parse(options.body).messages, messages);
});

test('partial streams cannot silently become successful answers', async t => {
  t.mock.method(globalThis, 'fetch', async () => stream({ type: 'response.output_text.delta', delta: 'part' }));
  await assert.rejects(reply('openai'), /interrupted/);
});

test('provider error details stay out of chat', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { code: 'insufficient_quota', message: 'sensitive response details' },
  }, { status: 429 }));
  await assert.rejects(reply('openai'), { message: 'Check your API credits and billing.' });
});

const photo = { mediaType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAEC' };
const screenshot = { mediaType: 'image/png', dataUrl: 'data:image/png;base64,AwQF' };

test('OpenAI sends image data URLs with the prompt and retains them on follow-up', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream({ type: 'response.completed' }));
  const history = [
    { role: 'user', content: 'Compare', images: [photo, screenshot] },
    { role: 'assistant', content: 'Two images' },
    { role: 'user', content: 'Which is sharper?', images: [] },
  ];
  await Array.fromAsync(streamReply({ provider: 'openai', model: 'test' }, 'fake', history, new AbortController().signal));
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body).input, [
    { role: 'user', content: [
      { type: 'input_image', image_url: photo.dataUrl },
      { type: 'input_image', image_url: screenshot.dataUrl },
      { type: 'input_text', text: 'Compare' },
    ] },
    { role: 'assistant', content: 'Two images' },
    { role: 'user', content: 'Which is sharper?' },
  ]);
});

test('Claude accepts an image alone as a base64 block without an empty text block', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream({ type: 'message_stop' }));
  const history = [{ role: 'user', content: '', images: [screenshot] }];
  await Array.fromAsync(streamReply({ provider: 'anthropic', model: 'test' }, 'fake', history, new AbortController().signal));
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body).messages, [
    { role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AwQF' } },
    ] },
  ]);
});

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' lets the model inspect and edit on a conversational follow-up', async t => {
    const claude = provider === 'anthropic';
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (_, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      assert.deepEqual(body.tools.map(tool => tool.name), ['inspect_dom', 'edit_dom']);
      const index = requests.length - 1;
      if (index === 2) return claude
        ? stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Applied' } }, { type: 'message_stop' })
        : stream({ type: 'response.output_text.delta', delta: 'Applied' }, { type: 'response.completed' });
      const name = index ? 'edit_dom' : 'inspect_dom';
      const args = JSON.stringify(index ? { changes: [{ id: 'target', property: 'background-color', value: '#ff0000' }] } : { query: 'Code' });
      if (claude) return stream(
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name, id: name, input: {} } },
        ...[args.slice(0, 4), args.slice(4)].map(partial_json => ({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } })),
        { type: 'message_stop' });
      return stream({ type: 'response.completed', response: { output: [
        { type: 'function_call', name, call_id: name, arguments: args },
      ] } });
    });
    const turns = [{ role: 'user', content: 'Make Code red' }, { role: 'assistant', content: 'Beside Add file?' },
      { role: 'user', content: 'so do it?' }];
    const called = [];
    const registry = new Registry();
    for (const name of ['inspect_dom','edit_dom']) registry.add(name, name, {}, async () => ({}));
    const result = await Array.fromAsync(streamReply({ provider, model: 'test' }, 'fake', turns,
      new AbortController().signal, '{}', undefined, 'page', { instructions: 'Browser active', registry, call: async (name, args) => {
        called.push([name, args]);
        return name === 'inspect_dom' ? [{ id: 'target' }] : { actual: 'rgb(255, 0, 0)' };
      } }));
    assert.deepEqual(called.map(([name]) => name), ['inspect_dom', 'edit_dom']);
    assert.equal(called[1][1].changes[0].id, 'target');
    assert.match(JSON.stringify(requests[0]), /Make Code red/);
    assert.match(JSON.stringify(requests[2]), /rgb\(255, 0, 0\)/);
    assert.deepEqual(result, ['Applied']);
  });
}
