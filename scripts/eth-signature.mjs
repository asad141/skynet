// Ethereum message signatures, just enough to check a wallet sign-in:
// Keccak-256, EIP-55 addresses and secp256k1 public key recovery (EIP-191).
// It only handles public values; there are no private keys here.
const MASK = (1n << 64n) - 1n;
const ROUND = ['1','8082','800000000000808a','8000000080008000','808b','80000001','8000000080008081','8000000000008009','8a','88','80008009','8000000a','8000808b','800000000000008b','8000000000008089','8000000000008003','8000000000008002','8000000000000080','800a','800000008000000a','8000000080008081','8000000000008080','80000001','8000000080008008'].map(value => BigInt('0x' + value));
const ROTATE = [1,3,6,10,15,21,28,36,45,55,2,14,27,41,56,8,25,43,62,18,39,61,20,44].map(BigInt);
const LANE = [10,7,11,17,18,3,5,16,8,21,24,4,15,23,19,13,12,2,20,14,22,9,6,1];
const rotate = (value, by) => ((value << by) | (value >> (64n - by))) & MASK;

export function keccak256(input) {
  const rate = 136;
  const padded = Buffer.alloc((Math.floor(input.length / rate) + 1) * rate);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const state = Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) state[i] ^= padded.readBigUInt64LE(offset + i * 8);
    for (const constant of ROUND) {
      const column = [0,1,2,3,4].map(x => state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20]);
      for (let i = 0; i < 25; i++) state[i] ^= column[(i + 4) % 5] ^ rotate(column[(i + 1) % 5], 1n);
      let carried = state[1];
      for (let i = 0; i < 24; i++) [carried, state[LANE[i]]] = [state[LANE[i]], rotate(carried, ROTATE[i])];
      for (let y = 0; y < 25; y += 5) {
        const row = state.slice(y, y + 5);
        for (let x = 0; x < 5; x++) state[y + x] = row[x] ^ (~row[(x + 1) % 5] & MASK & row[(x + 2) % 5]);
      }
      state[0] ^= constant;
    }
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(state[i], i * 8);
  return out;
}

export function checksumAddress(address) {
  const lower = address.slice(2).toLowerCase();
  const hash = keccak256(Buffer.from(lower)).toString('hex');
  return '0x' + [...lower].map((char, i) => parseInt(hash[i], 16) >= 8 ? char.toUpperCase() : char).join('');
}

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n, 1n];
const mod = (value, by = P) => { const rest = value % by; return rest < 0n ? rest + by : rest; };
function power(base, exponent, by) {
  let result = 1n;
  for (base = mod(base, by); exponent; exponent >>= 1n) {
    if (exponent & 1n) result = result * base % by;
    base = base * base % by;
  }
  return result;
}
const invert = (value, by) => power(value, by - 2n, by);
// Points are [X, Y, Z] in Jacobian form; Z = 0 is the point at infinity.
const INFINITY = [0n, 1n, 0n];
function double([x, y, z]) {
  if (!z || !y) return INFINITY;
  const yy = mod(y * y);
  const s = mod(4n * x * yy);
  const m = mod(3n * x * x);
  const nx = mod(m * m - 2n * s);
  return [nx, mod(m * (s - nx) - 8n * yy * yy), mod(2n * y * z)];
}
function add(a, b) {
  if (!a[2]) return b;
  if (!b[2]) return a;
  const az = mod(a[2] * a[2]);
  const bz = mod(b[2] * b[2]);
  const u = mod(a[0] * bz);
  const s = mod(a[1] * bz * b[2]);
  const h = mod(b[0] * az - u);
  const r = mod(b[1] * az * a[2] - s);
  if (!h) return r ? INFINITY : double(a);
  const hh = mod(h * h);
  const hhh = mod(h * hh);
  const x = mod(r * r - hhh - 2n * u * hh);
  return [x, mod(r * (u * hh - x) - s * hhh), mod(h * a[2] * b[2])];
}
function multiply(point, scalar) {
  let result = INFINITY;
  for (; scalar; scalar >>= 1n) {
    if (scalar & 1n) result = add(result, point);
    point = double(point);
  }
  return result;
}

// The checksummed address that signed `message` with personal_sign, or null.
export function recoverSigner(message, signature) {
  if (!/^0x[0-9a-f]{130}$/i.test(signature)) return null;
  const r = BigInt(signature.slice(0, 66));
  const s = BigInt('0x' + signature.slice(66, 130));
  let parity = parseInt(signature.slice(130), 16);
  if (parity >= 27) parity -= 27;
  if (parity > 1 || !r || !s || r >= N || s >= N) return null;
  const square = mod(r * r * r + 7n);
  let y = power(square, (P + 1n) / 4n, P);
  if (mod(y * y) !== square) return null;
  if (Number(y & 1n) !== parity) y = P - y;
  const body = Buffer.from(message, 'utf8');
  const hash = BigInt('0x' + keccak256(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n' + body.length), body])).toString('hex'));
  const inverse = invert(r, N);
  const key = add(multiply(G, mod(-hash * inverse, N)), multiply([r, y, 1n], mod(s * inverse, N)));
  if (!key[2]) return null;
  const z = invert(key[2], P);
  const point = [mod(key[0] * z * z), mod(key[1] * z * z * z)].map(value => value.toString(16).padStart(64, '0')).join('');
  return checksumAddress('0x' + keccak256(Buffer.from(point, 'hex')).subarray(12).toString('hex'));
}
