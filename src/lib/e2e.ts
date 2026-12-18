/**
 * VoidTalk E2E v3 — cryptographic primitives (Web Crypto only, no dependencies).
 *
 *  • Identity key      ECDSA P-256. Long-term; signs the user's DM keys and the
 *                      group-key wraps they create. Its public half is what
 *                      safety numbers are computed from.
 *  • DM key            ECDH P-256 ("signed pre-key"). Rotated every 30 days;
 *                      every published DM key carries an identity signature.
 *  • Message keys      HKDF-SHA-256(ECDH secret or group key, random 16-byte
 *                      salt, context) → AES-256-GCM. A fresh key per message,
 *                      separate keys per direction, bound to their purpose.
 *  • Associated data   chat id, message id, sender uid and field name, so a
 *                      ciphertext can't be moved or replayed elsewhere.
 *  • Key vault         All private keys, sealed with AES-256-GCM under a key
 *                      derived from the user's passphrase (PBKDF2-SHA-256,
 *                      600 000 iterations). Only the sealed vault is uploaded.
 *  • Files             Random AES-256-GCM key per file, encrypted before upload.
 */

const te = new TextEncoder()
const td = new TextDecoder()

// ─── Encoding ────────────────────────────────────────────────────────────────

export function b64(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? te.encode(data) : data
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return Array.from(h, b => b.toString(16).padStart(2, '0')).join('')
}

// ─── Passphrase → vault key ──────────────────────────────────────────────────

export const KDF_ITERATIONS = 600_000
export const MIN_PASSPHRASE = 8

/** Non-extractable AES-GCM key from a passphrase (PBKDF2-SHA-256). */
export async function deriveVaultKey(passphrase: string, salt: Uint8Array, iterations = KDF_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', te.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** AES-GCM seal of arbitrary JSON. Output: base64(iv[12] || ciphertext). */
export async function sealJson(key: CryptoKey, value: unknown, aad: string): Promise<string> {
  const iv = randomBytes(12)
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, te.encode(JSON.stringify(value)))
  return b64(concat(iv, new Uint8Array(ct)))
}

export async function openJson<T = any>(key: CryptoKey, sealed: string, aad: string): Promise<T> {
  const bytes = unb64(sealed)
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: te.encode(aad) }, key, bytes.subarray(12))
  return JSON.parse(td.decode(pt))
}

/** Raw 32-byte AES-GCM key (for the vault's "personal data" key). */
export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

// ─── Identity keys (ECDSA P-256) ─────────────────────────────────────────────

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const
const ECDSA_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const

export async function generateIdentityKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']) as Promise<CryptoKeyPair>
}

export async function importIdentityPrivate(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, ECDSA, false, ['sign'])
}

export async function exportRawPublic(key: CryptoKey): Promise<string> {
  return b64(await crypto.subtle.exportKey('raw', key))
}

const identityPubCache = new Map<string, Promise<CryptoKey>>()
function importIdentityPublic(b64Key: string): Promise<CryptoKey> {
  let p = identityPubCache.get(b64Key)
  if (!p) {
    p = crypto.subtle.importKey('raw', unb64(b64Key), ECDSA, false, ['verify'])
    identityPubCache.set(b64Key, p)
  }
  return p
}

export async function signStatement(priv: CryptoKey, statement: string): Promise<string> {
  return b64(await crypto.subtle.sign(ECDSA_SIGN, priv, te.encode(statement)))
}

export async function verifyStatement(identityPub: string, sig: string, statement: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify(ECDSA_SIGN, await importIdentityPublic(identityPub), unb64(sig), te.encode(statement))
  } catch {
    return false
  }
}

/** What a user's identity key signs to vouch for one of their DM keys. */
export const dmKeyStatement = (uid: string, pub: string) => `voidtalk/dmkey/v3|${uid}|${pub}`

/** What the creator of a group-key wrap signs. */
export const wrapStatement = (chatId: string, version: number, recipientUid: string, w: { to: string; epk: string; ct: string; by: string }) =>
  `voidtalk/gkey/v3|${chatId}|${version}|${recipientUid}|${w.by}|${w.to}|${w.epk}|${w.ct}`

// ─── DM keys (ECDH P-256) ────────────────────────────────────────────────────

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const

export async function generateDmKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDH, true, ['deriveKey', 'deriveBits']) as Promise<CryptoKeyPair>
}

export async function importDmPrivate(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['deriveKey', 'deriveBits'] }, ECDH, false, ['deriveKey', 'deriveBits'])
}

export async function importDmPublic(b64Key: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', unb64(b64Key), ECDH, false, [])
}

/** ECDH shared secret, imported as an HKDF base key (never used directly). */
export async function ecdhBase(myPriv: CryptoKey, theirPub: string): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await importDmPublic(theirPub) }, myPriv, 256)
  return crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
}

/** Group key (32 random bytes) imported as an HKDF base key. */
export async function hkdfBaseFromRaw(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, 'HKDF', false, ['deriveKey'])
}

async function messageKey(base: CryptoKey, salt: Uint8Array, info: string): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: te.encode(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * Encrypt with a fresh per-message key: HKDF(base, random salt, info).
 * Output: base64(salt[16] || iv[12] || ciphertext+tag).
 */
export async function sealBytes(base: CryptoKey, info: string, aad: string, plain: Uint8Array): Promise<string> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await messageKey(base, salt, info)
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, plain as BufferSource)
  return b64(concat(salt, iv, new Uint8Array(ct)))
}

