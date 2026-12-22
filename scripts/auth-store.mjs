// Email + password account store.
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
// Passwords are hashed with scrypt + a per-user salt (no plaintext is stored).
// This is a paper-trading demo convenience, not a hardened auth service.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // sessions live for 30 days

// ---- Upstash Redis REST backend -------------------------------------------
const REST_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const useRedis = Boolean(REST_URL && REST_TOKEN);

const userKey = (email) => 'skynet:user:' + email;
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
// User record: {salt, hash, created}. Session value: the account email.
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

// ---- Hashing + validation --------------------------------------------------
const normalizeEmail = (value) => String(value ?? '').trim().toLowerCase();
const emailLooksValid = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return {salt, hash: scryptSync(password, salt, 64).toString('hex')};
}
function samePassword(record, password) {
  const attempt = hashPassword(password, record.salt);
  return record.hash.length === attempt.hash.length &&
    timingSafeEqual(Buffer.from(record.hash, 'hex'), Buffer.from(attempt.hash, 'hex'));
}
function requirePassword(password, confirm) {
  if (typeof password !== 'string' || password.length < 6) throw new Error('Password must be at least 6 characters.');
  if (confirm !== undefined && password !== confirm) throw new Error('Passwords do not match.');
}
function toUser(email) {
  return {id:'email:' + email, name:email.split('@')[0], email};
}
async function startSession(email) {
  const token = randomBytes(24).toString('hex');
  await putSession(token, email);
  return token;
}

// ---- Public API ------------------------------------------------------------
export async function signup(email, password, confirm) {
  email = normalizeEmail(email);
  if (!emailLooksValid(email)) throw new Error('Enter a valid email address.');
  requirePassword(password, confirm);
  const created = await createUser(email, {...hashPassword(password), created:Date.now()});
  if (!created) throw new Error('An account with this email already exists.');
  return {token:await startSession(email), user:toUser(email)};
}

export async function login(email, password) {
  email = normalizeEmail(email);
  if (typeof password !== 'string' || !password) throw new Error('Enter your password.');
  const record = await getUser(email);
  if (record?.hash && samePassword(record, password)) return {token:await startSession(email), user:toUser(email)};
  throw new Error('Incorrect email or password.');
}

export async function resolveSession(token) {
  if (!token) return null;
  const email = await getSessionEmail(token);
  if (!email) return null;
  if (!(await getUser(email))?.hash) return null; // only email accounts have one
  return toUser(email);
}

export async function logout(token) {
  if (token) await dropSession(token);
}

// Exposed for diagnostics/tests: which backend is active.
export const backend = useRedis ? 'upstash-redis' : 'file';
