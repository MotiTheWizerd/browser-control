import { compileDesign, styleKey } from '../shared/styles.js';
import { hasType, ping, ready } from '../shared/messages.js';

chrome.action.onClicked.addListener(tab => {
  // Chrome requires this call to happen directly in the click or shortcut.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
  if (hasType(message, ping.type)) respond(ready);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!hasType(message, 'appearance.read') || !sender.url || sender.frameId !== 0) return;
  const key = styleKey(new URL(sender.url).hostname);
  chrome.storage.local.get(key).then(data => respond(data[key] ? compileDesign(data[key]).css : ''))
    .catch(() => respond(''));
  return true;
});

chrome.storage.local.onChanged.addListener(async changes => {
  if (!Object.keys(changes).some(key => key.startsWith('appearance:'))) return;
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id && tab.url && changes[styleKey(new URL(tab.url).hostname)]) {
      void chrome.tabs.sendMessage(tab.id, { type: 'appearance.refresh' }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!hasType(message, 'dom.read') || !sender.url || sender.frameId !== 0) return;
  const key = 'dom:' + new URL(sender.url).hostname;
  chrome.storage.local.get(key).then(data => respond(data[key] ?? [])).catch(() => respond([]));
  return true;
});

chrome.storage.local.onChanged.addListener(async changes => {
  if (!Object.keys(changes).some(key => key.startsWith('dom:'))) return;
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id && tab.url && changes['dom:' + new URL(tab.url).hostname]) {
      void chrome.tabs.sendMessage(tab.id, { type: 'dom.refresh' }).catch(() => {});
    }
  }
});
