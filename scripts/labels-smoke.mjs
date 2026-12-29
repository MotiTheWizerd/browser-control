import assert from 'node:assert/strict';

export const labelsFixture = `<!doctype html>
<meta charset="utf-8"><title>Second tab</title>
<aside aria-label="Workspace">
  <header>
    <button aria-label="ChatGPT" title="Open ChatGPT">
      <svg aria-hidden="true" width="10" height="10"><circle r="3"/></svg>
      <span class="name"> ChatGPT </span><kbd>⌘K</kbd>
    </button>
  </header>
  <p>ChatGPT</p>
</aside>
<main><button>ChatGPT</button><p>Unrelated page text</p></main>
<section><button><span>ChatGPT</span><span>ChatGPT</span></button></section>
`;

// Feed the same tool requests a provider would issue through the panel.
export async function testLabels({ calls, tab, send, done, until, evaluate }) {
  const inspect = () => ['inspect_page', { query: 'ChatGPT', role: 'button', context: '', offset: 0 }];
  const sidebar = page => page.controls.find(c => c.context.includes('Workspace')).id;
  const replace = id => ['replace_text', { id, from: 'ChatGPT', to: 'GeePee' }];
  const assertLabel = async (value) => {
    await until(() => tab.evaluate(`document.querySelector('header button .name')?.textContent.trim() === ${JSON.stringify(value)}
      && document.querySelector('header button:last-child').getAttribute('aria-label') === ${JSON.stringify(value)}
      && document.querySelector('header button:last-child').title === 'Open ' + ${JSON.stringify(value)}`).catch(() => false), 'sidebar ' + value);
    assert.equal(await tab.evaluate("document.querySelector('main button').textContent"), 'ChatGPT');
    assert.equal(await tab.evaluate("document.querySelector('aside p').textContent"), 'ChatGPT');
    assert.equal(await tab.evaluate("document.querySelector('header kbd').textContent"), '⌘K');
  };
  await tab.evaluate(`window.originalIcon = document.querySelector('header svg');
    document.querySelector('header button').addEventListener('click', () => window.clicked = true); true`);
  calls.push(inspect, page => replace(page.controls.find(c => c.text === 'ChatGPT ChatGPT').id),
    result => {
      assert.match(result.error, /one exact visible text/);
      return inspect();
    }, page => replace(sidebar(page)), result => {
      assert.equal(result.applied, true, JSON.stringify(result));
      assert.equal(result.observed.name, 'GeePee');
    });
  await send('Rename only the sidebar button.');
  await done();
  await assertLabel('GeePee');
  assert.equal(await tab.evaluate("document.querySelector('header button').click(); window.clicked && window.originalIcon === document.querySelector('header svg')"), true);
  await tab.evaluate(`document.querySelector('.name').firstChild.data = ' ChatGPT ';
    document.querySelector('header button').setAttribute('aria-label','ChatGPT')`);
  await assertLabel('GeePee');
  calls.push(() => ['site_edits', { action: 'undo' }], result => assert.equal(result.completed, true));
  await send('Undo the preview.');
  await done();
  await assertLabel('ChatGPT');

  calls.push(inspect, page => replace(sidebar(page)), result => {
    assert.equal(result.applied, true);
    return ['site_edits', { action: 'save' }];
  }, result => {
    assert.equal(result.completed, true);
    return ['verify', { target: { role: 'button', name: 'GeePee', context: 'Workspace', selector: '' },
      condition: 'visible', expected: '' }];
  }, result => {
    assert.equal(result.verified, true, 'saved label is present immediately after saving');
    return ['tab_action', { action: 'reload' }];
  }, () => ['wait_for', { target: { role: 'button', name: 'GeePee', context: 'Workspace', selector: '' },
    condition: 'visible', expected: '', timeout_ms: 3000 }], result => {
    assert.equal(result.verified, true, JSON.stringify(result));
    assert.equal(result.observed.name, 'GeePee');
    assert.match(result.observed.text, /GeePee/);
  });
  await send('Rename it again, save it, reload and verify.');
  await done();
  assert.equal(await tab.evaluate("window.originalIcon === undefined"), true);
  await assertLabel('GeePee');
  await tab.evaluate(`document.querySelector('header').innerHTML =
    '<button>Other</button><button title="Open ChatGPT" aria-label="ChatGPT"><span><strong class="name">ChatGPT</strong></span><kbd>⌘K</kbd></button>'`);
  assert.equal(await tab.evaluate("document.querySelector('header button').textContent"), "Other");;
  await assertLabel('GeePee');
  await tab.evaluate("document.querySelector('.name').textContent = 'ChatGPT'");
  await assertLabel('GeePee');
  calls.push(() => ['site_edits', { action: 'reset' }], result => assert.equal(result.completed, true));
  await send('Remove the saved changes on this site.');
  await until(() => evaluate('!document.querySelector("#approval").hidden'), 'reset approval');
  await send('approve');
  await done();
  await assertLabel('ChatGPT');
  console.log('Renamed a nested sidebar label and verified accessibility, scope, redraws, reload, undo and reset.');
}
