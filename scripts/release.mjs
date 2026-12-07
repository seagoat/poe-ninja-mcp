#!/usr/bin/env node
// Build a self-contained release of the poe.ninja meta MCP.
//
//   node scripts/release.mjs
//
// Output (checked in): release/dist/index.mjs with the MCP SDK + zod inlined.
// Consumers install from a pinned git ref with no tsc or npm install.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'release');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'dist'), { recursive: true });

await build({
  entryPoints: [path.join(ROOT, 'src/index.ts')],
  outfile: path.join(OUT, 'dist/index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: [
      "import { createRequire as __releaseCreateRequire } from 'node:module';",
      'const require = __releaseCreateRequire(import.meta.url);'
    ].join('\n')
  }
});

const releasePkg = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  type: 'module',
  main: 'release/dist/index.mjs',
  bin: { [pkg.name]: 'release/dist/index.mjs' },
  files: ['release'],
  engines: { node: '>=22' },
  license: 'MIT'
};
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(releasePkg, null, 2) + '\n', 'utf8');

const kb = Math.round(fs.statSync(path.join(OUT, 'dist/index.mjs')).size / 1024);
console.log(`\nrelease ready: ${pkg.name}@${pkg.version} (${kb} KB)`);
console.log('next: git add release && commit && push');
