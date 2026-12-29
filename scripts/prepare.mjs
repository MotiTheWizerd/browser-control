import { cpSync, rmSync } from 'node:fs';

const output = new URL('../dist/', import.meta.url);
rmSync(output, { recursive: true, force: true });
cpSync(new URL('../public/', import.meta.url), output, { recursive: true });

// Bundle the standalone browser module locally for the extension's CSP.
cpSync(new URL(import.meta.resolve('markdown-it/browser')), new URL('vendor/markdown-it.mjs', output));
cpSync(new URL('../node_modules/markdown-it/LICENSE', import.meta.url), new URL('vendor/markdown-it.LICENSE', output));
cpSync(new URL(import.meta.resolve('idb')), new URL('vendor/idb.mjs', output));
cpSync(new URL('../node_modules/idb/LICENSE', import.meta.url), new URL('vendor/idb.LICENSE', output));
