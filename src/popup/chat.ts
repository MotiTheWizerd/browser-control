import { designRequest } from './design-intent.js';
import { setupDesigner } from './designer.js';
import { ChatError, streamReply, type Message, type Selection } from './chat-api.js';
import type { Provider } from './models.js';
import { readImages, thumbnails, type Attachment } from './images.js';
import { docked, resetSource, shareThread, sharesThread, sourceContext, sourceWindow, updateSourceControls } from './source.js';
import { popOut, receiveChat } from './popout.js';
import { renderReply } from './markdown.js';
import { hasCredential, readCredential } from './credentials.js';
import { searchMode, SearchTurn, withCitations, type SearchReport } from './web-search.js';
import { openSettings } from './settings.js';
import { setupHistory } from './history.js';
import { newChat, saveChat, type Conversation } from './history-store.js';

const main = document.querySelector('main')!;
const welcome = document.querySelector<HTMLElement>('#welcome')!;
const hint = document.querySelector('#hint')!;
const current = document.querySelector<HTMLElement>('#current')!;
const thread = document.querySelector('#thread')!;
const error = document.querySelector<HTMLElement>('#error')!;
const input = document.querySelector('textarea')!;
const send = document.querySelector<HTMLButtonElement>('#send')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const settings = document.querySelector<HTMLButtonElement>('#settings')!;
const historyButton = document.querySelector<HTMLButtonElement>('#history')!;
const compose = document.querySelector<HTMLButtonElement>('#compose')!;
const popout = document.querySelector<HTMLButtonElement>('#popout')!;
const web = document.querySelector<HTMLSelectElement>('#web')!;
const attach = document.querySelector<HTMLButtonElement>('#attach')!;
const picker = document.querySelector<HTMLInputElement>('#files')!;
const previews = document.querySelector<HTMLElement>('#attachments')!;
let images: Attachment[] = [];
let reading = false;

const conversations: Record<Provider, Conversation> = { openai: newChat('openai'), anthropic: newChat('anthropic') };
let selection: Selection = { provider: 'openai', model: '' };
let resumed: Selection | undefined;
let pending: AbortController | undefined;
let revision = 0;

function showReply(node: HTMLElement, content: string, search?: SearchReport) {
  renderReply(node, search ? withCitations(content, search.citations) : content);
  if (search?.phase === 'searching') node.dataset.search = 'Searching the web…';
  else if (search?.phase === 'searched') {
    const count = new Set(search.citations.map(c => c.url)).size;
    node.dataset.search = count ? 'Web search · ' + count + (count === 1 ? ' source' : ' sources')
      : 'Web searched · no citations returned';
  } else if (search?.phase === 'failed') node.dataset.search = 'Search failed';
  else if (search?.phase === 'unused') node.dataset.search = 'Answered without web search';
  else delete node.dataset.search;
}

function addMessage(message: Message) {
  const { role, content } = message;
  const node = document.createElement('div');
  node.className = 'message ' + role;
  node.setAttribute('aria-label', role === 'user' ? 'You' : 'Assistant');
  node.dir = 'auto';
  if (role === 'assistant') showReply(node, content, message.search);
  else node.textContent = content;
  if (message.role === 'user' && message.source) {
    const note = document.createElement('span');
    note.className = 'context-note';
    note.textContent = message.source;
    node.prepend(note);
  }
  if (message.role === 'user' && (message.images?.length || message.postImages?.length)) {
    const gallery = document.createElement('div');
    gallery.className = content ? 'sent-images with-caption' : 'sent-images';
    gallery.append(thumbnails([...(message.postImages ?? []), ...(message.images ?? [])]));
    node.prepend(gallery);
  }
  thread.append(node);
  return node;
}

function scrollToLatest() {
  main.scrollTop = main.scrollHeight;
}

function updateControls() {
  historyButton.disabled = compose.disabled = popout.disabled = reading || !!pending;
  updateSourceControls(!!pending, images.length > 0);
  input.readOnly = settings.disabled = send.hidden = !!pending;
  web.disabled = !!pending;
  attach.disabled = reading || !!pending;
  send.disabled = reading || !!pending || (!input.value.trim() && !images.length);
  stop.hidden = !pending;
  thread.setAttribute('aria-busy', String(!!pending));
}

function renderPreviews() {
  previews.hidden = !images.length;
  previews.replaceChildren(thumbnails(images, index => {
    if (pending || reading) return;
    images.splice(index, 1);
    error.hidden = true;
    renderPreviews();
    input.focus();
  }));
  updateControls();
}

