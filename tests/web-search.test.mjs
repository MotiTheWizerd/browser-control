import assert from 'node:assert/strict';
import test from 'node:test';
import { streamReply } from '../dist/popup/chat-api.js';
import { SearchTurn, searchMode, withCitations } from '../dist/popup/web-search.js';
import { formatMarkdown } from '../dist/popup/markdown.js';

const messages = [{ role: 'user', content: 'Check this claim' }];
function simulate(t, provider, mode, events) {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')));
  const phases = [];
  const turn = new SearchTurn(mode, () => phases.push(turn.report.phase));
  const stream = streamReply({ provider, model: 'test' }, 'fake', messages,
    new AbortController().signal, '{"title":"A claim"}', turn);
  return {
    answer: Array.fromAsync(stream).then(chunks => chunks.join('')),
    request: () => JSON.parse(fetch.mock.calls[0].arguments[1].body),
    turn, phases,
  };
}

test('Auto advertises public search, but never infers a search from generated prose', async t => {
  assert.equal(searchMode(undefined), 'auto');
  const { answer, request, turn } = simulate(t, 'openai', 'auto', [
    { type: 'response.output_text.delta', delta: 'I searched the web.' },
    { type: 'response.completed' },
  ]);
  await answer;
  assert.equal(request().tools[0].type, 'web_search');
  assert.equal(request().tools[0].external_web_access, true);
  assert.equal(request().tool_choice, 'auto');
  assert.match(request().instructions, /Reddit/);
  assert.match(request().instructions, /web_search/);
  assert.equal(turn.report.phase, 'unused');
});

for (const provider of ['openai', 'anthropic']) {
  const done = { type: provider === 'openai' ? 'response.completed' : 'message_stop' };
  test(provider + ' Off omits search tools', async t => {
    const { answer, request, turn } = simulate(t, provider, 'off', [done]);
    await answer;
    assert.equal(request().tools, undefined);
    assert.equal(request().tool_choice, undefined);
    assert.equal(turn.report.phase, 'idle');
  });
  test(provider + ' On rejects unverified answers', async t => {
    const { answer } = simulate(t, provider, 'on', [done]);
    await assert.rejects(answer, /did not run/);
  });
}

test('OpenAI streams search progress, deduplicates final annotations and respects Unicode offsets', async t => {
  const marker = '([example.org](https://example.org/source))';
  const text = '🪶 Details ' + marker;
  const annotation = {
    type: 'url_citation', start_index: 10, end_index: [...text].length,
    title: 'A source', url: 'https://example.org/source',
  };
  const { answer, request, turn, phases } = simulate(t, 'openai', 'on', [
    { type: 'response.web_search_call.searching' },
    { type: 'response.web_search_call.completed' },
    { type: 'response.output_text.delta', output_index: 1, delta: text },
    { type: 'response.output_text.annotation.added', output_index: 1, annotation },
    { type: 'response.completed', response: { output: [
      { type: 'web_search_call', status: 'completed' },
      { type: 'message', content: [{ type: 'output_text', text, annotations: [annotation] }] },
    ] } },
  ]);
  const content = await answer;
  assert.equal(request().tool_choice, 'required');
  assert.equal(request().max_tool_calls, 3);
  assert.deepEqual(phases.slice(0, 2), ['searching', 'searched']);
  assert.equal(turn.report.citations.length, 1);
  const html = formatMarkdown(withCitations(content, turn.report.citations));
  assert.equal(html.match(/href=/g)?.length, 1);
  assert.match(html, /href="https:\/\/example.org\/source"/);
  assert.match(html, /🪶 Details/);
});

test('Claude server-side search, result and citation events produce safe inline links', async t => {
  const { answer, request, turn, phases } = simulate(t, 'anthropic', 'on', [
    { type: 'content_block_start', content_block: { type: 'server_tool_use', name: 'web_search' } },
    { type: 'content_block_start', content_block: { type: 'web_search_tool_result', content: [] } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Source text.' } },
    ...['https://example.com/path', 'javascript:alert(1)', 'https://me:secret@example.com/'].map(url => ({
      type: 'content_block_delta', delta: {
        type: 'citations_delta', citation: { type: 'web_search_result_location', url },
      },
    })),
    { type: 'message_stop' },
  ]);
  const content = await answer;
  assert.equal(request().tools[0].name, 'web_search');
  assert.equal(request().tools[0].max_uses, 3);
  assert.deepEqual(phases.slice(0, 2), ['searching', 'searched']);
  assert.equal(turn.report.citations.length, 1);
  assert.equal(withCitations(content, turn.report.citations), 'Source text. [example.com](https://example.com/path)');
});

test('Claude search errors inside HTTP 200 responses fail visibly', async t => {
  const { answer } = simulate(t, 'anthropic', 'auto', [
    { type: 'content_block_start', content_block: { type: 'web_search_tool_result',
      content: { type: 'web_search_tool_result_error', error_code: 'too_many_requests' } } },
    { type: 'message_stop' },
  ]);
  await assert.rejects(answer, /search failed/);
});
