// Marks dist/cjs as CommonJS, so Node loads the require() build correctly inside a "type": "module" package.
import { mkdirSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const dir = new URL('../dist/cjs/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('package.json', dir), `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`);