async function addFiles(files: FileList) {
  if (reading || pending || !files.length || document.querySelector('dialog[open]')) return;
  reading = true;
  updateControls();
  error.hidden = true;
  try {
    images.push(...await readImages(files, images.length));
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : 'Could not attach images.';
    error.hidden = false;
    scrollToLatest();
  } finally {
    reading = false;
    renderPreviews();
    input.focus();
  }
}

function showChat(chat: Conversation) {
  thread.replaceChildren();
  chat.messages.forEach(addMessage);
  welcome.hidden = !!thread.childElementCount;
  error.hidden = true;
  scrollToLatest();
  // Rehydrated thumbnails can change the thread height after the first layout.
  const pictures = [...thread.querySelectorAll('img')];
  if (pictures.length) {
    const top = main.scrollTop;
    void Promise.allSettled(pictures.map(image => image.decode())).then(() => {
      if (thread.contains(pictures[0]) && main.scrollTop >= top) scrollToLatest();
    });
  }
}

function resumeChat(chat?: Conversation) {
  const previous = conversations[selection.provider];
  if (chat?.saved) {
    resumed = { provider: chat.provider, model: chat.saved.model };
    selection = resumed;
  }
  const active = chat ?? newChat(selection.provider);
  if (previous.id !== active.id) {
    input.value = '';
    images = [];
  }
  conversations[selection.provider] = active;
  showChat(active);
  renderPreviews();
  resetSource(chat?.saved ?? 'new');
  void syncSelection();
}

setupHistory({
  current: () => conversations[selection.provider].id,
  resume: resumeChat,
  deleted: id => {
    if (id === conversations[selection.provider].id) {
      const active = newChat(selection.provider);
      conversations[selection.provider] = active;
      showChat(active);
      resetSource('new');
      return;
    }
    for (const chat of Object.values(conversations)) {
      if (chat.id === id) conversations[chat.provider] = newChat(chat.provider);
    }
  },
});

async function syncSelection() {
  const version = ++revision;
  const prefs = await chrome.storage.local.get(null);
  if (version !== revision || pending) return;
  web.value = searchMode(prefs.webSearch);
  const provider = resumed?.provider ?? (prefs.active === 'anthropic' ? 'anthropic' : 'openai');
  const value = resumed?.model ?? prefs[provider];
  const model = typeof value === 'string' ? value : '';
  const ready = model && hasCredential(prefs, provider);
  current.textContent = current.title = model ? model + (ready ? '' : ' · Key needed') : '';
  hint.textContent = ready ? 'Enter to send · Shift+Enter for a new line'
    : 'Choose a model and add your API key in Settings.';
  if (selection.provider !== provider) {
    showChat(conversations[provider]);
    resetSource(conversations[provider].saved ?? 'new');
  }
  if (selection.provider !== provider || selection.model !== model) error.hidden = true;
  selection = { provider, model };
}

