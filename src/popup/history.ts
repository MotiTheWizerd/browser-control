import { deleteChat, listChats, loadChat, type ChatSummary, type Conversation } from './history-store.js';

const dialog = document.querySelector<HTMLDialogElement>('#history-dialog')!;
const search = document.querySelector<HTMLInputElement>('#history-search')!;
const list = document.querySelector<HTMLElement>('#history-list')!;
const status = document.querySelector<HTMLElement>('#history-status')!;
const item = document.querySelector<HTMLTemplateElement>('#history-item')!;
const date = new Intl.DateTimeFormat(document.documentElement.lang || 'en', { dateStyle: 'medium', timeStyle: 'short' });

export function setupHistory(actions: {
  current: () => string;
  resume: (chat?: Conversation) => void;
  deleted: (id: string) => void;
}) {
  let entries: ChatSummary[] = [];
  let busy = false;

  function render() {
    const query = search.value.trim().toLowerCase();
    const rows = document.createDocumentFragment();
    for (const chat of entries) {
      const provider = chat.provider === 'openai' ? 'OpenAI' : 'Claude';
      const info = [provider, chat.model, chat.topic].filter(Boolean).join(' · ');
      if (!(chat.title + ' ' + info).toLowerCase().includes(query)) continue;
      const row = item.content.cloneNode(true) as DocumentFragment;
      const open = row.querySelector<HTMLButtonElement>('.resume')!;
      open.querySelector('strong')!.textContent = chat.title;
      open.querySelector('strong')!.dir = 'auto';
      open.querySelector('span')!.textContent = info;
      open.querySelector('small')!.textContent = date.format(chat.updated)
        + ' · ' + chat.turns + (chat.turns === 1 ? ' reply' : ' replies');
      open.title = chat.title;
      if (chat.id === actions.current()) open.setAttribute('aria-current', 'true');
      open.onclick = () => void resume(chat.id);
      const remove = row.querySelector<HTMLButtonElement>('.delete')!;
      remove.setAttribute('aria-label', 'Delete ' + chat.title);
      remove.onclick = () => void removeChat(chat);
      rows.append(row);
    }
    status.textContent = rows.childElementCount ? 'Saved in this Chrome profile'
      : query ? 'No chats match your search.' : 'Completed chats will appear here.';
    list.replaceChildren(rows);
  }

  async function resume(id?: string) {
    if (busy) return;
    busy = true;
    try {
      const chat = id ? await loadChat(id) : undefined;
      if (id && !chat) {
        status.textContent = 'This chat was deleted in another window.';
        return;
      }
      if (id && !dialog.open) return;
      if (id !== actions.current() && (document.querySelector('textarea')!.value.trim()
        || document.querySelector('#attachments img')) && !confirm('Discard your unsent draft and switch chats?')) return;
      actions.resume(chat);
      dialog.close();
      document.querySelector('textarea')!.focus();
    } catch {
      status.textContent = 'Could not open this chat. Try again.';
    } finally {
      busy = false;
    }
  }

  async function removeChat(chat: ChatSummary) {
    if (busy || !confirm('Delete “' + chat.title + '” and its saved images from this device?')) return;
    busy = true;
    try {
      await deleteChat(chat.id);
      entries = entries.filter(entry => entry.id !== chat.id);
      actions.deleted(chat.id);
      render();
    } catch {
      status.textContent = 'Could not delete this chat. Try again.';
    } finally {
      busy = false;
    }
  }

  document.querySelector('#history')!.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    search.value = '';
    entries = [];
    status.textContent = 'Loading history…';
    dialog.showModal();
    search.focus();
    try {
      entries = await listChats();
      render();
    } catch {
      status.textContent = 'Could not read saved chats. Try again.';
    } finally {
      busy = false;
    }
  });
  dialog.addEventListener('close', () => {
    list.replaceChildren();
    entries = [];
    document.querySelector('textarea')!.focus();
  });
  search.addEventListener('input', render);
  document.querySelector('#history-close')!.addEventListener('click', () => dialog.close());
  for (const button of document.querySelectorAll('#new-chat, #compose')) {
    button.addEventListener('click', () => void resume());
  }
}
