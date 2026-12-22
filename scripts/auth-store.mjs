// Account store: MetaMask is the only way to sign in.
//
// Backend selection is automatic:
//   • If Upstash Redis REST credentials are present in the environment
//     (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, or Vercel KV's
//     KV_REST_API_URL + KV_REST_API_TOKEN), accounts and sessions persist to
//     Upstash Redis over its HTTP REST API — no driver, just fetch. This is what
//     runs on Vercel and gives durable, shared-across-instances accounts.
//   • Otherwise it falls back to a local .data/users.json file so `npm run dev`
//     keeps working offline with no setup.
//
// Accounts from the earlier email login stay stored but cannot be used.
// This is a paper-trading demo convenience, not a hardened auth service.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {checksumAddress, recoverSigner} from './eth-signature.mjs';

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // sessions live for 30 days
const CHALLENGE_TTL_SECONDS = 60 * 5;

// ---- Upstash Redis REST backend -------------------------------------------
const REST_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const useRedis = Boolean(REST_URL && REST_TOKEN);

const userKey = (email) => 'skynet:user:' + email;
const challengeKey = (nonce) => 'skynet:challenge:' + nonce;
const sessionKey = (token) => 'skynet:session:' + token;

// Run a single Redis command, e.g. ['SET', key, value, 'EX', '3600'].
async function redis(command) {
  let response;
  try {
    response = await fetch(REST_URL, {
      method:'POST',
      headers:{Authorization:'Bearer ' + REST_TOKEN, 'Content-Type':'application/json'},
      body:JSON.stringify(command),
    });
  } catch {
    throw new Error('The account service is unavailable right now. Please try again.');
  }
  if (!response.ok) throw new Error('The account service is unavailable right now. Please try again.');
  const payload = await response.json().catch(() => ({}));
  if (payload && payload.error) throw new Error('The account service rejected the request.');
  return payload ? payload.result : null;
}

// ---- Local file backend (dev fallback) ------------------------------------
const dir = process.env.VERCEL ? '/tmp/skynet-data' : fileURLToPath(new URL('../.data', import.meta.url));
const file = join(dir, 'users.json');
let fileDb = null;
function fileState() {
  if (!fileDb) {
    try { fileDb = JSON.parse(readFileSync(file, 'utf8')); }
    catch { fileDb = {}; }
    fileDb.users ??= {};
    fileDb.sessions ??= {};
  }
  return fileDb;
}
function persistFile() {
  if (!existsSync(dir)) mkdirSync(dir, {recursive:true});
  writeFileSync(file, JSON.stringify(fileState(), null, 2));
}

// ---- Storage abstraction ---------------------------------------------------
// User record: {created}. Keys and session values are wallet:0x… (the helpers
// below still say email, the name used in stored sessions).
async function getUser(email) {
  if (useRedis) {
    const raw = await redis(['GET', userKey(email)]);
    return raw ? JSON.parse(raw) : null;
  }
  return fileState().users[email] ?? null;
}
// Create a user only if the email is free. Returns true when created.
async function createUser(email, record) {
  if (useRedis) {
    // SET ... NX is atomic: it writes only if the key does not already exist.
    const result = await redis(['SET', userKey(email), JSON.stringify(record), 'NX']);
    return result !== null;
  }
  const db = fileState();
  if (db.users[email]) return false;
  db.users[email] = record;
  persistFile();
  return true;
}
async function getSessionEmail(token) {
  if (useRedis) return await redis(['GET', sessionKey(token)]);
  return fileState().sessions[token]?.email ?? null;
}
async function putSession(token, email) {
  if (useRedis) { await redis(['SET', sessionKey(token), email, 'EX', String(SESSION_TTL_SECONDS)]); return; }
  fileState().sessions[token] = {email, created:Date.now()};
  persistFile();
}
async function dropSession(token) {
  if (useRedis) { await redis(['DEL', sessionKey(token)]); return; }
  const db = fileState();
  if (db.sessions[token]) { delete db.sessions[token]; persistFile(); }
}

// Sign-in messages waiting for a signature. Taking one also removes it.
const challenges = new Map();
async function putChallenge(nonce, value) {
  if (useRedis) { await redis(['SET', challengeKey(nonce), JSON.stringify(value), 'EX', String(CHALLENGE_TTL_SECONDS)]); return; }
  if (challenges.size >= 1000) challenges.delete(challenges.keys().next().value);
  challenges.set(nonce, {...value, expires:Date.now() + CHALLENGE_TTL_SECONDS * 1000});
}
async function takeChallenge(nonce) {
  if (useRedis) {
    const raw = await redis(['GETDEL', challengeKey(nonce)]);
    return raw ? JSON.parse(raw) : null;
  }
  const value = challenges.get(nonce);
  challenges.delete(nonce);
  return value && value.expires > Date.now() ? value : null;
}

// ---- Users + sessions ------------------------------------------------------
const isWallet = (id) => /^wallet:0x[0-9a-f]{40}$/.test(id);
function toUser(id) {
  const address = checksumAddress(id.slice(7));
  return {id, name:address.slice(0, 6) + '…' + address.slice(-4)};
}
async function startSession(id) {
  const token = randomBytes(24).toString('hex');
  await putSession(token, id);
  return token;
}

// ---- Public API ------------------------------------------------------------
// Wallet sign-in (Sign-In with Ethereum, EIP-4361). The server writes the
// message, the wallet signs it, and each message works once for five minutes.
export async function walletChallenge(address, chain, origin) {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error('MetaMask did not share a valid address.');
  const nonce = randomBytes(16).toString('hex');
  const now = Date.now();
  const message = [
    origin.host + ' wants you to sign in with your Ethereum account:',
    checksumAddress(address),
    '',
    'Sign in to Skynet. This does not send a transaction or cost any gas.',
    '',
    'URI: ' + origin.origin,
    'Version: 1',
    'Chain ID: ' + (Number.isSafeInteger(chain) && chain > 0 ? chain : 1),
    'Nonce: ' + nonce,
    'Issued At: ' + new Date(now).toISOString(),
    'Expiration Time: ' + new Date(now + CHALLENGE_TTL_SECONDS * 1000).toISOString(),
  ].join('\n');
  await putChallenge(nonce, {address:address.toLowerCase(), message});
  return {nonce, message};
}

export async function walletLogin(nonce, signature) {
  const challenge = /^[0-9a-f]{32}$/.test(nonce) ? await takeChallenge(nonce) : null;
  if (!challenge) throw new Error('This sign-in request has expired. Please try again.');
  const signer = recoverSigner(challenge.message, String(signature));
  if (signer?.toLowerCase() !== challenge.address) throw new Error('The signature does not match this wallet.');
  const id = 'wallet:' + challenge.address;
  await createUser(id, {created:Date.now()}); // The first sign-in opens the account.
  return {token:await startSession(id), user:toUser(id)};
}

export async function resolveSession(token) {
  if (!token) return null;
  const id = await getSessionEmail(token);
  // Sessions from the earlier email login are no longer accepted.
  if (!isWallet(id) || !(await getUser(id))) return null;
  return toUser(id);
}

export async function logout(token) {
  if (token) await dropSession(token);
}

// Exposed for diagnostics/tests: which backend is active.
export const backend = useRedis ? 'upstash-redis' : 'file';
