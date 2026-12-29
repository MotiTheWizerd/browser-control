import { listModels, suggestions, type Provider } from './models.js';
import { forgetCredential, hasCredential, readCredential, savePreferences } from './credentials.js';
import type { Selection } from './chat-api.js';

const dialog = document.querySelector<HTMLDialogElement>('#settings-dialog')!;
const form = dialog.querySelector('form')!;
const provider = document.querySelector<HTMLSelectElement>('#provider')!;
const key = document.querySelector<HTMLInputElement>('#key')!;
const search = document.querySelector<HTMLInputElement>('#search')!;
const model = document.querySelector<HTMLSelectElement>('#model')!;
const load = document.querySelector<HTMLButtonElement>('#load')!;
const save = document.querySelector<HTMLButtonElement>('#save')!;
const forget = document.querySelector<HTMLButtonElement>('#forget')!;
const notice = document.querySelector('#notice')!;
const providers: Provider[] = ['openai', 'anthropic'];
const selected = () => provider.value === 'anthropic' ? 'anthropic' : 'openai';

function newDraft() {
  return { key: '', stored: false, choice: '', models: [] as string[], live: false };
}
let drafts = { openai: newDraft(), anthropic: newDraft() };
let request: AbortController | undefined;

function renderModels() {
  const draft = drafts[selected()];
  const query = search.value.trim().toLowerCase();
  const matches = draft.models.filter(id => id.toLowerCase().includes(query));
  model.replaceChildren(...matches.map(id => new Option(id, id)));
  if (matches.includes(draft.choice)) model.value = draft.choice;
  save.disabled = !matches.length || !!request;
  load.textContent = draft.live ? 'Refresh models' : 'Load account models';
  notice.textContent = request ? 'Loading account models…'
    : !matches.length ? 'No matching models.'
    : draft.live ? matches.length + (matches.length === 1 ? ' account model' : ' account models · newest first')
    : 'Offline suggestions · paste a key to load all models';
}

function stopLoading() {
  request?.abort();
  request = undefined;
  load.disabled = search.disabled = model.disabled = false;
}

function displayProvider() {
  stopLoading();
  const draft = drafts[selected()];
  key.value = draft.key;
  key.placeholder = draft.stored ? 'Saved on this device · paste to replace' : 'Paste API key';
  forget.hidden = !draft.stored;
  search.value = '';
  renderModels();
  if (draft.stored || draft.key.trim()) void refreshModels();
}

export async function openSettings(selection: Selection) {
  const [prefs, catalogs] = await Promise.all([
    chrome.storage.local.get(['openai', 'anthropic', 'openaiCredential', 'anthropicCredential']), chrome.storage.session.get(providers.map(id => id + 'Models')),
  ]);
  provider.value = selection.provider;
  for (const id of providers) {
    const saved = id === selection.provider ? selection.model : prefs[id];
    const choice = typeof saved === 'string' && saved ? saved : suggestions[id][0];
    const cached = catalogs[id + 'Models'];
    const live = Array.isArray(cached) && cached.includes(choice);
    drafts[id] = { ...newDraft(), choice, stored: hasCredential(prefs, id), live,
      models: live ? cached : [...new Set([choice, ...suggestions[id]])] };
  }
  displayProvider();
  dialog.showModal();
}
document.querySelector('#close')!.addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  stopLoading();
  form.reset();
  drafts = { openai: newDraft(), anthropic: newDraft() };
  document.querySelector('textarea')!.focus();
});
provider.addEventListener('change', displayProvider);
key.addEventListener('input', event => {
  const draft = drafts[selected()];
  draft.key = key.value;
  stopLoading();
  if (draft.live) {
    draft.live = false;
    draft.models = [...new Set([draft.choice, ...suggestions[selected()]])];
    search.value = '';
  }
  renderModels();
  if (event instanceof InputEvent && event.inputType === 'insertFromPaste' && draft.key.trim()) {
    void refreshModels();
  }
});
search.addEventListener('input', () => {
  renderModels();
  if (model.value) drafts[selected()].choice = model.value;
});
model.addEventListener('change', () => { drafts[selected()].choice = model.value; });

forget.addEventListener('click', async () => {
  const id = selected();
  stopLoading();
  try {
    await forgetCredential(id);
  } catch {
    notice.textContent = 'Could not remove the saved key. Try again.';
    return;
  }
  drafts[id].stored = false;
  drafts[id].key = '';
  drafts[id].live = false;
  drafts[id].models = [...new Set([drafts[id].choice, ...suggestions[id]])];
  if (selected() === id) {
    displayProvider();
    notice.textContent = 'Key removed from this device.';
  }
});

load.addEventListener('click', () => void refreshModels());

async function refreshModels() {
  const id = selected();
  const draft = drafts[id];
  const controller = new AbortController();
  request = controller;
  load.disabled = save.disabled = search.disabled = model.disabled = true;
  notice.textContent = 'Loading models…';
  try {
    const secret = draft.key.trim() || await readCredential(id);
    if (controller.signal.aborted) return;
    if (typeof secret !== 'string' || !secret) {
      notice.textContent = 'Enter an API key to load account models.';
      key.focus();
      return;
    }
    const models = await listModels(id, secret, controller.signal);
    if (controller.signal.aborted) return;
    if (!models.length) {
      notice.textContent = 'The provider returned no models.';
      return;
    }
    draft.models = models;
    draft.live = true;
    if (!models.includes(draft.choice)) {
      draft.choice = suggestions[id].find(item => models.includes(item)) ?? models[0];
    }
    stopLoading();
    renderModels();
    return true;
  } catch (error) {
    if (!controller.signal.aborted) {
      const reason = error instanceof Error && ['401','403'].includes(error.message)
        ? 'Check key and permissions.' : 'Refresh failed.';
      notice.textContent = reason + (draft.live ? ' Showing cached models.' : ' Showing suggestions.');
    }
  } finally {
    if (request === controller) {
      stopLoading();
      save.disabled = !model.value;
    }
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (request || !model.value) return;
  const active = selected();
  if (drafts[active].key.trim() && !drafts[active].live) {
    if (!await refreshModels() || !model.value || !dialog.open) return;
  }
  drafts[active].choice = model.value;
  const session: Record<string, string[] | null> = {};
  const keys: Partial<Record<Provider, string>> = {};
  const prefs: Record<string, string> = { active };
  for (const id of providers) {
    if (drafts[id].key.trim()) keys[id] = drafts[id].key.trim();
    if (drafts[id].live || keys[id]) {
      session[id + 'Models'] = drafts[id].live ? drafts[id].models : null;
    }
    prefs[id] = drafts[id].choice;
  }
  try {
    await chrome.storage.session.set(session);
    await savePreferences(prefs, keys);
    dialog.dispatchEvent(new Event('settings-saved'));
    dialog.close();
  } catch {
    notice.textContent = 'Could not save settings. Try again.';
  }
});
