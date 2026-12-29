import { readRedditThread, redditPost } from '../sites/reddit.js';
import { ChatError } from './chat-api.js';
import { asksForPostImages, loadPostImages } from '../sites/reddit-images.js';

const source = document.querySelector<HTMLElement>('#source')!;
const site = document.querySelector<HTMLElement>('#site')!;
const include = document.querySelector<HTMLElement>('#include')!;
const enabled = document.querySelector<HTMLInputElement>('#use-thread')!;
const imageLabel = document.querySelector<HTMLElement>('#include-images')!;
const useImages = document.querySelector<HTMLInputElement>('#use-images')!;
const summarize = document.querySelector<HTMLButtonElement>('#summarize')!;
const input = document.querySelector('textarea')!;

// A floating window keeps the tab it was opened for. The side panel has no
// tab in its address and follows the active tab of its browser window.
const pinned = Number(location.hash.slice(1)) || undefined;
export const docked = !pinned;
const panelWindow = pinned ? undefined : chrome.windows.getCurrent().then(window => window.id);

type Post = ReturnType<typeof redditPost>;
let current: { tabId?: number; post?: Post } = {};
let declined = false;

// Chrome only reveals the address of Reddit tabs and of pages where the user
// activated the extension. Everything else stays unnamed.
function showSource(tab: chrome.tabs.Tab) {
  const url = tab.url ? new URL(tab.url) : undefined;
  const readable = url?.protocol === 'https:' || url?.protocol === 'http:';
  const post = readable ? redditPost(url) : undefined;
  site.textContent = site.title = post?.label ?? (readable ? url.hostname : 'Page not shared');
  source.hidden = false;
  include.hidden = imageLabel.hidden = summarize.hidden = !post;
  const moved = post?.id !== current.post?.id;
  current = { tabId: tab.id, post };
  if (moved && post) {
    enabled.checked = !declined;
    manualImages = undefined;
  }
  syncImages();
}

async function identifySource() {
  // Keep the last post if the tab was closed, so sending reports the failure.
  const tab = pinned ? await chrome.tabs.get(pinned).catch(() => undefined)
    : (await chrome.tabs.query({ active: true, windowId: await panelWindow }))[0];
  if (tab) showSource(tab);
  return current;
}
let manualImages: boolean | undefined;
let hasUploads = false;
const initial = identifySource();
chrome.tabs.onUpdated.addListener(async (id, _change, tab) => {
  if (pinned ? id === pinned : tab.active && tab.windowId === await panelWindow) showSource(tab);
});
if (docked) chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  if (windowId === await panelWindow) void identifySource();
});

function syncImages() {
  useImages.disabled = enabled.disabled || !enabled.checked;
  useImages.checked = enabled.checked && (manualImages ?? asksForPostImages(input.value, hasUploads));
}
enabled.addEventListener('change', () => { declined = !enabled.checked; syncImages(); });
useImages.addEventListener('change', () => { manualImages = useImages.checked; });

export function resetSource(chat?: { postId?: string } | 'new') {
  manualImages = undefined;
  if (chat) declined = false;
  if (chat === 'new') enabled.checked = true;
  else if (chat) {
    enabled.checked = false;
    void initial.then(() => { enabled.checked = !!current.post && current.post.id === chat.postId; syncImages(); });
  }
  syncImages();
}

summarize.addEventListener('click', () => {
  enabled.checked = true;
  declined = false;
  const prompt = 'Summarize the post and the main points of agreement and disagreement in the comments.';
  input.value = input.value.trim() ? prompt + '\n' + input.value : prompt;
  input.dispatchEvent(new Event('input'));
  input.focus();
});

export const sharesThread = () => enabled.checked;
export function shareThread(on: boolean) {
  manualImages = undefined;
  enabled.checked = on;
  declined = !on;
  syncImages();
}

export async function sourceTab() {
  return (await identifySource()).tabId;
}

export function updateSourceControls(locked: boolean, uploads: boolean) {
  hasUploads = uploads;
  enabled.disabled = summarize.disabled = locked;
  syncImages();
}

export async function sourceContext(signal: AbortSignal) {
  const { tabId, post } = await identifySource();
  if (!tabId || !post || !enabled.checked) return;
  const requested = useImages.checked;
  const results = await chrome.scripting.executeScript({
    target: { tabId }, func: readRedditThread, args: [post.id, requested],
  }).catch(() => []);
  signal.throwIfAborted();
  const snapshot = results[0]?.result;
  if (!snapshot) {
    throw new ChatError('Could not read the original post. Wait for it to finish loading and try again, or uncheck Include thread.');
  }
  const { media, ...thread } = snapshot;
  const photos = requested ? await loadPostImages(media, signal) : undefined;
  if (photos && !photos.loaded.length) {
    throw new ChatError(photos.found
      ? 'Could not load the post images. Uncheck Post images and paste a screenshot instead.'
      : 'No Reddit-hosted images found in the main post. Uncheck Post images to send without them.');
  }
  const count = thread.comments.length;
  const total = Math.max(thread.reported ?? 0, thread.readable);
  const coverage = total > count ? count + ' of ' + total : String(count);
  const note = post.label + ' · ' + coverage + (total === 1 ? ' comment' : ' comments')
    + (thread.shortened ? ' · shortened' : '');
  const images = photos?.loaded.map(item => item.image);
  const postImages = photos && { found: photos.found, included: photos.loaded.map(item => item.index) };
  const imageNote = photos ? ' · ' + photos.loaded.length
    + (photos.found > photos.loaded.length ? ' of ' + photos.found : '')
    + (photos.found === 1 ? ' post image' : ' post images') : '';
  return {
    postId: post.id, topic: post.label, note: note + imageNote, images,
    data: JSON.stringify({ subreddit: post.label, ...thread, postImages }),
  };
}
