import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteChat, listChats, loadChat, newChat, saveChat } from '../dist/popup/history-store.js';

function addTurn(chat, prompt, reply) {
  chat.messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: reply });
}

test('an empty or unfinished exchange never becomes a saved chat', async () => {
  const chat = newChat('openai');
  await assert.rejects(saveChat(chat, 'one'), /completed/);
  chat.messages.push({ role: 'user', content: 'Draft' });
  await assert.rejects(saveChat(chat, 'one'), /completed/);
  assert.equal(await loadChat(chat.id), undefined);
});

test('restore raw messages, citations and images and append only the next pair', async () => {
  const chat = newChat('anthropic');
  const attachment = { dataUrl: 'data:image/png;base64,AAEC', mediaType: 'image/png' };
  chat.messages.push(
    { role: 'user', content: '  Hello\nworld ', images: [attachment], postImages: [attachment], source: 'r/example' },
    { role: 'assistant', content: '**Hello**', search: { phase: 'searched', citations: [
      { url: 'https://example.com/', start: 9, end: 9 },
    ] } },
  );
  const context = { postId: 'abcd', topic: 'r/example', data: 'raw thread', secret: 'never persist' };
  await saveChat(chat, 'model-1', context);
  const restored = await loadChat(chat.id);
  assert.deepEqual(restored.messages, chat.messages);
  assert.equal(restored.provider, 'anthropic');
  assert.equal(restored.saved.title, 'Hello world');
  assert.equal(restored.saved.postId, 'abcd');
  assert.doesNotMatch(JSON.stringify(restored), /raw thread|never persist/);
  assert.doesNotMatch(JSON.stringify(await listChats()), /data:image/);
  addTurn(restored, 'follow-up', 'reply');
  await saveChat(restored, 'model-2');
  const again = await loadChat(chat.id);
  assert.equal(again.saved.turns, 2);
  assert.equal(again.saved.model, 'model-2');
  assert.equal(again.messages.length, 4);
  assert.equal(again.saved.title, 'Hello world');
  assert.equal((await listChats()).filter(s => s.id === chat.id).length, 1);
});

test('concurrent resumes keep both continuations without merging unrelated turns', async () => {
  const first = newChat('openai');
  addTurn(first, 'First', 'Answer');
  await saveChat(first, 'model');
  const second = await loadChat(first.id);
  addTurn(first, 'A', 'one');
  addTurn(second, 'B', 'two');
  const results = await Promise.all([saveChat(first, 'model'), saveChat(second, 'model')]);
  assert.deepEqual(results.sort(), ['fork', 'saved']);
  assert.notEqual(first.id, second.id);
  assert.deepEqual((await loadChat(first.id)).messages, first.messages);
  assert.deepEqual((await loadChat(second.id)).messages, second.messages);
});

test('deleting a chat clears its turns and stale windows cannot recreate it', async () => {
  const chat = newChat('openai');
  addTurn(chat, 'first', 'answer');
  await saveChat(chat, 'model');
  await deleteChat(chat.id);
  addTurn(chat, 'second', 'another answer');
  assert.equal(await saveChat(chat, 'model'), 'deleted');
  assert.equal(await loadChat(chat.id), undefined);
  assert.ok(!(await listChats()).some(s => s.id === chat.id));
  const db = await new Promise(resolve => {
    const request = indexedDB.open('writing-assistant-history');
    request.onsuccess = () => resolve(request.result);
  });
  const count = db.transaction('turns').objectStore('turns').count([chat.id, 0]);
  await new Promise(resolve => { count.onsuccess = resolve; });
  assert.equal(count.result, 0);
  db.close();
});
