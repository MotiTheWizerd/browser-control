import { hasType, ping, ready } from '../shared/messages.js';
import './chat.js';

const status = document.querySelector('output')!;
const shortcut = document.querySelector<HTMLButtonElement>('#shortcut')!;

shortcut.addEventListener('click', () => {
  void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

void chrome.commands.getAll().then(commands => {
  shortcut.hidden = commands.some(command => command.name === '_execute_action' && command.shortcut);
});

try {
  const response: unknown = await chrome.runtime.sendMessage(ping);
  if (!hasType(response, ready.type)) throw new Error('Unexpected worker reply');
  status.dataset.state = 'ready';
  status.value = 'Ready';
} catch (error) {
  console.error(error);
  status.dataset.state = 'error';
  status.value = 'Worker offline';
}
