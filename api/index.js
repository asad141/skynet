// Vercel serverless function: serves the whole Skynet API from one handler.
// Vercel (non-Next.js) does not route a bracketed catch-all like api/[...path].js
// to nested paths, so vercel.json rewrites every /api/* request here and passes
// the original path in the __path query parameter.
// - /api/auth/*  -> MetaMask sign-in, logout (auth-store)
// - everything else under /api/* -> the market-data worker (bootstrap/quotes/history)
// The static UI is served from public/ by Vercel's CDN, not here.
import worker from '../dist/server/index.js';
import {logout, resolveSession, walletChallenge, walletLogin} from '../scripts/auth-store.mjs';

const secure = process.env.VERCEL ? '; Secure' : '';
const sessionCookie = (token) => 'skynet_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000' + secure;
const clearedCookie = 'skynet_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secure;

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 10000) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function sendJson(res, status, data, cookie) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (cookie) res.setHeader('Set-Cookie', cookie);
  res.end(JSON.stringify(data));
}

export default async function handler(req, res) {
  const incoming = new URL(req.url || '/', 'http://localhost');
  // When routed via the /api/(.*) rewrite, the real API path is in __path.
  const routed = incoming.searchParams.get('__path');
  const pathname = routed ? '/api' + routed : incoming.pathname;
  // Rebuild the query string without our internal routing marker.
  const query = new URLSearchParams(incoming.search);
  query.delete('__path');
  const search = query.toString();
  const cookies = parseCookies(req.headers.cookie);

  if (pathname.startsWith('/api/auth/')) {
    if (req.method !== 'POST') return sendJson(res, 405, {error:'Method not allowed'});
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); }
    catch { return sendJson(res, 400, {error:'Invalid request body.'}); }
    try {
      if (pathname === '/api/auth/wallet-challenge') {
        const origin = new URL((req.headers['x-forwarded-proto'] || 'https') + '://' + req.headers.host);
        return sendJson(res, 200, await walletChallenge(body.address, body.chain, origin));
      }
      if (pathname === '/api/auth/wallet') {
        const {token, user} = await walletLogin(body.nonce, body.signature);
        return sendJson(res, 200, {name:user.name}, sessionCookie(token));
      }
      if (pathname === '/api/auth/logout') {
        await logout(cookies.skynet_session);
        return sendJson(res, 200, {ok:true}, clearedCookie);
      }
      return sendJson(res, 404, {error:'Unknown endpoint.'});
    } catch (error) {
      return sendJson(res, 400, {error:error.message});
    }
  }

  // Market-data routes run through the worker.
  const env = {
    ...process.env,
    resolveIdentity:async (request) => await resolveSession(parseCookies(request.headers.get('cookie')).skynet_session),
  };
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const workerUrl = proto + '://' + (req.headers.host || 'localhost') + pathname + (search ? '?' + search : '');
  const request = new Request(workerUrl, {method:req.method, headers});
  const response = await worker.fetch(request, env);
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}