async function submit() {
  const draft = input.value;
  if (pending || reading || (!draft.trim() && !images.length)) return;
  const edit = !images.length && designRequest(draft);
  if (edit) {
    const chat = conversations[selection.provider];
    const model = selection.model;
    const host = await openDesigner(edit, sharesThread());
    if (!host) return;
    input.value = '';
    updateControls();
    const question: Message = { role: 'user', content: draft.trim(), source: host + ' · Customize' };
    const answer: Message = { role: 'assistant', content: 'I applied a temporary preview on **' + host
      + '**. Use **Save for this site** to keep it. Closing Customize discards unsaved changes.' };
    chat.messages.push(question, answer);
    welcome.hidden = true;
    addMessage(question);
    addMessage(answer);
    scrollToLatest();
    try {
      await saveChat(chat, model, { topic: host, postId: 'page' });
    } catch {
      error.hidden = false;
      error.textContent = 'Preview applied but chat history could not be saved.';
    }
    return;
  }
  const controller = new AbortController();
  pending = controller;
  updateControls();
  error.hidden = true;
  const { provider, model } = selection;
  const mode = searchMode(web.value);
  const chat = conversations[provider];
  const history = chat.messages;
  const question: Message = { role: 'user', content: draft.trim(), images };
  let user: HTMLElement | undefined;
  let reply: HTMLElement | undefined;
  let content = '';
  let timer: number | undefined;
  const search = new SearchTurn(mode, schedule);

  function schedule() {
    if (timer === undefined) timer = window.setTimeout(paint, 60);
  }

  function paint() {
    timer = undefined;
    if (!reply) return;
    const atBottom = main.scrollHeight - main.clientHeight - main.scrollTop < 40;
    // In On mode, withhold generated text until the provider confirms a search.
    const waiting = mode === 'on' && search.report.phase !== 'searched';
    showReply(reply, waiting ? '' : content, search.report);
    if (atBottom) scrollToLatest();
  }

  try {
    const key = await readCredential(provider).catch(() => {
      throw new ChatError('Could not unlock the saved key. Paste it again in Settings.');
    });
    if (!model || typeof key !== 'string' || !key) {
      throw new ChatError('Open Settings to add an API key and select a chat model.');
    }
    const context = await sourceContext(controller.signal);
    controller.signal.throwIfAborted();
    question.source = context?.note;
    question.postImages = context?.images;
    input.value = '';
    images = [];
    renderPreviews();
    welcome.hidden = true;
    user = addMessage(question);
    reply = addMessage({ role: 'assistant', content: '' });
    scrollToLatest();
    try {
      for await (const text of streamReply(selection, key, [...history, question], controller.signal, context?.data, search, context?.kind)) {
        content += text;
        schedule();
      }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
        paint();
      }
    }
    if (!content.trim()) throw new ChatError('No text returned. Try another chat model in Settings.');
    history.push(question, { role: 'assistant', content, search: search.report });
    resetSource();
    try {
      const result = await saveChat(chat, model, context);
      if (result !== 'saved') {
        error.textContent = result === 'fork'
          ? 'Another window continued this chat. Your version was saved separately.'
          : 'This chat was deleted elsewhere. New replies are only in this window.';
        error.hidden = false;
        scrollToLatest();
      }
    } catch {
      error.textContent = 'Reply received but history could not be saved. Check available storage.';
      error.hidden = false;
      scrollToLatest();
    }
  } catch (cause) {
    if (reply && content.trim() && search.report.phase !== 'failed'
      && (mode !== 'on' || search.report.phase === 'searched')) {
      if (reply.dataset.search === 'Searching the web…') delete reply.dataset.search;
      reply.classList.add('partial');
    } else {
      user?.remove();
      reply?.remove();
    }
    welcome.hidden = !!thread.childElementCount;
    input.value = draft;
    images = question.images ?? [];
    renderPreviews();
    error.textContent = controller.signal.aborted ? 'Stopped. Your draft is ready to edit.'
      : cause instanceof ChatError ? cause.message
      : cause instanceof DOMException && cause.name === 'TimeoutError' ? 'Reply timed out. Please try again.'
      : 'Could not reach the model. Check your connection and try again.';
    error.hidden = false;
    scrollToLatest();
  } finally {
    pending = undefined;
    updateControls();
    input.focus();
    void syncSelection();
  }
}

popout.hidden = !docked;
document.body.classList.toggle('docked', docked);
popout.addEventListener('click', async () => {
  popout.disabled = true;
  try {
    const windowId = await sourceWindow;
    if (!windowId) throw new Error('No browser window');
    await popOut(windowId, {
      chat: conversations[selection.provider], selection, draft: input.value, images,
      shareThread: sharesThread(),
    });
    window.close();
  } catch {
    error.textContent = 'Could not open the floating window. Your chat is still here.';
    error.hidden = false;
    scrollToLatest();
  } finally {
    updateControls();
  }
});
receiveChat(handoff => {
  resumed = selection = handoff.selection;
  conversations[selection.provider] = handoff.chat;
  input.value = handoff.draft;
  images = handoff.images;
  showChat(handoff.chat);
  renderPreviews();
  shareThread(handoff.shareThread);
  void syncSelection();
  input.focus();
});

settings.addEventListener('click', () => void openSettings(selection));
document.querySelector('#settings-dialog')!.addEventListener('settings-saved', () => {
  resumed = undefined;
  void syncSelection();
});
web.addEventListener('change', () => {
  void chrome.storage.local.set({ webSearch: web.value });
  input.focus();
});
attach.addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  if (picker.files) void addFiles(picker.files);
  picker.value = '';
});
document.addEventListener('paste', event => {
  const files = event.clipboardData?.files;
  if (!files?.length || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  void addFiles(files);
});
document.addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  void addFiles(event.dataTransfer.files);
});
input.addEventListener('input', updateControls);
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat) void submit();
  }
});
send.addEventListener('click', submit);
stop.addEventListener('click', () => pending?.abort());
window.addEventListener('pagehide', () => pending?.abort());
chrome.storage.local.onChanged.addListener(syncSelection);
void syncSelection();

const openDesigner = setupDesigner(() => selection);
