import { hasType, ping, ready } from '../shared/messages.js';

chrome.action.onClicked.addListener(tab => {
  // Chrome requires this call to happen directly in the click or shortcut.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
  if (hasType(message, ping.type)) respond(ready);
});
