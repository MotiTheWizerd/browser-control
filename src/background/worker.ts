import { hasType, ping, ready } from '../shared/messages.js';

chrome.action.onClicked.addListener(async tab => {
  // The popup becomes the active tab as soon as it opens.
  const url = new URL(chrome.runtime.getURL('popup.html'));
  if (tab.id !== undefined) url.hash = String(tab.id);
  await chrome.windows.create({
    type: 'popup',
    url: url.href,
    width: 380,
    height: 460,
    focused: true,
  });
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
  if (hasType(message, ping.type)) respond(ready);
});
