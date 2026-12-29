import { activeTab, BrowserContext, consequentialLink, summary, webUrl, type Tab } from './context.js';
import { choice, integer, Registry, text } from './registry.js';

function destination(value: string) {
  const address = value.trim();
  const url = webUrl(/^[\w.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(address) ? 'https://' + address : address);
  if (!url) throw Error('Use a full HTTP(S) URL without credentials or a domain.');
  return url;
}

export function registerTabs(registry: Registry, ctx: BrowserContext) {
  const tabs = async () => (await chrome.tabs.query({ windowId: ctx.windowId }))
    .filter((tab): tab is Tab => !!tab.id && !!webUrl(tab.url));
  async function switchTo(tab: Tab) {
    await ctx.check();
    const fresh = await chrome.tabs.get(tab.id);
    if (fresh.windowId !== ctx.windowId || fresh.url !== tab.url) throw Error('Tab changed. List tabs again.');
    ctx.signal.throwIfAborted();
    await chrome.tabs.update(tab.id, { active: true });
    return ctx.arrive(tab.id);
  }
  registry.add('list_tabs', 'List web tabs in this browser window. Filter by site or title, or use an empty string for all.', { query: text(150) },
    async ({ query }) => {
      const matches = (await tabs()).map(summary).filter(tab => (tab.host + ' ' + tab.title).toLowerCase().includes(query.toLowerCase()));
      return { tabs: matches.slice(0, 75), total: matches.length };
    });
  registry.add('switch_tab', 'Activate an existing tab by ID from list_tabs. Subsequent tools operate on that tab.', { id: integer(1, 2147483647) },
    async ({ id }) => {
      const target = (await tabs()).find(tab => tab.id === id);
      if (!target) throw Error('Tab unavailable in this window.');
      return switchTo(target);
    });
  registry.add('navigate', 'Go to a domain or HTTP(S) URL. Use reuse for "go to Reddit": switches to a matching open tab or opens a new one. current replaces the active page, new always creates a tab.',
    { url: text(4096), mode: choice('reuse', 'new', 'current') }, async ({ url, mode }) => {
      const to = destination(url);
      if (mode === 'reuse') {
        const match = (await tabs()).filter(tab => {
          const site = webUrl(tab.url)!;
          return to.href === site.href || (to.pathname === '/' && !to.search && !to.hash
            && site.protocol === to.protocol && site.host.replace(/^www\./, '') === to.host.replace(/^www\./, ''));
        }).sort((a,b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
        if (match) return switchTo(match);
      }
      if (consequentialLink(to)) await ctx.approve('Navigate to ' + to.host + to.pathname.slice(0, 120) + '? This URL may trigger a site action.');
      const current = await ctx.check();
      if (mode === 'current') {
        await chrome.tabs.update(current.id, { url: to.href });
        return ctx.arrive(current.id, current.url);
      }
      const created = await chrome.tabs.create({ windowId: ctx.windowId, url: to.href, active: true });
      return ctx.arrive(created.id!);
    });
  registry.add('tab_action', 'Operate on the active web tab. Close asks for confirmation in chat.',
    { action: choice('back','forward','reload','duplicate','pin','unpin','mute','unmute','close') },
    async ({ action }) => {
      const tab = await ctx.check();
      if (!webUrl(tab.url)) throw Error('Choose a web tab first.');
      const id = tab.id;
      switch (action) {
        case 'back': await chrome.tabs.goBack(id); break;
        case 'forward': await chrome.tabs.goForward(id); break;
        case 'reload': await chrome.tabs.reload(id); break;
        case 'duplicate': {
          const copy = await chrome.tabs.duplicate(id);
          if (!copy?.id) throw Error('Could not duplicate this tab.');
          await chrome.tabs.update(copy.id, { active: true });
          return ctx.arrive(copy.id);
        }
        case 'pin': case 'unpin': await chrome.tabs.update(id, { pinned: action === 'pin' }); return summary(await ctx.check());
        case 'mute': case 'unmute': await chrome.tabs.update(id, { muted: action === 'mute' }); return summary(await ctx.check());
        case 'close':
          if ((await chrome.tabs.query({ windowId: ctx.windowId })).length === 1) throw Error('Cannot close the last tab hosting the chat.');
          await ctx.approve('Close the active tab on ' + summary(tab).host + '? Unsaved changes could be lost.');
          await ctx.check();
          await chrome.tabs.remove(id);
          return ctx.arrive((await activeTab(ctx.windowId)).id);
      }
      return ctx.arrive(id, tab.url);
    });
  registry.add('move_tab', 'Move the active tab to a one-based position. Use 0 for the end.', { position: integer(0, 10000) },
    async ({ position }) => {
      const tab = await ctx.check();
      await chrome.tabs.move(tab.id, { index: position - 1 });
      return { position: (await ctx.check()).index + 1 };
    });
  registry.add('zoom', 'Set the active tab zoom percentage, 25 to 500. Zero restores default.', { percent: integer(0, 500) },
    async ({ percent }) => {
      const tab = await ctx.check();
      if (percent && percent < 25) throw Error('Minimum zoom is 25%.');
      await chrome.tabs.setZoom(tab.id, percent / 100);
      return { percent: Math.round(100 * await chrome.tabs.getZoom(tab.id)) };
    });
}
