// Exercise the actual extension in an isolated Chromium profile. The website
// fixtures and the provider's tool calls are scripted. No API key is needed.
import assert from 'node:assert/strict';
import { labelsFixture, testLabels } from './labels-smoke.mjs';
import { testControls } from './controls-smoke.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const binary = process.env.BROWSER_BIN || 'chromium';
const profile = mkdtempSync(join(binary.includes('/snap/') ? join(homedir(), 'snap/chromium/common') : tmpdir(), 'agent-test-'));
const browser = spawn(binary, ['--headless=new', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, '--load-extension=' + resolve('dist'),
  '--disable-features=DisableLoadExtensionCommandLineSwitch', 'about:blank'], { stdio: ['ignore','ignore','pipe'] });
let stderr = '', failure, clientForCleanup;
browser.stderr.on('data', data => { stderr += data; });
browser.on('error', error => { failure = error; });

async function until(read, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (failure) throw failure;
    if (browser.exitCode !== null) throw Error(stderr.slice(-600));
    const result = await read();
    if (result) return result;
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label);
}

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let sequence = 0;
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, ({ result, error }) => error ? reject(Error(error.message)) : resolve(result));
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  const client = {
    send,
    async evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    async intercept(handler) {
      client.handler = handler;
      await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    },
  };
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.id) {
      pending.get(event.id)?.(event);
      pending.delete(event.id);
    } else if (event.method === 'Fetch.requestPaused') {
      try {
        const [mime, body] = client.handler(event.params.request);
        send('Fetch.fulfillRequest', { requestId: event.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: mime }, { name: 'Access-Control-Allow-Origin', value: '*' }],
          body: Buffer.from(body).toString('base64') }).catch(error => { failure = error; });
      } catch (error) { failure = error; }
    }
  };
  return client;
}

