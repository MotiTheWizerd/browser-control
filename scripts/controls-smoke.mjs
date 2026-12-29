import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export async function testControls({ calls, tab, send, done, until, evaluate }) {
  const fixture = readFileSync(new URL('../tests/fixtures/controls.html', import.meta.url), 'utf8');
  await tab.evaluate('document.open();document.write(' + JSON.stringify(fixture) + ');document.close()');
  const locate = (role, name, context = '', selector = '') => ({ role, name, context, selector });
  const editor = locate('textbox', 'Message');
  const submit = locate('button', 'Send message');
  const inspect = () => ['inspect_page', { query: '', role: '', context: '', offset: 0 }];
  const act = (target, action, value = '') => ['act', { target, action, value }];
  const wait = (target, condition, expected = '') => ['wait_for', { target, condition, expected, timeout_ms: 2000 }];
  const verify = (target, condition, expected = '') => ['verify', { target, condition, expected }];
  const approve = async () => {
    await until(() => evaluate('!document.querySelector("#approval").hidden'), 'approval prompt');
    await send('approve');
  };
  let ref;
  calls.push(inspect, page => {
    assert.doesNotMatch(JSON.stringify(page), /hidden-password|hidden-card/);
    assert.equal(page.controls.find(c => c.name === 'Search list').value, 'draft');
    assert.equal(page.controls.find(c => c.name === 'Send message').enabled, false);
    ref = page.controls.find(c => c.role === 'textbox' && c.name === 'Message').id;
    return act(locate('button','Code'), 'click');
  }, error => {
    assert.match(error.error, /Ambiguous/);
    return act(locate('button','Code','Add file'), 'focus');
  }, result => {
    assert.equal(result.verified, true, JSON.stringify(result));
    assert.match(result.observed.context, /toolbar/);
  });
  await send('Inspect both Code controls.');
  await done();
  assert.equal(await evaluate('[...document.querySelectorAll(".message.user")].at(-1).textContent'), 'Inspect both Code controls.');
  console.log('Scoped duplicate controls and checked message rendering.');

  await tab.evaluate('document.querySelector("#editor").outerHTML = document.querySelector("#editor").outerHTML');
  calls.push(() => act(ref, 'fill', 'Local draft'), result => {
    assert.equal(result.verified, true, JSON.stringify(result));
    return wait(submit, 'enabled');
  }, result => {
    assert.equal(result.verified, true, JSON.stringify(result));
    return act(result.observed.id, 'click');
  }, result => {
    assert.equal(result.dispatched, 'click');
    return wait(locate('dialog','Sent'), 'visible');
  }, result => {
    assert.equal(result.verified, true, JSON.stringify(result));
    return verify(result.observed.id, 'text', 'Local draft');
  }, result => assert.equal(result.verified, true, JSON.stringify(result)));
  await send('Use the replaced editor, wait for Send and verify the result.');
  await approve();
  await done();
  assert.equal(await tab.evaluate('document.querySelectorAll("[role=dialog]").length'), 1);
  console.log('Re-resolved the editor and verified an asynchronous confirmation after one approved click.');

  // Exercise additional tools through the same registry, without provider traffic.
  await evaluate(`import(chrome.runtime.getURL('browser/index.js')).then(async m => {
    const win = await chrome.windows.getCurrent();
    const { agent } = await m.browserAgent(win.id,new AbortController().signal,async () => {},()=>{});
    window.testAction = (name,args) => agent.call(name,args).catch(e => ({error:e.message}));
  })`);
  const run = ([name, args]) => evaluate('window.testAction(' + JSON.stringify(name) + ',' + JSON.stringify(args) + ')');
  const code = locate('button', 'Code', 'Add file');
  const previous = (await run(verify(code, 'state'))).observed;
  await run(act(code, 'click'));
  assert.equal((await run(wait(previous.id, 'changed'))).verified, true);
  assert.equal((await run(verify(code, 'expanded'))).verified, true);
  await tab.evaluate('document.querySelector("[aria-expanded]").textContent = "Remove"');
  assert.match((await run(act(previous.id, 'click'))).error, /changed/);
  const missing = await run(['wait_for', { target: locate('dialog', 'Not present'), condition: 'visible', expected: '', timeout_ms: 100 }]);
  assert.equal(missing.verified, false);
  assert.equal(missing.timedOut, true);
  const check = locate('checkbox', 'Alerts');
  assert.equal((await run(act(check, 'check'))).verified, true);
  assert.equal((await run(act(check, 'check'))).dispatched, false);
  assert.equal((await run(act(check, 'uncheck'))).verified, true);
  assert.equal((await run(act(check, 'toggle'))).verified, true);
  assert.equal((await run(act(locate('slider','Scale'), 'set_slider', '81'))).verified, true);
  assert.equal((await run(act(locate('combobox','Theme'), 'select', 'Dark'))).verified, true);
  assert.equal((await run(act(locate('','','','#box'), 'resize', '20,15'))).verified, true);
  const control = locate('textbox','Search list');
  await tab.evaluate(`(() => {
    const field = document.querySelector("#filter");
    field.disabled = true;
    setTimeout(() => {
      field.disabled = false;
      const motion = field.animate([{transform:"translateX(40px)"},{transform:"translateX(0)"}], {duration:300});
      field.oninput = () => { field.dataset.moving = String(motion.playState === "running"); };
    }, 150);
  })()`);
  assert.equal((await run(act(control, 'type', ' more'))).observed.value, 'draft more');
  assert.equal(await tab.evaluate('document.querySelector("#filter").dataset.moving'), 'false');
  await tab.evaluate('document.querySelector("#overlay").hidden=false');
  assert.match((await run(act(control, 'fill','blocked'))).error, /covered/);
  await tab.evaluate('document.querySelector("#overlay").hidden=true');
  assert.equal((await run(verify(control, 'value', 'draft more'))).verified, true);
  console.log('Checked toggles, slider, dropdown, resize, typing and obstruction handling.');

  const canvas = locate('canvas', 'Draw');
  await run(act(canvas, 'scroll_to'));
  const [x,y] = (await run(verify(canvas, 'state'))).observed.rect;
  const shot = await evaluate('window.testAction("capture_view",{}).then(result=>result.data)');
  const point = { capture: shot.capture, x: x + 16, y: y + 12 };
  await run(act(point,'click'));
  assert.equal(await tab.evaluate('document.querySelector("canvas").dataset.hit'), '16,12');
  await run(act(canvas, 'double_click'));
  await run(act(canvas, 'right_click'));
  await run(act(canvas, 'drag', [x + 96, y + 14].join(',')));
  const flags = await tab.evaluate('({...document.querySelector("canvas").dataset})');
  assert.equal(flags.double, 'yes');
  assert.equal(flags.menu, 'yes');
  assert.equal(flags.moved, 'yes');
  assert.match((await run(act({ ...point, capture: 'stale' }, 'click'))).error, /expired/);
  console.log('Checked screenshot coordinates, drag, double-click, context menu and stale capture rejection.');
}
