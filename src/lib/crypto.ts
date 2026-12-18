/**
 * VoidTalk — legacy (v1/v2) encryption primitives. READ-ONLY.
 *
 * Kept only so messages and keys from before E2E v3 stay readable:
 * ECDH output used directly as the AES-GCM key, plaintext group keys.
 * Nothing new is ever encrypted with these. Current code: src/lib/e2e.ts
 * and src/contexts/CryptoContext.tsx.
 */

// ─── IndexedDB ────────────────────────────────────────────────────────────────

const DB_NAME = 'voidtalk_e2e'
const STORE_NAME = 'keypairs'
const DB_VERSION = 1

function openKeyDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME, { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** Persist a CryptoKeyPair to IndexedDB. Works even with non-extractable keys. */
export async function storeKeyPair(userId: string, keyPair: CryptoKeyPair): Promise<void> {
  const db = await openKeyDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put({ id: userId, privateKey: keyPair.privateKey, publicKey: keyPair.publicKey })
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

/** Load a CryptoKeyPair from IndexedDB. Returns null if not found. */
export async function loadKeyPair(userId: string): Promise<CryptoKeyPair | null> {
  const db = await openKeyDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).get(userId)
    req.onsuccess = () => {
      db.close()
      if (req.result) {
        resolve({ privateKey: req.result.privateKey, publicKey: req.result.publicKey })
      } else {
        resolve(null)
      }
    }
    req.onerror = () => { db.close(); reject(req.error) }
  })
}

// ─── Key Generation & Export ──────────────────────────────────────────────────

/**
 * Generate an ECDH P-256 key pair.
 * extractable is true so we can share the public key
 * and backup the private key across devices via Firestore.
 */
export async function generateKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  )
}

/** Export a CryptoKey (public) to a base64 string for Firestore storage. */
export async function exportPublicKey(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key)
  const bytes = new Uint8Array(raw)
  let binary = ''
  bytes.forEach(b => { binary += String.fromCharCode(b) })
  return btoa(binary)
}

/** Import a base64 public key from Firestore into a CryptoKey. */
export async function importPublicKey(b64: string): Promise<CryptoKey> {
  const binary = atob(b64)
  const raw = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i)
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    [] // public keys have no usages in ECDH
  )
}

/** Export a CryptoKey (private) to a JWK form for Firestore backup. */
export async function exportPrivateKey(key: CryptoKey): Promise<JsonWebKey> {
  return crypto.subtle.exportKey('jwk', key)
}

/**
 * The base64 raw public key (same format as exportPublicKey) that belongs to
 * a private-key JWK. Lets us check that a backed-up private key and the
 * published public key really are one pair.
 */
export function publicKeyFromJwk(jwk: JsonWebKey): string {
  const fromB64url = (s: string) => {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4))
    return Array.from(b, c => c.charCodeAt(0))
  }
  if (!jwk.x || !jwk.y) throw new Error('JWK has no public coordinates')
  const raw = [0x04, ...fromB64url(jwk.x), ...fromB64url(jwk.y)]
  return btoa(String.fromCharCode(...raw))
}

/** Import a private CryptoKey (JWK) from Firestore backup. */
export async function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  )
}


// ─── ECDH Key Agreement ────────────────────────────────────────────────────────

/**
 * Derive a symmetric AES-GCM-256 key from ECDH.
 * ECDH(alice.private, bob.public) === ECDH(bob.private, alice.public)
 * so both parties independently arrive at the SAME key.
 */
export async function deriveSharedKey(myPrivate: CryptoKey, theirPublic: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: theirPublic },
    myPrivate,
    { name: 'AES-GCM', length: 256 },
    false, // shared key: non-extractable
    ['encrypt', 'decrypt']
  )
}

// ─── AES-GCM Encrypt / Decrypt ────────────────────────────────────────────────

/**
 * Encrypt plaintext with AES-GCM-256.
 * Returns base64(iv[12] + ciphertext).
 * A random 12-byte IV is prepended — this is safe because AES-GCM IVs must
 * be unique per (key, message) pair, and random 96-bit IVs satisfy this.
 */
export async function encryptText(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoded = new TextEncoder().encode(plaintext)
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded)

  // Pack: [iv (12 bytes)] + [ciphertext]
  const combined = new Uint8Array(12 + ciphertext.byteLength)
  combined.set(iv, 0)
  combined.set(new Uint8Array(ciphertext), 12)

  // Base64-encode for Firestore storage
  let binary = ''
  combined.forEach(b => { binary += String.fromCharCode(b) })
  return btoa(binary)
}

/**
 * Decrypt a base64(iv+ciphertext) string produced by encryptText.
 * Throws on failure (wrong key, tampered data, etc.).
 */
export async function decryptText(key: CryptoKey, b64: string): Promise<string> {
  const binary = atob(b64)
  const combined = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) combined[i] = binary.charCodeAt(i)

  const iv = combined.slice(0, 12)
  const ciphertext = combined.slice(12)

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
  return new TextDecoder().decode(decrypted)
}

// ─── Group Key Helpers ────────────────────────────────────────────────────────

/** Generate a fresh random AES-256 key for a new group chat. */
export async function generateGroupKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true, // extractable so it can be stored in Firestore
    ['encrypt', 'decrypt']
  )
}

/** Export a group AES key to base64 for Firestore storage. */
export async function exportGroupKey(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key)
  let binary = ''
  new Uint8Array(raw).forEach(b => { binary += String.fromCharCode(b) })
  return btoa(binary)
}

/** Import a base64 group key from Firestore into a CryptoKey. */
export async function importGroupKey(b64: string): Promise<CryptoKey> {
  const binary = atob(b64)
  const raw = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i)
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}
