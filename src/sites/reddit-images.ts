import { readImage, type Attachment } from '../popup/images.js';

export function asksForPostImages(prompt: string, hasUploads = false) {
  if (hasUploads && !/\b(?:reddit|(?:main |original )?post|op['’]s|thread)\b|פוסט/i.test(prompt)) return false;
  if (/\b(?:text[- ]only|without|skip|ignore|exclude|no|do not|don['’]?t)\b.{0,40}\b(?:images?|pictures?|photos?|pics?|screenshots?|gallery|diagrams?)\b/i.test(prompt)) return false;
  return /\b(?:images?|pictures?|pics?|photos?|screenshots?|screen shots?|diagrams?|charts?|graphs?|infographics?|memes?|galler(?:y|ies)|slides?|illustrations?|visuals?)\b|תמונ(?:ה|ות)|צילום מסך/i.test(prompt);
}

// URLs come from an untrusted page. Recheck the origin in extension code,
// keep signed query strings local, and group different sizes of the same file.
export function groupPostImages(candidates: string[][]) {
  const groups = new Map<string, Set<string>>();
  for (const alternatives of candidates) {
    const urls = alternatives.filter(value => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return !url.username && !url.password && !url.port && url.protocol === 'https:'
        && ['i.redd.it', 'preview.redd.it', 'external-preview.redd.it'].includes(url.hostname)
        && !/\/(?:snoovatar|avatars?|emojis?|awards?|communityIcon|profileIcon)[-/.]/i.test(url.pathname);
    });
    if (!urls.length) continue;
    const first = new URL(urls[0]);
    const id = first.hostname === 'external-preview.redd.it' ? first.origin + first.pathname
      : first.pathname.replace(/^\/(?:.*-v\d+-)?/, '').replace(/\.(?:png|jpeg|jpg|webp|gif|avif)$/i, '');
    const group = groups.get(id) ?? new Set<string>();
    for (const url of urls) group.add(url);
    groups.set(id, group);
  }
  return [...groups.values()].map(urls => [...urls]);
}

async function download(url: string, signal: AbortSignal): Promise<Attachment> {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
  });
  const limit = 14_000_000;
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.ok || !response.body || !mime || !/^image\/(png|jpeg|webp|avif|gif)$/.test(mime)
    || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Unsupported image response');
  }
  let size = 0;
  const parts: BlobPart[] = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error('Post image too large');
    parts.push(chunk);
  }
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(new Blob(parts, { type: mime }));
  try {
    // Normalize platform formats, strip metadata and bound the vision payload.
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: .94 });
    return readImage(new File([blob], 'post.webp', { type: blob.type }));
  } finally {
    bitmap.close();
  }
}

export async function loadPostImages(candidates: string[][], signal: AbortSignal) {
  const groups = groupPostImages(candidates);
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(18_000)]);
  const loaded = await Promise.all(groups.slice(0, 4).map(async (urls, index) => {
    for (const url of urls.slice(0, 3)) {
      if (timeout.aborted) break;
      try {
        const image = await download(url, AbortSignal.any([timeout, AbortSignal.timeout(8000)]));
        return { index: index + 1, image };
      } catch {
        // A full-size URL can fail while its preview is still available.
      }
    }
  }));
  signal.throwIfAborted();
  return { found: groups.length, loaded: loaded.filter(item => item !== undefined) };
}
