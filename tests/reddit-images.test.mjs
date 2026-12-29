import assert from 'node:assert/strict';
import test from 'node:test';
import { asksForPostImages, groupPostImages, loadPostImages } from '../dist/sites/reddit-images.js';
import { streamReply } from '../dist/popup/chat-api.js';

test('post image questions opt in while ordinary summaries stay text only', () => {
  assert.equal(asksForPostImages('also look at the images on the main post'), true);
  assert.equal(asksForPostImages('What does the screenshot say?'), true);
  assert.equal(asksForPostImages('תסביר לי את התמונה'), true);
  assert.equal(asksForPostImages('Summarize the comments'), false);
  assert.equal(asksForPostImages('Summarize without the images'), false);
  assert.equal(asksForPostImages("Don't look at the post images"), false);
  assert.equal(asksForPostImages('Read my screenshot', true), false);
  assert.equal(asksForPostImages('Compare my screenshot to the post images', true), true);
});

test('only Reddit media URLs survive and preview sizes are alternatives', () => {
  const original = 'https://i.redd.it/example.png';
  const preview = 'https://preview.redd.it/title-v0-example.png?width=1024&s=signature';
  assert.deepEqual(groupPostImages([
    [original], [preview, preview], ['https://other.test/x.png'], ['https://i.redd.it.bad.test/a.png'],
    ['http://i.redd.it/a.png'], ['https://i.redd.it:3000/b'], ['https://avatar@i.redd.it/a.png'],
    ['https://i.redd.it/avatars/me.png'], ['data:image/png;base64,FAKE'],
  ]), [[original, preview]]);
});

test('downloads are limited, cancellable and do not send credentials', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('unknown format'));
  const groups = Array.from({ length: 10 }, (_, i) => ['https://i.redd.it/' + i + '.png']);
  const controller = new AbortController();
  assert.deepEqual(await loadPostImages(groups, controller.signal), { found: 10, loaded: [] });
  controller.abort();
  await assert.rejects(loadPostImages(groups, controller.signal), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 4);
  for (const call of fetch.mock.calls) {
    const options = call.arguments[1];
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
  }
});

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' sends current post images once, separately from manual attachments', async t => {
    const claude = provider === 'anthropic';
    const type = claude ? 'message_stop' : 'response.completed';
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      new Response('data: ' + JSON.stringify({ type }) + '\n\n'));
    const image = data => ({ mediaType: 'image/webp', dataUrl: 'data:image/webp;base64,' + data });
    const history = [
      { role: 'user', content: 'Earlier turn', postImages: [image('OLD0')] },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'Compare images', postImages: [image('POST')], images: [image('FILE')] },
    ];
    const send = (reddit) => Array.fromAsync(streamReply({ provider, model: 'test' }, 'fake', history,
      new AbortController().signal, reddit));
    await send('{"postImages":{"found":1,"included":[1]}}');
    const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    const turns = claude ? body.messages : body.input;
    assert.equal(turns[0].content, 'Earlier turn');
    const content = turns[2].content;
    assert.deepEqual(content.slice(0, 2).map(block =>
      claude ? block.source.data : block.image_url.split(',')[1]), ['POST', 'FILE']);
    assert.equal(content.at(-1).text, 'Compare images');
    await send(undefined);
    assert.doesNotMatch(fetch.mock.calls[1].arguments[1].body, /OLD0|POST/);
  });
}
