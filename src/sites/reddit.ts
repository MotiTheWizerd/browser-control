interface CommentText {
  id: number;
  replyTo?: number;
  text: string;
}

export interface RedditThread {
  title: string;
  body: string;
  imageDescriptions: string[];
  media: string[][];
  comments: CommentText[];
  readable: number;
  reported?: number;
  shortened: boolean;
}

export function redditPost(url: URL) {
  if (url.protocol !== 'https:' || !['www.reddit.com', 'reddit.com', 'old.reddit.com'].includes(url.hostname)) return;
  const match = /^\/(?:r\/([\w]+)\/)?comments\/([a-z0-9]+)(?:\/|$)/i.exec(url.pathname);
  if (match) return { id: match[2].toLowerCase(), label: match[1] ? 'r/' + match[1] : 'Reddit' };
}

// Chrome serializes this function into the source tab's isolated world.
// Keep its dependencies inside the function and return only plain data.
export function readRedditThread(expectedId: string, collectImages = false): RedditThread | null {
  const match = /^\/(?:r\/\w+\/)?comments\/([a-z0-9]+)(?:\/|$)/i.exec(location.pathname);
  if (location.protocol !== 'https:' || !['www.reddit.com', 'reddit.com', 'old.reddit.com'].includes(location.hostname)
    || match?.[1].toLowerCase() !== expectedId) return null;

  const fullname = 't3_' + expectedId;
  const old = location.hostname === 'old.reddit.com';
  const post = old
    ? document.querySelector('.link[data-fullname="' + fullname + '"]')
    : document.querySelector('shreddit-post[id="' + fullname + '"], shreddit-post[thingid="' + fullname + '"]');
  if (!post) return null;

  function clean(element: Element | null) {
    if (!element) return '';
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll('script,style,template,form,button,input,textarea,[contenteditable],shreddit-comment,[hidden],[aria-hidden=true]')
      .forEach(node => node.remove());
    copy.querySelectorAll('p,li,br,blockquote,pre').forEach(node => node.after('\n'));
    return (copy.textContent ?? '').replace(/[^\S\n]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  }
  let shortened = false;
  function clip(text: string, size: number) {
    if (text.length <= size) return text;
    shortened = true;
    return text.slice(0, size - 1) + '…';
  }
  const title = clean(post.querySelector(old ? 'a.title' : 'h1, [slot="title"]'))
    || post.getAttribute('post-title')?.trim();
  if (!title) return null;
  const body = clean(post.querySelector(old ? '.usertext-body .md'
    : '[slot="text-body"], [id$="-post-rtjson-content"], [data-testid="post-content"]'));
  const imageDescriptions = new Set<string>();
  const media: string[][] = [];
  const redditImage = /^https:\/\/(?:preview|i|external-preview)\.redd\.it\//i;
  function addImage(...sources: (string | null | undefined)[]) {
    const urls = sources.filter((url): url is string => !!url && url.length < 4096 && redditImage.test(url));
    if (urls.length && collectImages) media.push([...new Set(urls)]);
  }
  addImage(post.getAttribute('content-href'), post.getAttribute('data-url'));
  for (const img of post.querySelectorAll<HTMLImageElement>('img')) {
    if (img.closest('shreddit-comment, shreddit-ad-post, aside, header, [slot="credit-bar"], [slot="post-flair"], [slot="author"], faceplate-avatar, [data-testid="post-avatar"]')) continue;
    if (img.matches('[class*="avatar" i], [class*="icon" i], [class*="emoji" i]')) continue;
    const srcset = (img.srcset || img.getAttribute('data-srcset') || '').split(',')
      .map(part => part.trim().split(/\s+/))
      .sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
    const sources = [img.closest('a')?.href, ...srcset.map(([url]) => url),
      img.getAttribute('data-src'), img.getAttribute('data-lazy-src'), img.currentSrc, img.src];
    if (!sources.some(url => url && redditImage.test(url))) continue;
    if (img.alt.trim() && imageDescriptions.size < 4) imageDescriptions.add(clip(img.alt.trim(), 600));
    addImage(...sources);
    if (media.length >= 80) break;
  }
  if (old) {
    addImage(post.querySelector<HTMLAnchorElement>('a.title')?.href);
  }

  const candidates = document.querySelectorAll(old ? '.commentarea .thing.comment' : 'shreddit-comment');
  const comments: CommentText[] = [];
  const ids = new Map<string, number>();
  const seen = new Set<string>();
  let readable = 0;
  for (const node of candidates) {
    const tree = node.closest('shreddit-comment-tree');
    const owner = node.getAttribute('postid') || tree?.getAttribute('post-id') || tree?.getAttribute('postid');
    if (owner && owner !== fullname && owner !== expectedId) continue;
    if (node.closest('aside, [slot="right-sidebar"], shreddit-ad-post, [hidden]')) continue;
    const id = node.getAttribute('thingid') || node.getAttribute('data-fullname') || node.id;
    if (id && seen.has(id)) continue;
    const element = node.querySelector(old ? ':scope > .entry .usertext-body .md'
      : '[slot="comment"], [id$="-comment-rtjson-content"], [data-testid="comment"]');
    if (!element || element.closest(old ? '.thing.comment' : 'shreddit-comment') !== node) continue;
    const text = clean(element);
    if (!text || /^\[(?:deleted|removed)\]$/i.test(text)) continue;
    if (id) seen.add(id);
    readable++;
    if (comments.length >= 150) {
      shortened = true;
      continue;
    }
    const ancestor = node.parentElement?.closest(old ? '.thing.comment' : 'shreddit-comment');
    const parent = node.getAttribute('parentid') || ancestor?.getAttribute('thingid') || ancestor?.getAttribute('data-fullname');
    const replyTo = parent ? ids.get(parent) : undefined;
    const item = { id: comments.length + 1, replyTo, text: clip(text, 1800) };
    if (id) ids.set(id, item.id);
    comments.push(item);
  }
  // Keep short replies intact and share the remaining text budget across
  // long ones. Sorting a copy preserves the original discussion order.
  let remaining = 24_000;
  let left = comments.length;
  for (const comment of [...comments].sort((a, b) => a.text.length - b.text.length)) {
    comment.text = clip(comment.text, Math.floor(remaining / left));
    remaining -= comment.text.length;
    left--;
  }
  const count = post.getAttribute('comment-count') ?? post.getAttribute('data-comments-count');
  return {
    title: clip(title, 400), body: clip(body, 10_000), imageDescriptions: [...imageDescriptions], media,
    comments, readable, reported: count && /^\d+$/.test(count) ? Number(count) : undefined, shortened,
  };
}
