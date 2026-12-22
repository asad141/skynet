import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {loadEnvFile} from 'node:process';
import worker from '../dist/server/index.js';
import {logout, resolveSession, walletChallenge, walletLogin} from './auth-store.mjs';

const envPath = new URL('../.env', import.meta.url);
if (existsSync(envPath)) loadEnvFile(envPath);
const host = '127.0.0.1';
const port = Number(process.env.SKYNET_DEV_PORT || 4173);
const dataMode = process.env.SKYNET_DEV_DATA || 'market';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SKYNET_DEV_PORT must be between 1 and 65535.');
if (!['sample','market'].includes(dataMode)) throw new Error('SKYNET_DEV_DATA must be sample or market.');

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}
const sessionCookie = (token) => 'skynet_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000';
const clearedCookie = 'skynet_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

function readBody(incoming) {
  return new Promise((resolve, reject) => {
    let data = '';
    incoming.on('data', chunk => { data += chunk; if (data.length > 10000) incoming.destroy(); });
    incoming.on('end', () => resolve(data));
    incoming.on('error', reject);
  });
}

const env = {
  SKYNET_SAMPLE_ONLY:dataMode === 'sample' ? '1' : '0',
  SKYNET_MARKET_DATA_URL:process.env.SKYNET_MARKET_DATA_URL,
  SKYNET_MARKET_DATA_TOKEN:process.env.SKYNET_MARKET_DATA_TOKEN,
  SKYNET_MARKET_DATA_HISTORY:process.env.SKYNET_MARKET_DATA_HISTORY,
  resolveIdentity:async (request) => await resolveSession(parseCookies(request.headers.get('cookie')).skynet_session),
};

async function handleAuth(incoming, outgoing, pathname) {
  const json = (status, data, headers = {}) => {
    outgoing.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store', ...headers});
    outgoing.end(JSON.stringify(data));
  };
  if (incoming.method !== 'POST') return json(405, {error:'Method not allowed'});
  const cookies = parseCookies(incoming.headers.cookie);
  let body = {};
  try { body = JSON.parse(await readBody(incoming) || '{}'); }
  catch { return json(400, {error:'Invalid request body.'}); }
  const session = (user, token) => json(200, {name:user.name}, {'Set-Cookie':sessionCookie(token)});
  try {
    if (pathname === '/api/auth/wallet-challenge') {
      return json(200, await walletChallenge(body.address, body.chain, new URL('http://' + incoming.headers.host)));
    }
    if (pathname === '/api/auth/wallet') {
      const {token, user} = await walletLogin(body.nonce, body.signature);
      return session(user, token);
    }
    if (pathname === '/api/auth/logout') {
      await logout(cookies.skynet_session);
      return json(200, {ok:true}, {'Set-Cookie':clearedCookie});
    }
    return json(404, {error:'Unknown endpoint.'});
  } catch (error) {
    return json(400, {error:error.message});
  }
}

const origin = 'http://' + host + ':' + port;
const server = createServer(async (incoming, outgoing) => {
  const requestHost = incoming.headers.host;
  if (requestHost !== host + ':' + port && requestHost !== 'localhost:' + port) {
    outgoing.writeHead(400).end('Open the loopback URL printed in your terminal.');
    return;
  }

  try {
    const target = new URL(incoming.url, origin);
    if (target.origin !== origin) {
      outgoing.writeHead(400).end('Invalid request target.');
      return;
    }
    if (target.pathname.startsWith('/api/auth/')) {
      await handleAuth(incoming, outgoing, target.pathname);
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(key, value);
    const response = await worker.fetch(new Request(target, {method:incoming.method, headers}), env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error.message);
    outgoing.writeHead(500).end('Local preview encountered an error.');
  }
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'Preview port is in use. Set SKYNET_DEV_PORT in .env.' : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log('Skynet running at ' + origin + '/');
  console.log('Mode: ' + dataMode + ' data');
});
