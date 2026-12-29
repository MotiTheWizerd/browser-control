import { readPage } from '../sites/page.js';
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

// A pop-out carries its originating browser window ID in the hash.
const parentId = Number(location.hash.slice(1));
export const docked = !parentId;
export const sourceWindow = parentId ? Promise.resolve(parentId) : chrome.windows.getCurrent().then(w => w.id);

type Post = ReturnType<typeof redditPost>;
let current: { tabId?: number; post?: Post; url?: string } = {};
let declined = false;

function showSource(tab?: chrome.tabs.Tab) {
  const url = tab?.url ? new URL(tab.url) : undefined;
  const readable = url && ['https:', 'http:'].includes(url.protocol)
    && !['chromewebstore.google.com', 'chrome.google.com'].includes(url.hostname);
  const post = readable ? redditPost(url) : undefined;
  site.textContent = site.title = post?.label ?? (readable ? url.hostname : 'Page not shared');
  source.hidden = false;
  include.hidden = summarize.hidden = !readable;
  imageLabel.hidden = !post;
  document.querySelector('#include-label')!.textContent = post ? 'Include thread' : 'Include page';
  include.title = post ? 'Send the post and loaded comments with each message'
    : 'Send visible page text with each message, including on other sites';
  if (current.tabId !== tab?.id || current.url !== tab?.url) {
    enabled.checked = !declined;
    manualImages = undefined;
  }
  current = { tabId: tab?.id, post, url: readable ? url.href : undefined };
  syncImages();
}

let revision = 0;
async function identifySource() {
  const request = ++revision;
  const windowId = await sourceWindow;
  const tabs = windowId ? await chrome.tabs.query({ active: true, windowId }).catch(() => []) : [];
  if (request === revision) showSource(tabs[0]);
  return current;
}
let manualImages: boolean | undefined;
let hasUploads = false;
const initial = identifySource();
chrome.tabs.onUpdated.addListener(async (_, change, tab) => {
  if ((change.url || change.status) && tab.active && tab.windowId === await sourceWindow) void identifySource();
});
chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  if (windowId === await sourceWindow) void identifySource();
});
chrome.windows.onRemoved.addListener(async id => {
  if (id === await sourceWindow) { revision++; showSource(); }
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
  const prompt = current.post ? 'Summarize the post and the main points of agreement and disagreement in the comments.'
    : 'Summarize this page and highlight the key points.';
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

export function updateSourceControls(locked: boolean, uploads: boolean) {
  hasUploads = uploads;
  enabled.disabled = summarize.disabled = locked;
  syncImages();
}

export async function sourceContext(signal: AbortSignal) {
  const previous = current;
  const before = revision;
  const { tabId, post, url } = await identifySource();
  if (!tabId || !url || !enabled.checked) return;
  if (revision !== before + 1 || previous.tabId !== tabId || previous.url !== url) {
    throw new ChatError('The active page changed. Check the source and send again.');
  }
  if (!post) {
    const results = await chrome.scripting.executeScript({
      target: { tabId }, func: readPage, args: [url],
    }).catch(() => []);
    signal.throwIfAborted();
    const page = results[0]?.result;
    if (!page) throw new ChatError('No readable page text. Wait for the page to load or uncheck Include page.');
    return {
      page: { tabId, url, documentId: results[0].documentId }, postId: 'page', topic: page.site, images: undefined, kind: 'page' as const,
      note: page.site + (page.shortened ? ' · shortened' : ' · page'),
      data: JSON.stringify(page),
    };
  }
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
    page: { tabId, url, documentId: results[0].documentId }, kind: 'reddit' as const, postId: post.id, topic: post.label, note: note + imageNote, images,
    data: JSON.stringify({ subreddit: post.label, ...thread, postImages }),
  };
}
