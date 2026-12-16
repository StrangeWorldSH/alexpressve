const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomBytesCompat(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(out);
    return out;
  }
  let seed = Date.now() ^ (typeof performance !== 'undefined' ? Math.floor(performance.now() * 1000) : 0);
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    out[i] = (seed >>> 16) ^ Math.floor(Math.random() * 256);
  }
  return out;
}

export function safeRandomUuid(): string {
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    try {
      return gCrypto.randomUUID();
    } catch {
      // Fallback below
    }
  }
  const b = randomBytesCompat(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Pure-JS RFC 6234 SHA-256 fallback when window.crypto.subtle is unavailable (e.g. file:// / content:// WebViews)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Sync(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = ((input.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(input);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function hmacSha256Sync(keyBytes: Uint8Array, msg: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = keyBytes.length > blockSize ? sha256Sync(keyBytes) : keyBytes;
  const oPad = new Uint8Array(blockSize);
  const iPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    const kb = i < k.length ? k[i] : 0;
    oPad[i] = kb ^ 0x5c;
    iPad[i] = kb ^ 0x36;
  }
  const inner = new Uint8Array(blockSize + msg.length);
  inner.set(iPad, 0);
  inner.set(msg, blockSize);
  const innerHash = sha256Sync(inner);

  const outer = new Uint8Array(blockSize + innerHash.length);
  outer.set(oPad, 0);
  outer.set(innerHash, blockSize);
  return sha256Sync(outer);
}

function pbkdf2Sha256Sync(passwordBytes: Uint8Array, salt: Uint8Array, iterations: number, dkLen = 64): Uint8Array {
  const out = new Uint8Array(dkLen);
  const blocks = Math.ceil(dkLen / 32);
  let pos = 0;

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
    const u0Input = new Uint8Array(salt.length + 4);
    u0Input.set(salt, 0);
    const dv = new DataView(u0Input.buffer);
    dv.setUint32(salt.length, blockIdx, false);

    let u = hmacSha256Sync(passwordBytes, u0Input);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter++) {
      u = hmacSha256Sync(passwordBytes, u);
      for (let j = 0; j < 32; j++) {
        t[j] ^= u[j];
      }
    }
    const copyLen = Math.min(32, dkLen - pos);
    out.set(t.subarray(0, copyLen), pos);
    pos += copyLen;
  }

  return out;
}

export async function sha256HexCompat(text: string): Promise<string> {
  const bytes = encoder.encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      const digest = await subtle.digest('SHA-256', bytes);
      return bytesToHex(digest);
    } catch {
      // Fallback to pure-JS SHA-256
    }
  }
  return bytesToHex(sha256Sync(bytes));
}