export async function openBytes(base: CryptoKey, info: string, aad: string, sealed: string): Promise<Uint8Array> {
  const bytes = unb64(sealed)
  if (bytes.length < 16 + 12 + 16) throw new Error('ciphertext too short')
  const key = await messageKey(base, bytes.subarray(0, 16), info)
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(16, 28), additionalData: te.encode(aad) }, key, bytes.subarray(28))
  return new Uint8Array(pt)
}

export const sealText = (base: CryptoKey, info: string, aad: string, text: string) => sealBytes(base, info, aad, te.encode(text))
export const openText = async (base: CryptoKey, info: string, aad: string, sealed: string) => td.decode(await openBytes(base, info, aad, sealed))

/** HKDF context strings. */
export const dmInfo = (senderPub: string, recipientPub: string) => `voidtalk/dm/v3|${senderPub}|${recipientPub}`
export const groupInfo = (chatId: string, version: number) => `voidtalk/group/v3|${chatId}|${version}`
export const wrapInfo = (chatId: string, version: number, uid: string) => `voidtalk/gkey-wrap/v3|${chatId}|${version}|${uid}`
/** Associated data: binds a ciphertext to exactly one place. */
export const messageAad = (chatId: string, messageId: string, senderUid: string, field: string) =>
  `voidtalk/msg/v3|${chatId}|${messageId}|${senderUid}|${field}`

// ─── Group-key wrapping ──────────────────────────────────────────────────────

export interface KeyWrap { to: string; epk: string; ct: string; by: string; sig: string }

/** Encrypt a group key to one member's DM public key with a one-off ECDH key. */
export async function wrapGroupKey(raw: Uint8Array, recipientPub: string, info: string): Promise<{ to: string; epk: string; ct: string }> {
  const eph = await generateDmKey()
  const epk = await exportRawPublic(eph.publicKey)
  const base = await ecdhBase(eph.privateKey, recipientPub)
  const ct = await sealBytes(base, info, `${info}|${recipientPub}|${epk}`, raw)
  return { to: recipientPub, epk, ct }
}

export async function unwrapGroupKey(w: { to: string; epk: string; ct: string }, myPriv: CryptoKey, info: string): Promise<Uint8Array> {
  const base = await ecdhBase(myPriv, w.epk)
  return openBytes(base, info, `${info}|${w.to}|${w.epk}`, w.ct)
}

// ─── Safety numbers ──────────────────────────────────────────────────────────

/** 60 digits (12 groups of 5) both people see identically. */
export async function safetyNumber(a: { uid: string; key: string }, b: { uid: string; key: string }): Promise<string> {
  const [x, y] = [a, b].sort((p, q) => (p.uid < q.uid ? -1 : p.uid > q.uid ? 1 : 0))
  const h = new Uint8Array(await crypto.subtle.digest('SHA-512', te.encode(`voidtalk/safety/v1|${x.uid}|${x.key}|${y.uid}|${y.key}`)))
  const groups: string[] = []
  for (let i = 0; i < 12; i++) {
    let n = 0
    for (let j = 0; j < 5; j++) n = n * 256 + h[i * 5 + j]
    groups.push(String(n % 100000).padStart(5, '0'))
  }
  return groups.join(' ')
}

// ─── Files ───────────────────────────────────────────────────────────────────

export interface FileSecret { key: string; iv: string }

/** Encrypt a file's bytes with a fresh random key. */
export async function encryptFile(data: ArrayBuffer): Promise<{ blob: Blob; secret: FileSecret }> {
  const raw = randomBytes(32)
  const iv = randomBytes(12)
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode('voidtalk/file/v3') }, key, data)
  return { blob: new Blob([ct], { type: 'application/octet-stream' }), secret: { key: b64(raw), iv: b64(iv) } }
}

export async function decryptFile(data: ArrayBuffer, secret: FileSecret): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', unb64(secret.key), 'AES-GCM', false, ['decrypt'])
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(secret.iv), additionalData: te.encode('voidtalk/file/v3') }, key, data)
}

// ─── Device storage (IndexedDB) ──────────────────────────────────────────────
// Holds the non-extractable vault key so a trusted device unlocks without the
// passphrase. Script can *use* the key but can't read its bytes.

const DEVICE_DB = 'voidtalk_e2e_v3'
const DEVICE_STORE = 'device'

function openDeviceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DEVICE_DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(DEVICE_STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function deviceOp<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  const db = await openDeviceDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DEVICE_STORE, mode)
    const req = fn(tx.objectStore(DEVICE_STORE))
    tx.oncomplete = () => { db.close(); resolve(req ? (req.result as T) : undefined) }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

export const loadDeviceVaultKey = (uid: string) => deviceOp<CryptoKey>('readonly', s => s.get(`vault:${uid}`)).catch(() => undefined)
export const storeDeviceVaultKey = (uid: string, key: CryptoKey) => deviceOp('readwrite', s => s.put(key, `vault:${uid}`))

/** Forget every key on this device (sign-out). Old v1/v2 key store included. */
export async function forgetDeviceKeys(): Promise<void> {
  await deviceOp('readwrite', s => s.clear()).catch(() => { })
  await new Promise<void>(resolve => {
    const req = indexedDB.deleteDatabase('voidtalk_e2e')
    req.onsuccess = req.onerror = req.onblocked = () => resolve()
  })
}
