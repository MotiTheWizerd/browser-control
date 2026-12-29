export type Tab = chrome.tabs.Tab & { id: number };
export type Target = { tabId: number; url: string; documentId: string };
export type Approval = (reason: string) => Promise<void>;

export function webUrl(value?: string) {
  if (!value || !/^https?:\/\//i.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if (!url.username && !url.password) return url;
}

export function consequentialLink(url: URL) {
  return /delete|remove|unsubscribe|log.?out|sign.?out|confirm|purchase|checkout|submit|publish|transfer|payment|revoke|cancel/i.test(url.pathname + url.search);
}

export function summary(tab: Tab) {
  const url = webUrl(tab.url);
  return { id: tab.id, active: tab.active, host: url?.host ?? 'browser page',
    title: url ? tab.title?.split(/[?#]/, 1)[0].slice(0, 140) : undefined, status: tab.status, pinned: tab.pinned, muted: tab.mutedInfo?.muted };
}

export async function activeTab(windowId: number) {
  const [tab] = await chrome.tabs.query({ windowId, active: true });
  if (!tab?.id) throw Error('No active browser tab.');
  return tab as Tab;
}

export function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    function stop() { clearTimeout(timer); reject(signal.reason); }
    signal.addEventListener('abort', stop, { once: true });
  });
}

// Each turn starts on one tab. Only an agent navigation may rebind its target.
export class BrowserContext {
  private documentId?: string;
  private navigated = false;
  constructor(readonly windowId: number, public tab: Tab, readonly signal: AbortSignal, readonly approve: Approval) {}

  async check() {
    this.signal.throwIfAborted();
    const current = await activeTab(this.windowId);
    this.signal.throwIfAborted();
    if (current.id !== this.tab.id || current.url !== this.tab.url || (current.pendingUrl && current.pendingUrl !== current.url)) {
      throw Error('The active page changed outside this action. Stop and ask the user to continue.');
    }
    return current;
  }

  async document(): Promise<Target> {
    const tab = await this.check();
    if (!tab.url || !webUrl(tab.url)) throw Error('Open an HTTP or HTTPS page to use page tools.');
    if (!this.documentId) {
      const [page] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => location.href });
      if (!page?.documentId || page.result !== tab.url) throw Error('Page changed or is unavailable.');
      this.documentId = page.documentId;
    }
    this.signal.throwIfAborted();
    return { tabId: tab.id, url: tab.url, documentId: this.documentId };
  }

  async waitForPage(condition: string, expected: string, timeout: number) {
    const end = Date.now() + timeout;
    const start = this.tab.url;
    do {
      this.signal.throwIfAborted();
      const tab = await activeTab(this.windowId);
      if (tab.id !== this.tab.id) throw Error('The active tab changed.');
      const complete = tab.status === 'complete' && !tab.pendingUrl;
      const changed = tab.url !== start || this.navigated;
      const matched = condition === 'navigation' ? changed : condition === 'url_contains'
        ? !!expected && !!tab.url?.includes(expected) : true;
      if (complete && matched) {
        if (tab.url !== start || condition === 'navigation') this.documentId = undefined;
        this.tab = tab;
        this.navigated = false;
        return { verified: true, tab: summary(tab) };
      }
      if (Date.now() >= end) return { verified: false, timedOut: !!timeout, tab: summary(tab) };
      await pause(100, this.signal);
    } while (true);
  }

  async arrive(id: number, previous?: string) {
    this.documentId = undefined;
    const started = Date.now();
    for (;;) {
      this.signal.throwIfAborted();
      const tab = await activeTab(this.windowId);
      if (tab.id !== id) throw Error('A different tab is now active. Stop here.');
      const elapsed = Date.now() - started;
      if (elapsed >= 6500 || (tab.status !== 'loading' && !tab.pendingUrl &&
        (!previous || tab.url !== previous || elapsed >= 500))) {
        this.navigated = !!previous || tab.id !== this.tab.id;
        this.tab = tab;
        return summary(tab);
      }
      await pause(100, this.signal);
    }
  }
}
