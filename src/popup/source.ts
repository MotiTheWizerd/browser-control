import { redditPost } from '../sites/reddit.js';
import { activeTab, webUrl } from '../browser/context.js';

// A floating chat controls its original browser window, never its own popup.
const parentId = Number(location.hash.slice(1));
export const docked = !parentId;
export const sourceWindow = parentId ? Promise.resolve(parentId) : chrome.windows.getCurrent().then(w => w.id);

const site = document.querySelector<HTMLElement>('#site')!;
document.querySelector<HTMLElement>('#source')!.hidden = false;
let revision = 0;

async function refreshSource() {
  const request = ++revision;
  const id = await sourceWindow;
  const tab = id ? await activeTab(id).catch(() => undefined) : undefined;
  if (request !== revision) return;
  const url = webUrl(tab?.url);
  site.textContent = site.title = url ? redditPost(url)?.label ?? url.hostname : 'Browser page';
}

chrome.tabs.onUpdated.addListener(async (_, change, tab) => {
  if ((change.url || change.status) && tab.active && tab.windowId === await sourceWindow) void refreshSource();
});
chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  if (windowId === await sourceWindow) void refreshSource();
});
chrome.windows.onRemoved.addListener(async id => {
  if (id === await sourceWindow) { revision++; site.textContent = 'Window closed'; }
});
void refreshSource();
