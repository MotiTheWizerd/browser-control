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

const tabId = Number(location.hash.slice(1));
async function identifySource() {
  if (!Number.isInteger(tabId) || tabId <= 0) return;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab?.url) return;
  const url = new URL(tab.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  const post = redditPost(url);
  site.textContent = site.title = post?.label ?? url.hostname;
  source.hidden = false;
  include.hidden = imageLabel.hidden = summarize.hidden = !post;
  return post;
}
const initial = identifySource();
let manualImages: boolean | undefined;
let hasUploads = false;

function syncImages() {
  useImages.disabled = enabled.disabled || !enabled.checked;
  useImages.checked = enabled.checked && (manualImages ?? asksForPostImages(input.value, hasUploads));
}
enabled.addEventListener('change', syncImages);
useImages.addEventListener('change', () => { manualImages = useImages.checked; });

export function resetSource(chat?: { postId?: string } | 'new') {
  manualImages = undefined;
  if (chat === 'new') enabled.checked = true;
  else if (chat) {
    enabled.checked = false;
    void initial.then(post => { enabled.checked = !!post && post.id === chat.postId; syncImages(); });
  }
  syncImages();
}

summarize.addEventListener('click', () => {
  enabled.checked = true;
  const prompt = 'Summarize the post and the main points of agreement and disagreement in the comments.';
  input.value = input.value.trim() ? prompt + '\n' + input.value : prompt;
  input.dispatchEvent(new Event('input'));
  input.focus();
});

export function updateSourceControls(locked: boolean, uploads: boolean) {
  hasUploads = uploads;
  enabled.disabled = summarize.disabled = locked;
  syncImages();
}

export async function sourceContext(signal: AbortSignal) {
  const post = await initial;
  if (!post || !enabled.checked) return;
  const requested = useImages.checked;
  const results = await chrome.scripting.executeScript({
    target: { tabId }, func: readRedditThread, args: [post.id, requested],
  }).catch(() => []);
  signal.throwIfAborted();
  const snapshot = results[0]?.result;
  if (!snapshot) {
    throw new ChatError('Could not read the original post. Open chat from the loaded Reddit thread or uncheck Include thread.');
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