const calls = [];
let step = 0;
function respond(request) {
  if (request.method !== 'POST') return ['application/json', '{"data":[{"id":"gpt-test","created":1}]}'];
  const { input, tools } = JSON.parse(request.postData);
  const last = input.at(-1);
  const data = last.output ? JSON.parse(last.output) : last;
  const next = calls.shift()?.(data);
  const output = [];
  const events = [];
  if (next) {
    const [name, args] = next;
    assert.ok(tools.some(tool => tool.name === name), name);
    output.push({ type: 'function_call', name, call_id: 'call_' + ++step, arguments: JSON.stringify(args) });
  } else events.push({ type: 'response.output_text.delta', delta: 'Test complete.' });
  events.push({ type: 'response.completed', response: { output } });
  return ['text/event-stream', events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')];
}

try {
  const port = await until(() => stderr.match(/DevTools listening on ws:\/\/127.0.0.1:(\d+)/)?.[1], 'Chromium');
  const targets = async () => (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const attach = async suffix => connect(await until(async () => (await targets()).find(t => t.url.endsWith(suffix)), suffix));
  const worker = await attach('background/worker.js');
  clientForCleanup = worker;
  await until(() => worker.evaluate("!!globalThis.chrome?.tabs"), 'extension worker');
  const tab = await attach('about:blank');
  await tab.intercept(() => ['text/html', '<title>Demo</title><span>Add file</span><button>Code</button>' +
    '<nav><button>Code</button></nav><input placeholder="Search posts"><textarea>private-field</textarea>' +
    '<button onclick="this.textContent=\'Submitted\'">Publish</button>']);
  await tab.send('Page.navigate', { url: 'https://www.reddit.com/' });
  const first = await worker.evaluate('chrome.tabs.query({active:true}).then(t=>t[0].id)');
  await until(() => tab.evaluate('document.title==="Demo"'), 'first page');
  await worker.evaluate("chrome.tabs.create({url:'about:blank'})");
  const second = await attach('about:blank');
  await second.intercept(() => ['text/html', labelsFixture]);
  await second.send('Page.navigate', { url: 'https://chatgpt.com/' });

  // An extension page provides the user gesture required to open the side panel.
  const helperId = await worker.evaluate("chrome.tabs.create({url:'popup.html#1',active:false}).then(t=>t.id)");
  const helper = await attach('popup.html#1');
  await until(() => helper.evaluate("!!globalThis.chrome?.tabs"), 'extension page');
  await helper.evaluate('chrome.tabs.query({active:true}).then(([t])=>chrome.sidePanel.open({windowId:t.windowId}))');
  const panel = await attach('/popup.html');
  await worker.evaluate('chrome.tabs.remove(' + helperId + ')');
  clientForCleanup = panel;
  const evaluate = panel.evaluate;
  await until(() => evaluate('document.querySelector("#site")?.textContent==="chatgpt.com"'), 'source');
  await panel.intercept(respond);
  await evaluate(`import(chrome.runtime.getURL('popup/credentials.js')).then(m =>
    m.savePreferences({active:'openai',openai:'gpt-test',webSearch:'off'},{openai:'test'}))`);
  await until(() => evaluate('document.querySelector("#current").textContent==="gpt-test"'), 'test model');

  async function send(message) {
    await evaluate(`(() => { const input=document.querySelector('textarea'); input.value=${JSON.stringify(message)};
      input.dispatchEvent(new Event('input')); document.querySelector('#send').click(); })()`);
  }
  async function done() {
    await until(() => evaluate('document.querySelector("#stop").hidden'), 'tool sequence');
    assert.equal(await evaluate('document.querySelector("#error").textContent'), '');
    assert.equal(calls.length, 0);
  }
  await testLabels({ calls, tab: second, send, done, until, evaluate });

  calls.push(message => {
    assert.equal(message.content, 'Can you move to Reddit?');
    return ['navigate', { url: 'reddit.com', mode: 'reuse' }];
  }, result => {
    assert.equal(result.id, first);
    return ['read_page', { mode: 'auto' }];
  }, result => {
    assert.match(result.text, /Add file/);
    assert.doesNotMatch(result.text, /private-field|Unrelated/);
  });
  await send('Can you move to Reddit?');
  await done();
  assert.equal(await worker.evaluate('chrome.tabs.query({}).then(t=>t.length)'), 2);
  assert.equal(await evaluate('document.querySelector("#site").textContent'), 'www.reddit.com');
  console.log('Switched to the existing tab and read the new page.');

  calls.push(() => ['inspect_dom', { query: 'Search posts' }],
    hits => ['fill', { id: hits.find(h => h.field).id, value: 'test draft' }],
    result => { assert.equal(result.updated, true); return ['inspect_dom', { query: 'Code' }]; },
    hits => ['edit_dom', { changes: [{ id: hits.find(h => h.tag === 'button' && h.parent !== 'nav').id,
      property: 'background-color', value: '#ff0000' }] }],
    result => { assert.equal(result[0].actual, 'rgb(255, 0, 0)'); });
  await send('Fill the search field and change Code beside Add file.');
  await done();
  assert.equal(await tab.evaluate("document.querySelector('input').value"), 'test draft');
  assert.equal(await tab.evaluate("document.querySelector('nav button').style.backgroundColor"), '');
  console.log('Filled an input and edited one of two matching buttons.');

  calls.push(() => ['site_edits', { action: 'save' }], result => assert.equal(result.completed, true));
  await send('Save those changes.');
  await done();
  await tab.evaluate('document.documentElement.dataset.beforeReload="yes"');
  await tab.send('Page.reload');
  await until(() => tab.evaluate('!document.documentElement.dataset.beforeReload && document.querySelector("button")?.style.backgroundColor==="rgb(255, 0, 0)"').catch(() => false), 'saved edit');
  console.log('Saved the edit through chat and restored it on reload.');

  calls.push(() => ['capture_view', {}], result =>
    assert.ok(result.content.some(item => item.type === 'input_image' && item.image_url.startsWith('data:image/jpeg;base64,'))));
  await send('Take a screenshot.');
  await until(() => evaluate('!document.querySelector("#approval").hidden'), 'screenshot approval');
  await send('approve');
  await done();
  console.log('Returned screenshot pixels after approval.');

  for (const verdict of ['decline', 'approve']) {
    calls.push(() => ['inspect_dom', { query: 'Publish' }], hits => ['click', { id: hits.find(h => h.tag === 'button').id }],
      result => verdict === 'approve' ? assert.equal(result.dispatched, 'click') : assert.match(result.error, /declined/));
    await send('Click Publish.');
    await until(() => evaluate('!document.querySelector("#approval").hidden'), 'approval');
    assert.equal(await tab.evaluate('document.body.lastElementChild.textContent'), 'Publish');
    await send(verdict);
    await done();
  }
  assert.equal(await tab.evaluate('document.body.lastElementChild.textContent'), 'Submitted');
  console.log('Decline blocked the click. Approve allowed one click.');
  await testControls({ calls, tab, send, done, until, evaluate });
} finally {
  if (browser.pid && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    // Some launchers spawn a child process. Ask the browser itself to exit.
    if (clientForCleanup) {
      void clientForCleanup.send('Browser.close').catch(() => {});
      const timeout = setTimeout(() => browser.kill(), 3000);
      await exited;
      clearTimeout(timeout);
    } else {
      browser.kill();
      await exited;
    }
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
