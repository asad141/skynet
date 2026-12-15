import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
assert.equal(typeof worker?.fetch,'function');
const call = (path,env,headers) => worker.fetch(new Request('https://skynet.example' + path,{headers}),env);
assert.equal((await call('/health')).status,200);
// Market data is public; identity is optional and only scopes a saved portfolio.
const anon = await (await call('/api/bootstrap')).json();
assert.equal(anon.authenticated,false);
assert.equal(anon.scope,null);
// A spoofed gateway header is ignored unless the trust flag is set.
const spoof = await (await call('/api/bootstrap',{}, {'oai-authenticated-user-id':'caller-supplied'})).json();
assert.equal(spoof.authenticated,false);
// The trusted gateway header authenticates and yields a stable scope.
const trusted = await (await call('/api/bootstrap',{SKYNET_TRUST_SITES_IDENTITY:'1'}, {'oai-authenticated-user-id':'trusted'})).json();
assert.equal(trusted.authenticated,true);
assert.ok(trusted.scope);
const dev = {SKYNET_SAMPLE_ONLY:'1',resolveIdentity:async () => ({id:'dev-user',name:'Local demo'})};
const bootstrap = await (await call('/api/bootstrap',dev)).json();
assert.equal(bootstrap.authenticated,true);
assert.equal(bootstrap.instruments.length,64);
assert.equal(bootstrap.defaultMode,'sample');
assert.deepEqual(await (await call('/api/quotes',dev)).json(),{});
assert.match(await (await call('/')).text(),/<title>Skynet<\/title>/);
console.log('Validated the Worker, all 64 instruments, public-market + optional-identity boundary, and offline sample configuration.');
