import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { cpSync, rmSync } from 'node:fs';

const output = new URL('../dist/', import.meta.url);
rmSync(output, { recursive: true, force: true });
cpSync(new URL('../public/', import.meta.url), output, { recursive: true });

// Bundle the standalone browser module locally for the extension's CSP.
cpSync(new URL(import.meta.resolve('markdown-it/browser')), new URL('vendor/markdown-it.mjs', output));
cpSync(new URL('../node_modules/markdown-it/LICENSE', import.meta.url), new URL('vendor/markdown-it.LICENSE', output));
cpSync(new URL(import.meta.resolve('idb')), new URL('vendor/idb.mjs', output));
cpSync(new URL('../node_modules/idb/LICENSE', import.meta.url), new URL('vendor/idb.LICENSE', output));

// Bundle the control resolver for Chromium's isolated content-script world.
await build({
  entryPoints: [fileURLToPath(new URL('../src/content/dom.js', import.meta.url))],
  outfile: fileURLToPath(new URL('dom.js', output)),
  platform: 'browser', target: 'chrome116', format: 'iife', bundle: true,
});
cpSync(new URL('../node_modules/dom-accessibility-api/LICENSE.md', import.meta.url),
  new URL('vendor/dom-accessibility-api.LICENSE', output));
