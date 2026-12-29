import type { Conversation } from './history-store.js';
import type { Selection } from './chat-api.js';
import type { Attachment } from './images.js';

export interface Handoff {
  chat: Conversation;
  selection: Selection;
  draft: string;
  images: Attachment[];
  shareThread: boolean;
}

// The panel and the floating window share an origin, so the open chat moves
// between them in memory, including drafts and images that are not saved.
export async function popOut(windowId: number, handoff: Handoff) {
  const token = crypto.randomUUID();
  const channel = new BroadcastChannel('popout-' + token);
  try {
    const moved = new Promise<void>((resolve, reject) => {
      channel.onmessage = ({ data }) => {
        if (data === 'ready') channel.postMessage(handoff);
        else if (data === 'received') resolve();
      };
      setTimeout(() => reject(new Error('The window did not answer')), 10_000);
    });
    const url = new URL(chrome.runtime.getURL('popup.html'));
    url.searchParams.set('from', token);
    url.hash = String(windowId);
    await Promise.all([moved, chrome.windows.create({
      type: 'popup', url: url.href, width: 380, height: 460, focused: true,
    })]);
  } finally {
    channel.close();
  }
}

export function receiveChat(accept: (handoff: Handoff) => void) {
  const url = new URL(location.href);
  const token = url.searchParams.get('from');
  if (!token) return;
  // A later reload of this window should start normally.
  url.searchParams.delete('from');
  history.replaceState(null, '', url);
  const channel = new BroadcastChannel('popout-' + token);
  channel.onmessage = ({ data }) => {
    accept(data);
    channel.postMessage('received');
    channel.close();
  };
  channel.postMessage('ready');
}
