import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';

const root = new URL('../', import.meta.url);
const resolve = (path) => new URL(path, root);
const read = (path) => readFileSync(resolve(path), 'utf8');
const files = {
  '/': ['text/html; charset=utf-8', read('web/index.html')],
  '/styles.css': ['text/css; charset=utf-8', read('web/styles.css')],
  '/ledger.js': ['text/javascript; charset=utf-8', read('web/ledger.js')],
  '/app.js': ['text/javascript; charset=utf-8', read('web/app.js')],
  '/favicon.svg': ['image/svg+xml', read('web/favicon.svg')],
};
const workerModules = [
  'worker/instruments.js',
  'worker/providers/public-data.js',
  'worker/providers/custom-data.js',
  'worker/providers/yahoo-data.js',
  'worker/identity.js',
  'worker/index.js',
];
const source = ['const ASSETS = ' + JSON.stringify(files) + ';', ...workerModules.map(read)].join('\n');
mkdirSync(resolve('dist/server/'), {recursive:true});
writeFileSync(resolve('dist/server/index.js'), source);
// Emit the static UI into public/ for Vercel (and any static host) to serve directly.
const publicDir = resolve('public/');
mkdirSync(publicDir, {recursive:true});
for (const [route, [, body]] of Object.entries(files)) {
  writeFileSync(new URL(route === '/' ? 'index.html' : route.slice(1), publicDir), body);
}
const manifest = resolve('.openai/hosting.json');
const builtManifest = resolve('dist/.openai/hosting.json');
if (existsSync(manifest)) {
  mkdirSync(resolve('dist/.openai/'), {recursive:true});
  copyFileSync(manifest, builtManifest);
} else {
  rmSync(builtManifest, {force:true});
}
console.log('Built dist/server/index.js');
