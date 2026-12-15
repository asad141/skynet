// Local email + password account store for the dev runner.
// Accounts and sessions persist to .data/users.json next to the project.
// Passwords are hashed with scrypt + a per-user salt (no plaintext, no dependencies).
// This is a local convenience, not a hardened auth service.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

// Locally we persist to .data/; on a serverless host (Vercel) only /tmp is writable,
// and it is ephemeral — accounts there may reset on cold starts. Wire a real
// database (e.g. Vercel KV/Postgres) for durable accounts in production.
const dir = process.env.VERCEL ? '/tmp/skynet-data' : fileURLToPath(new URL('../.data', import.meta.url));
const file = join(dir, 'users.json');
function load() {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return {}; }
}
function persist() {
  if (!existsSync(dir)) mkdirSync(dir, {recursive:true});
  writeFileSync(file, JSON.stringify(db, null, 2));
}
const db = load();
db.users ??= {};
db.sessions ??= {};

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
function startSession(email) {
  const token = randomBytes(24).toString('hex');
  db.sessions[token] = {email, created:Date.now()};
  persist();
  return token;
}

export function signup(email, password, confirm) {
  email = normalizeEmail(email);
  if (!emailLooksValid(email)) throw new Error('Enter a valid email address.');
  requirePassword(password, confirm);
  if (db.users[email]) throw new Error('An account with this email already exists.');
  db.users[email] = {...hashPassword(password), created:Date.now()};
  return {token:startSession(email), user:toUser(email)};
}

export function login(email, password) {
  email = normalizeEmail(email);
  const record = db.users[email];
  if (typeof password !== 'string' || !password) throw new Error('Enter your password.');
  if (record && samePassword(record, password)) return {token:startSession(email), user:toUser(email)};
  throw new Error('Incorrect email or password.');
}

export function resolveSession(token) {
  const session = token && db.sessions[token];
  if (!session || !db.users[session.email]) return null;
  return toUser(session.email);
}

export function logout(token) {
  if (token && db.sessions[token]) { delete db.sessions[token]; persist(); }
}