function xorCipherKeystream(keyEnc: Uint8Array, iv: Uint8Array, len: number): Uint8Array {
  const out = new Uint8Array(len);
  let offset = 0;
  let counter = 0;
  while (offset < len) {
    const counterInput = new Uint8Array(iv.length + 4);
    counterInput.set(iv, 0);
    new DataView(counterInput.buffer).setUint32(iv.length, counter++, false);
    const block = hmacSha256Sync(keyEnc, counterInput);
    const take = Math.min(32, len - offset);
    out.set(block.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

async function deriveAesGcmKeyWebCrypto(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = globalThis.crypto!.subtle;
  const keyMaterial = await subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: 210000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface EncryptedSecretRecord {
  secret_key_ciphertext: string;
  secret_key_salt: string;
  secret_key_iv: string;
  secret_key_version: number;
}

export async function encryptSecretWithCompat(
  password: string,
  plainSecret: string
): Promise<EncryptedSecretRecord> {
  const salt = randomBytesCompat(16);
  const iv = randomBytesCompat(12);
  const plainBytes = encoder.encode(plainSecret);
  const subtle = globalThis.crypto?.subtle;

  if (subtle) {
    try {
      const key = await deriveAesGcmKeyWebCrypto(password, salt);
      const cipher = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plainBytes);
      return {
        secret_key_ciphertext: bytesToBase64(cipher),
        secret_key_salt: bytesToBase64(salt),
        secret_key_iv: bytesToBase64(iv),
        secret_key_version: 1,
      };
    } catch {
      // Fallback below if WebCrypto fails inside restricted WebView
    }
  }

  // v2 authenticated PBKDF2-HMAC-SHA256 + XOR-HMAC stream for non-HTTPS/WebView contexts without crypto.subtle
  const derived = pbkdf2Sha256Sync(encoder.encode(password), salt, 4096, 64);
  const keyEnc = derived.subarray(0, 32);
  const keyMac = derived.subarray(32, 64);
  const stream = xorCipherKeystream(keyEnc, iv, plainBytes.length);
  const ciphertext = new Uint8Array(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    ciphertext[i] = plainBytes[i] ^ stream[i];
  }
  const macInput = new Uint8Array(iv.length + ciphertext.length);
  macInput.set(iv, 0);
  macInput.set(ciphertext, iv.length);
  const tag = hmacSha256Sync(keyMac, macInput);

  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext, 0);
  combined.set(tag, ciphertext.length);

  return {
    secret_key_ciphertext: bytesToBase64(combined),
    secret_key_salt: bytesToBase64(salt),
    secret_key_iv: bytesToBase64(iv),
    secret_key_version: 2,
  };
}

export async function decryptSecretWithCompat(
  data: Record<string, unknown>,
  password: string
): Promise<string | null> {
  const ct = data.secret_key_ciphertext;
  const saltB64 = data.secret_key_salt;
  const ivB64 = data.secret_key_iv;
  if (typeof ct !== 'string' || typeof saltB64 !== 'string' || typeof ivB64 !== 'string') return null;

  const version = Number(data.secret_key_version || 1);
  const salt = base64ToBytes(saltB64);
  const iv = base64ToBytes(ivB64);
  const rawCipher = base64ToBytes(ct);

  if (version === 2) {
    if (rawCipher.length <= 32) return null;
    const ciphertext = rawCipher.subarray(0, rawCipher.length - 32);
    const providedTag = rawCipher.subarray(rawCipher.length - 32);
    const derived = pbkdf2Sha256Sync(encoder.encode(password), salt, 4096, 64);
    const keyEnc = derived.subarray(0, 32);
    const keyMac = derived.subarray(32, 64);
    const macInput = new Uint8Array(iv.length + ciphertext.length);
    macInput.set(iv, 0);
    macInput.set(ciphertext, iv.length);
    const expectedTag = hmacSha256Sync(keyMac, macInput);
    let diff = 0;
    for (let i = 0; i < 32; i++) {
      diff |= providedTag[i] ^ expectedTag[i];
    }
    if (diff !== 0) return null;

    const stream = xorCipherKeystream(keyEnc, iv, ciphertext.length);
    const plain = new Uint8Array(ciphertext.length);
    for (let i = 0; i < ciphertext.length; i++) {
      plain[i] = ciphertext[i] ^ stream[i];
    }
    return decoder.decode(plain);
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const key = await deriveAesGcmKeyWebCrypto(password, salt);
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    rawCipher as BufferSource
  );
  return decoder.decode(plain);
}

const SIX_DIGIT_PIN_RE = /^\d{6}$/;
const PIN_SALT_HEX_RE = /^[0-9a-f]{32}$/;
const PIN_HASH_HEX_RE = /^[0-9a-f]{64}$/;
const PIN_PBKDF2_ITERATIONS = 5000;

export function isValidSixDigitPin(pin: string): boolean {
  return typeof pin === 'string' && SIX_DIGIT_PIN_RE.test(pin);
}

export function generatePinSaltHex(): string {
  return bytesToHex(randomBytesCompat(16)).toLowerCase();
}

export function hashUserPinCompat(pin: string, saltHex: string, uid: string): string {
  if (!isValidSixDigitPin(pin)) {
    throw new Error('El PIN debe tener exactamente 6 dígitos numéricos.');
  }
  const cleanSalt = (saltHex || '').trim().toLowerCase();
  if (!PIN_SALT_HEX_RE.test(cleanSalt)) {
    throw new Error('Salt criptográfico inválido para el PIN.');
  }
  const cleanUid = (uid || '').trim();
  if (!cleanUid) {
    throw new Error('UID de usuario inválido para derivar el PIN.');
  }
  const derived = pbkdf2Sha256Sync(
    encoder.encode(`alexpressve-pin-v1:${cleanUid}:${pin}`),
    encoder.encode(cleanSalt),
    PIN_PBKDF2_ITERATIONS,
    32
  );
  return bytesToHex(derived).toLowerCase();
}

export function verifyUserPinCompat(
  pin: string,
  saltHex: string,
  uid: string,
  expectedHashHex: string
): boolean {
  const cleanExpected = (expectedHashHex || '').trim().toLowerCase();
  const cleanSalt = (saltHex || '').trim().toLowerCase();
  if (!isValidSixDigitPin(pin) || !PIN_SALT_HEX_RE.test(cleanSalt) || !PIN_HASH_HEX_RE.test(cleanExpected)) {
    return false;
  }
  try {
    const candidate = hashUserPinCompat(pin, cleanSalt, uid);
    if (candidate.length !== cleanExpected.length) return false;
    let diff = 0;
    for (let i = 0; i < candidate.length; i++) {
      diff |= candidate.charCodeAt(i) ^ cleanExpected.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

const FOUR_DIGIT_CODE_RE = /^\d{4}$/;

export function isValidFourDigitCode(code: string): boolean {
  return typeof code === 'string' && FOUR_DIGIT_CODE_RE.test(code);
}

export function hashPinRecoveryCodeCompat(
  code: string,
  saltHex: string,
  requestId: string,
  kind: 'numero' | 'correo'
): string {
  if (!isValidFourDigitCode(code)) {
    throw new Error('Cada código de recuperación debe tener exactamente 4 dígitos numéricos.');
  }
  const cleanSalt = (saltHex || '').trim().toLowerCase();
  if (!PIN_SALT_HEX_RE.test(cleanSalt)) {
    throw new Error('Salt criptográfico inválido para código de recuperación.');
  }
  const cleanReqId = (requestId || '').trim();
  if (!cleanReqId) {
    throw new Error('Identificador de solicitud PIN inválido.');
  }
  const derived = pbkdf2Sha256Sync(
    encoder.encode(`alexpressve-pin-recovery-v1:${cleanReqId}:${kind}:${code}`),
    encoder.encode(cleanSalt),
    PIN_PBKDF2_ITERATIONS,
    32
  );
  return bytesToHex(derived).toLowerCase();
}

export function verifyPinRecoveryCodeCompat(
  code: string,
  saltHex: string,
  requestId: string,
  kind: 'numero' | 'correo',
  expectedHashHex: string
): boolean {
  const cleanExpected = (expectedHashHex || '').trim().toLowerCase();
  const cleanSalt = (saltHex || '').trim().toLowerCase();
  if (
    !isValidFourDigitCode(code) ||
    !PIN_SALT_HEX_RE.test(cleanSalt) ||
    !PIN_HASH_HEX_RE.test(cleanExpected)
  ) {
    return false;
  }
  try {
    const candidate = hashPinRecoveryCodeCompat(code, cleanSalt, requestId, kind);
    if (candidate.length !== cleanExpected.length) return false;
    let diff = 0;
    for (let i = 0; i < candidate.length; i++) {
      diff |= candidate.charCodeAt(i) ^ cleanExpected.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

