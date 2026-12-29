import { readPage } from '../sites/page.js';
import { readRedditThread, redditPost } from '../sites/reddit.js';
import { loadPostImages } from '../sites/reddit-images.js';
import { BrowserContext, pause } from './context.js';
import { choice, integer, Registry, text, VisualResult } from './registry.js';

function queryPage(mode: string, query: string) {
  const excluded = 'input,textarea,select,script,style,[hidden],[aria-hidden=true],[contenteditable],[role=textbox]';
  if (mode === 'info') {
    return { title: document.title.split(/[?#]/, 1)[0].slice(0, 180), path: location.origin + location.pathname,
      language: document.documentElement.lang, state: document.readyState, viewport: [innerWidth, innerHeight],
      scrollY, height: document.documentElement.scrollHeight };
  }
  if (mode === 'viewport') {
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const lines = [];
    let length = 0;
    for (let node = nodes.nextNode(); node && length < 12000; node = nodes.nextNode()) {
      const el = node.parentElement!;
      const value = node.textContent?.trim();
      if (!value || el.closest(excluded)) continue;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (!rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth
        || getComputedStyle(el).visibility !== 'visible') continue;
      lines.push(value.slice(0, 12000 - length));
      length += value.length;
    }
    return { lines, scrollY, height: document.documentElement.scrollHeight };
  }
  if (mode === 'media') {
    const media = [];
    for (const el of document.querySelectorAll('img,video,audio,figure,canvas')) {
      if (el.closest(excluded) || !el.getClientRects().length) continue;
      const { width, height, top } = el.getBoundingClientRect();
      media.push({ tag: el.localName, label: (el.getAttribute('alt') || el.getAttribute('aria-label') || '').slice(0, 150),
        width: Math.round(width), height: Math.round(height), top: Math.round(top) });
      if (media.length === 40) break;
    }
    return { media };
  }
  if (mode === 'tables') {
    const tables: string[][][] = [];
    let remaining = 15000;
    for (const table of document.querySelectorAll('table')) {
      if (table.closest(excluded) || !table.getClientRects().length) continue;
      const rows = [];
      for (const row of Array.from(table.rows).slice(0, 100)) {
        if (row.closest(excluded) || !row.getClientRects().length) continue;
        rows.push(Array.from(row.cells).slice(0, 24).map(cell => {
          if (cell.querySelector(excluded) || cell.closest(excluded)) return '';
          const content = cell.innerText.trim().slice(0, Math.min(300, Math.max(0, remaining)));
          remaining -= content.length + 1;
          return content;
        }));
        if (remaining <= 0) break;
      }
      tables.push(rows);
      if (remaining <= 0 || tables.length === 5) break;
    }
    return { tables, truncated: remaining <= 0 || tables.length < document.querySelectorAll('table').length };
  }
  if (mode === 'selection') {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return { text: '' };
    const fragment = selection.getRangeAt(0).cloneContents();
    if (selection.anchorNode?.parentElement?.closest(excluded) || selection.focusNode?.parentElement?.closest(excluded)
      || fragment.querySelector(excluded)) return { text: '', error: 'Selection includes an excluded field.' };
    return { text: selection.toString().slice(0, 10000) };
  }
  if (mode === 'links') {
    const links = [];
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!['http:', 'https:'].includes(anchor.protocol) || anchor.closest(excluded) || !anchor.getClientRects().length) continue;
      const label = (anchor.innerText || anchor.getAttribute('aria-label') || '').trim().slice(0, 140);
      const path = anchor.origin + anchor.pathname;
      if ((label + ' ' + path).toLowerCase().includes(query.toLowerCase())) {
        links.push({ label, path: path.slice(0, 400), hasQuery: !!anchor.search });
      }
      if (links.length === 50) break;
    }
    return { links };
  }
  if (mode === 'scroll') {
    const y = window.scrollY;
    const step = Math.round(innerHeight * 0.85);
    const top = query === 'top' ? 0 : query === 'bottom' ? document.documentElement.scrollHeight
      : y + (query === 'down' ? step : -step);
    window.scrollTo({ top, behavior: 'instant' });
    return { from: y, to: scrollY, height: document.documentElement.scrollHeight, viewport: innerHeight };
  }
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const matches = [];
  for (let node = nodes.nextNode(); node && matches.length < 12; node = nodes.nextNode()) {
    const el = node.parentElement!;
    const value = node.textContent ?? '';
    const index = value.toLowerCase().indexOf(query.toLowerCase());
    if (index < 0 || el.closest(excluded) || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') continue;
    if (!matches.length) el.scrollIntoView({ block: 'center', behavior: 'instant' });
    matches.push(value.slice(Math.max(0, index - 90), index + query.length + 90));
  }
  return { matches };
}

export function registerPages(registry: Registry, ctx: BrowserContext) {
  async function target() {
    const { tabId, documentId } = await ctx.document();
    return { tabId, documentIds: [documentId] };
  }
  async function query(mode: string, value = '') {
    const [response] = await chrome.scripting.executeScript({ target: await target(), func: queryPage, args: [mode, value] });
    if (!response?.result) throw Error('Cannot read this page.');
    return response.result;
  }
  registry.add('read_page', 'Read loaded text on the active tab. Automatically reads a Reddit post and its comments. Request post_images for Reddit photos. Use page_text for the generic reader.',
    { mode: choice('auto','post_images','page_text') }, async ({ mode }) => {
      const frame = await target();
      const url = ctx.tab.url!;
      const post = redditPost(new URL(url));
      if (post && mode !== 'page_text') {
        const [result] = await chrome.scripting.executeScript({ target: frame, func: readRedditThread, args: [post.id, mode === 'post_images'] });
        if (result?.result) {
          const { media, ...thread } = result.result;
          if (mode === 'auto') return { subreddit: post.label, ...thread };
          const photos = await loadPostImages(media, ctx.signal);
          return new VisualResult({ subreddit: post.label, ...thread, available: photos.found,
            included: photos.loaded.map(p => p.index) }, photos.loaded.map(p => p.image));
        }
      }
      const [result] = await chrome.scripting.executeScript({ target: frame, func: readPage, args: [url] });
      if (!result?.result) throw Error('No loaded text. Wait or inspect the visible elements.');
      return result.result;
    });
  registry.add('extract_page', 'Read the visible viewport after scrolling, page info (title, path, dimensions), tables as rows, or media descriptions and positions.',
    { mode: choice('info','viewport','tables','media') }, async ({ mode }) => query(mode));
  registry.add('read_selection', 'Read text the user highlighted on the page.', {}, async () => query('selection'));
  registry.add('read_links', 'Find up to 50 visible links by label or path. Empty query lists all. Query strings omitted.', { query: text(200) },
    async ({ query: filter }) => query('links', filter));
  registry.add('find_text', 'Scroll to the first visible text match and return snippets.', { query: text(160) },
    async ({ query: filter }) => {
      if (!filter.trim()) throw Error('Specify text to find.');
      return query('find', filter);
    });
  registry.add('scroll', 'Scroll the page by one viewport or jump to an end.', { direction: choice('up','down','top','bottom') },
    async ({ direction }) => query('scroll', direction));
  registry.add('wait', 'Wait for dynamic page updates before checking again, up to 5 seconds.', { milliseconds: integer(100, 5000) },
    async ({ milliseconds }) => {
      await pause(milliseconds, ctx.signal);
      return { status: (await ctx.check()).status };
    });
  registry.add('capture_view', 'Capture a fresh viewport for visual verification or coordinate targeting. Requires chat approval. Use returned capture ID and CSS pixel coordinates.', {},
    () => captureView(ctx));
}

export async function captureView(ctx: BrowserContext, observation?: unknown) {
  const { tabId, documentId, url } = await ctx.document();
  const target = { tabId, documentIds: [documentId] };
  await ctx.approve('Share a screenshot of ' + new URL(url).host + ' with the model? It includes visible private fields.');
  await ctx.check();
  const capture = crypto.randomUUID();
  const [before] = await chrome.scripting.executeScript({ target, args: [capture], func: id => {
    if (document.visibilityState !== 'visible') return;
    window.quillCapture = { capture: id, width: innerWidth, height: innerHeight, scrollX, scrollY,
      ratio: devicePixelRatio, time: performance.now(), url: location.href };
    return { width: innerWidth, height: innerHeight };
  } });
  if (!before?.result) throw Error('Page unavailable for screenshot.');
  const { width, height } = before.result;
  await ctx.check();
  const image = new Image();
  image.src = await chrome.tabs.captureVisibleTab(ctx.windowId, { format: 'jpeg', quality: 85 });
  await image.decode();
  await ctx.check();
  const [after] = await chrome.scripting.executeScript({ target, args: [capture], func: id => {
    const frame = window.quillCapture;
    return frame && frame.capture === id && frame.width === innerWidth && frame.height === innerHeight
      && frame.ratio === devicePixelRatio && frame.scrollX === scrollX && frame.scrollY === scrollY;
  } });
  if (!after?.result) throw Error('The viewport changed. Request another screenshot.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  if (dataUrl.length > 9_000_000 || !dataUrl.startsWith('data:image/jpeg;')) throw Error('Screenshot too large.');
  return new VisualResult({ capture, width, height, coordinates: 'CSS pixels from top left', observation },
    [{ dataUrl, mediaType: 'image/jpeg' }]);
}
