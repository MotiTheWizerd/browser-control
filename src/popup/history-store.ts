import { openDB, type DBSchema } from '../vendor/idb.mjs';
import type { Message, Selection } from './chat-api.js';
import type { Provider } from './models.js';

export type ChatSummary = Selection & {
  id: string;
  title: string;
  updated: number;
  turns: number;
  postId?: string;
  topic?: string;
};

export type Conversation = { id: string; provider: Provider; messages: Message[]; saved?: ChatSummary };

interface HistoryDB extends DBSchema {
  chats: { key: string; value: ChatSummary };
  turns: { key: [string, number]; value: [Message, Message] };
}

function openHistory() {
  return openDB<HistoryDB>('writing-assistant-history', 1, {
    upgrade(db) {
      db.createObjectStore('chats', { keyPath: 'id' });
      db.createObjectStore('turns');
    },
  });
}

let connection: ReturnType<typeof openHistory> | undefined;
function database() {
  return connection ??= openHistory().catch(error => {
    connection = undefined;
    throw error;
  });
}

function turnRange(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

export function newChat(provider: Provider): Conversation {
  return { id: crypto.randomUUID(), provider, messages: [] };
}

export async function listChats() {
  const db = await database();
  return (await db.getAll('chats')).sort((a, b) => b.updated - a.updated);
}

export async function loadChat(id: string): Promise<Conversation | undefined> {
  const db = await database();
  const tx = db.transaction(['chats', 'turns']);
  const [saved, turns] = await Promise.all([
    tx.objectStore('chats').get(id), tx.objectStore('turns').getAll(turnRange(id)),
  ]);
  if (!saved) return;
  if (turns.length !== saved.turns) throw new Error('Incomplete history');
  return { id, provider: saved.provider, saved, messages: turns.flat() };
}

export async function deleteChat(id: string) {
  const db = await database();
  const tx = db.transaction(['chats', 'turns'], 'readwrite');
  await Promise.all([
    tx.objectStore('chats').delete(id),
    tx.objectStore('turns').delete(turnRange(id)),
    tx.done,
  ]);
}

export async function saveChat(chat: Conversation, model: string, source?: { postId: string; topic: string }) {
  const { messages, saved, provider } = chat;
  const turns = messages.length / 2;
  if (!turns || !Number.isInteger(turns) || messages.at(-1)?.role !== 'assistant') {
    throw new Error('Only completed turns can be saved');
  }
  const db = await database();
  const tx = db.transaction(['chats', 'turns'], 'readwrite');
  const chats = tx.objectStore('chats');
  const existing = await chats.get(chat.id);
  if (saved && !existing) return 'deleted';
  // Two windows may have resumed the same version. Preserve both continuations.
  const fork = !!existing && existing.turns !== saved?.turns;
  const id = fork ? crypto.randomUUID() : chat.id;
  const title = messages[0].content.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Image conversation';
  const summary: ChatSummary = {
    id, title, provider, model, updated: Date.now(), turns,
    postId: source?.postId ?? saved?.postId, topic: source?.topic ?? saved?.topic,
  };
  const writes = [];
  for (let i = fork ? 0 : saved?.turns ?? 0; i < turns; i++) {
    writes.push(tx.objectStore('turns').add([messages[i * 2], messages[i * 2 + 1]], [id, i]));
  }
  await Promise.all([...writes, chats.put(summary), tx.done]);
  chat.id = id;
  chat.saved = summary;
  return fork ? 'fork' : 'saved';
}
