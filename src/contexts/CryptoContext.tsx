/**
 * CryptoContext — VoidTalk end-to-end encryption, v3.
 *
 * Lifecycle of the keys on a device
 * ─────────────────────────────────
 *   setup   No vault yet. The user picks an encryption passphrase; any keys
 *           from earlier app versions are moved into the vault and the
 *           plaintext backup is deleted (the rules forbid writing it again).
 *   locked  A vault exists but this device has no key for it: enter the
 *           passphrase (new device, after sign-out, or passphrase changed).
 *   ready   Vault open. Keys live in memory; the device keeps only a
 *           non-extractable vault key in IndexedDB.
 *
 * Firestore layout
 * ────────────────
 *   users/{uid}                 identityKey, publicKey (+ publicKeySig),
 *                               dmKeys[{pub,sig}], publicKeyHistory (legacy)
 *   users/{uid}/private/keys    { v:3, kdf:{salt,iterations}, vault }  ← sealed
 *   chats/{id}.keyVersion       current group-key version
 *   chats/{id}/keys/{version}   { members[], wrapped:{uid:{to,epk,ct,by,sig}} }
 *
 * Ciphertext formats (stored in message.text / chat.lastMessageCipher)
 *   DM     e3:<senderPub>:<recipientPub>:<b64(salt|iv|ct)>
 *   group  g3:<version>:<b64(salt|iv|ct)>
 *   legacy e2:… and bare base64 — still decrypted, never produced.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { doc, getDoc, setDoc, arrayUnion, runTransaction, serverTimestamp, deleteField, updateDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from './AuthContext'
import * as E from '../lib/e2e'
import { importPublicKey as importLegacyPublic, deriveSharedKey, decryptText as legacyDecrypt, importGroupKey, loadKeyPair, exportPrivateKey, publicKeyFromJwk } from '../lib/crypto'

export const ENCRYPTED_PLACEHOLDER = '🔒 Encrypted message'
export const UNVERIFIED_PLACEHOLDER = '⚠️ This message could not be verified'

const ROTATE_AFTER_MS = 30 * 24 * 3600 * 1000
const vaultAad = (uid: string) => `voidtalk/vault/v3|${uid}`

export class E2EError extends Error {
  constructor(message: string, public code: 'no-keys' | 'changed' | 'bad-signature' | 'not-ready' | 'locked' = 'not-ready') { super(message) }
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface VaultDmKey { jwk: JsonWebKey; pub: string; createdAt: number; legacy?: boolean }
interface Pin { identityKey: string; verified: boolean; since: number }
interface VaultData {
  v: 3
  identity: { jwk: JsonWebKey; pub: string; createdAt: number }
  dmKeys: VaultDmKey[]
  /** AES key for the user's own private data (starred messages). */
  personal: string
  pins: Record<string, Pin>
}
interface Kdf { salt: string; iterations: number }
interface GroupKey { version: number; base: CryptoKey; members: string[]; raw?: Uint8Array; legacyAes?: CryptoKey }

interface Session {
  uid: string
  vault: VaultData
  vaultKey: CryptoKey
  kdf: Kdf
  ring: Map<string, CryptoKey>   // DM public key → private key (all, legacy included)
  sendPub: string                // newest non-legacy DM key
  identityPriv: CryptoKey
  personalKey: CryptoKey
}

interface Peer {
  uid: string
  name: string
  identityKey: string | null
  current: string | null
  signed: Record<string, string>   // DM public key → identity signature
  history: string[]                // every public key ever published (legacy decrypt)
}

export type TrustState = 'self' | 'unverified' | 'verified' | 'changed' | 'no-keys'
export interface PeerTrust { state: TrustState; safetyNumber?: string; name?: string }

export type CryptoStatus = 'idle' | 'loading' | 'setup' | 'locked' | 'ready' | 'error'

export interface MessageContext { chatId: string; messageId: string; senderUid: string; field: string }

interface CryptoApi {
  status: CryptoStatus
  ready: boolean
  error: string | null
  /** Bumps whenever pins/verification change, so trust UI can refresh. */
  trustVersion: number
  hasLegacyKeys: boolean
  setupPassphrase(passphrase: string): Promise<void>
  unlock(passphrase: string): Promise<void>
  resetEncryption(passphrase: string): Promise<void>
  changePassphrase(passphrase: string): Promise<void>
  seal(chat: any, ctx: MessageContext, plaintext: string): Promise<string>
  open(chat: any, ctx: MessageContext, ciphertext: string): Promise<string>
  peerTrust(uid: string): Promise<PeerTrust>
  setVerified(uid: string, verified: boolean): Promise<void>
  acceptIdentity(uid: string): Promise<void>
  sealPersonal(value: unknown, label: string): Promise<string>
  openPersonal<T = any>(sealed: string, label: string): Promise<T>
}

const CryptoCtx = createContext<CryptoApi | null>(null)

export function useE2E(): CryptoApi {
  const ctx = useContext(CryptoCtx)
  if (!ctx) throw new Error('useE2E must be used inside <CryptoProvider>')
  return ctx
}

// ─── Vault helpers ───────────────────────────────────────────────────────────

function mergeVaults(remote: VaultData, local: VaultData): VaultData {
  // A newer identity means "reset encryption" happened on another device.
  const sameIdentity = remote.identity.pub === local.identity.pub
  const winner = !sameIdentity && local.identity.createdAt > remote.identity.createdAt ? local : remote
  const byPub = new Map<string, VaultDmKey>()
  for (const k of [...remote.dmKeys, ...local.dmKeys]) if (!byPub.has(k.pub)) byPub.set(k.pub, k)
  const pins: Record<string, Pin> = { ...remote.pins }
  for (const [uid, p] of Object.entries(local.pins || {})) {
    const r = pins[uid]
    if (!r || p.since >= r.since) pins[uid] = p
  }
  return {
    v: 3,
    identity: winner.identity,
    dmKeys: [...byPub.values()].sort((a, b) => a.createdAt - b.createdAt),
    personal: winner.personal,
    pins,
  }
}

async function freshDmKey(): Promise<VaultDmKey> {
  const kp = await E.generateDmKey()
  return { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: await E.exportRawPublic(kp.publicKey), createdAt: Date.now() }
}

async function freshIdentity(): Promise<VaultData['identity']> {
  const kp = await E.generateIdentityKey()
  return { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: await E.exportRawPublic(kp.publicKey), createdAt: Date.now() }
}

async function buildSession(uid: string, vault: VaultData, vaultKey: CryptoKey, kdf: Kdf): Promise<Session> {
  const ring = new Map<string, CryptoKey>()
  for (const k of vault.dmKeys) {
    try { ring.set(k.pub, await E.importDmPrivate(k.jwk)) } catch (err) { console.warn('[e2e] skipping unreadable key', err) }
  }
  const sendable = vault.dmKeys.filter(k => !k.legacy && ring.has(k.pub))
  const send = sendable[sendable.length - 1]
  if (!send) throw new Error('vault has no usable DM key')
  return {
    uid, vault, vaultKey, kdf, ring,
    sendPub: send.pub,
    identityPriv: await E.importIdentityPrivate(vault.identity.jwk),
    personalKey: await E.importAesKey(E.unb64(vault.personal)),
  }
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x))

// ─── Provider ────────────────────────────────────────────────────────────────

export function CryptoProvider({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth() as any
  const uid: string | undefined = currentUser?.uid
  const [status, setStatus] = useState<CryptoStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [trustVersion, setTrustVersion] = useState(0)
  const [hasLegacyKeys, setHasLegacyKeys] = useState(false)

  const sess = useRef<Session | null>(null)
  const remoteKdf = useRef<Kdf | null>(null)
  const legacyPriv = useRef<{ backup?: JsonWebKey; previous: JsonWebKey[] }>({ previous: [] })

  const peers = useRef(new Map<string, { at: number; p: Promise<Peer> }>())
  const sigChecks = useRef(new Map<string, Promise<boolean>>())
  const bases = useRef(new Map<string, Promise<CryptoKey>>())
  const groupKeys = useRef(new Map<string, Promise<GroupKey | null>>())
  const sendKeys = useRef(new Map<string, Promise<GroupKey>>())
  const legacyShared = useRef(new Map<string, Promise<CryptoKey | null>>())
  const lastVaultRefresh = useRef(0)
  const lastPeerRefetch = useRef(new Map<string, number>())
  const pendingPins = useRef(new Map<string, Pin>())
  const pinTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const privRef = useCallback((u: string) => doc(db, 'users', u, 'private', 'keys'), [])

  // ── Session start / unlock ────────────────────────────────────────────────

  const clearCaches = () => {
    peers.current.clear(); sigChecks.current.clear(); bases.current.clear(); lastPeerRefetch.current.clear()
    groupKeys.current.clear(); sendKeys.current.clear(); legacyShared.current.clear()
    pendingPins.current.clear()
  }

  useEffect(() => {
    sess.current = null
    remoteKdf.current = null
    clearCaches()
    setError(null)
    if (!uid) { setStatus('idle'); return }
    let cancelled = false
    setStatus('loading')
    ;(async () => {
      const [snap, deviceKey] = await Promise.all([getDoc(privRef(uid)), E.loadDeviceVaultKey(uid)])
      const data = snap.data()
      if (cancelled) return
      if (data?.vault && data?.kdf) {
        remoteKdf.current = data.kdf
        if (deviceKey) {
          try {
            const vault = await E.openJson<VaultData>(deviceKey, data.vault, vaultAad(uid))
            if (cancelled) return
            await activate(uid, vault, deviceKey, data.kdf)
            return
          } catch { /* passphrase changed elsewhere, or key from another account */ }
        }
        setStatus('locked')
        return
      }
      legacyPriv.current = { backup: data?.privateKeyJWK, previous: data?.previousKeys || [] }
      setHasLegacyKeys(!!data?.privateKeyJWK || (data?.previousKeys || []).length > 0)
      setStatus('setup')
    })().catch(err => {
      if (cancelled) return
      console.error('[e2e] init failed', err)
      setError(err?.message || String(err))
      setStatus('error')
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid])

  const activate = async (u: string, vault: VaultData, vaultKey: CryptoKey, kdf: Kdf) => {
    sess.current = await buildSession(u, vault, vaultKey, kdf)
    remoteKdf.current = kdf
    setStatus('ready')
    maintain().catch(err => console.error('[e2e] key maintenance failed', err))
  }

  /** Read-merge-write the vault, so two devices never drop each other's keys. */
  const saveVault = async (mutate: (v: VaultData) => void) => {
    const s = sess.current
    if (!s) throw new E2EError('Encryption is locked', 'locked')
    let merged: VaultData | null = null
    await runTransaction(db, async tx => {
      const snap = await tx.get(privRef(s.uid))
      const data = snap.data()
      let base: VaultData = structuredClone(s.vault)
      if (data?.vault) {
        if (data.kdf?.salt !== s.kdf.salt) throw new E2EError('Your encryption passphrase was changed on another device.', 'locked')
        base = mergeVaults(await E.openJson<VaultData>(s.vaultKey, data.vault, vaultAad(s.uid)), base)
      }
      mutate(base)
      tx.set(privRef(s.uid), { v: 3, kdf: s.kdf, vault: await E.sealJson(s.vaultKey, base, vaultAad(s.uid)), updatedAt: serverTimestamp() })
      merged = base
    }).catch(err => {
      if (err instanceof E2EError && err.code === 'locked') { sess.current = null; setStatus('locked') }
      throw err
    })
    if (merged) sess.current = await buildSession(s.uid, merged, s.vaultKey, s.kdf)
  }

  /** Pick up keys another device added (e.g. after it rotated). Throttled. */
  const refreshVault = async (): Promise<boolean> => {
    const s = sess.current
    if (!s || Date.now() - lastVaultRefresh.current < 30_000) return false
    lastVaultRefresh.current = Date.now()
    try {
      const data = (await getDoc(privRef(s.uid))).data()
      if (!data?.vault || data.kdf?.salt !== s.kdf.salt) return false
      const remote = await E.openJson<VaultData>(s.vaultKey, data.vault, vaultAad(s.uid))
      sess.current = await buildSession(s.uid, mergeVaults(remote, s.vault), s.vaultKey, s.kdf)
      return true
    } catch { return false }
  }

  /** Rotate the DM key when due and make sure the public profile matches the vault. */
  const maintain = async () => {
    let s = sess.current
    if (!s) return
    const newest = s.vault.dmKeys.filter(k => !k.legacy).at(-1)
    if (!newest || Date.now() - newest.createdAt > ROTATE_AFTER_MS) {
      const k = await freshDmKey()
      await saveVault(v => { v.dmKeys.push(k) })
      s = sess.current!
    }
    await publishKeys(s)
  }

  const publishKeys = async (s: Session) => {
    const userRef = doc(db, 'users', s.uid)
    const u = (await getDoc(userRef)).data() || {}
    const own = s.vault.dmKeys.filter(k => !k.legacy)
    const publishedPubs: string[] = (u.dmKeys || []).map((k: any) => k.pub)
    const upToDate = u.identityKey === s.vault.identity.pub && u.publicKey === s.sendPub && u.publicKeySig
      && sameSet(publishedPubs, own.map(k => k.pub))
    if (upToDate) return
    const signed = await Promise.all(own.map(async k => ({ pub: k.pub, sig: await E.signStatement(s.identityPriv, E.dmKeyStatement(s.uid, k.pub)) })))
    const update: Record<string, any> = {
      identityKey: s.vault.identity.pub,
      publicKey: s.sendPub,
      publicKeySig: signed.find(k => k.pub === s.sendPub)!.sig,
      dmKeys: signed,
    }
    const oldPubs = [u.publicKey, ...s.vault.dmKeys.map(k => k.pub)].filter((p): p is string => !!p && p !== s.sendPub)
    if (oldPubs.length) update.publicKeyHistory = arrayUnion(...oldPubs)
    await setDoc(userRef, update, { merge: true })
  }

  // ── Passphrase actions ────────────────────────────────────────────────────

  const writeNewVault = async (u: string, vault: VaultData, passphrase: string) => {
    const salt = E.randomBytes(16)
    const kdf: Kdf = { salt: E.b64(salt), iterations: E.KDF_ITERATIONS }
    const vaultKey = await E.deriveVaultKey(passphrase, salt, kdf.iterations)
    // setDoc without merge: replaces the document, deleting the old
    // plaintext privateKeyJWK / previousKeys fields.
    await setDoc(privRef(u), { v: 3, kdf, vault: await E.sealJson(vaultKey, vault, vaultAad(u)), updatedAt: serverTimestamp() })
    await E.storeDeviceVaultKey(u, vaultKey)
    await activate(u, vault, vaultKey, kdf)
  }

  const checkPassphrase = (p: string) => {
    if (p.length < E.MIN_PASSPHRASE) throw new Error(`Use at least ${E.MIN_PASSPHRASE} characters.`)
  }

  const setupPassphrase = useCallback(async (passphrase: string) => {
    if (!uid) return
    checkPassphrase(passphrase)
    // Gather every key earlier versions left behind, so old messages stay readable.
    const legacy: VaultDmKey[] = []
    const addJwk = (jwk?: JsonWebKey) => {
      if (!jwk) return
      try {
        const pub = publicKeyFromJwk(jwk)
        if (!legacy.some(k => k.pub === pub)) legacy.push({ jwk, pub, createdAt: 0, legacy: true })
      } catch { /* broken entry */ }
    }
    legacyPriv.current.previous.forEach(addJwk)
    addJwk(legacyPriv.current.backup)
    try {
      const local = await loadKeyPair(uid)
      if (local) addJwk(await exportPrivateKey(local.privateKey).catch(() => undefined))
    } catch { /* no old local store */ }

    const vault: VaultData = {
      v: 3,
      identity: await freshIdentity(),
      // The old key was stored unencrypted, so it is used for reading only;
      // a brand-new key is used for everything sent from now on.
      dmKeys: [...legacy, await freshDmKey()],
      personal: E.b64(E.randomBytes(32)),
      pins: {},
    }
    await writeNewVault(uid, vault, passphrase)
    setHasLegacyKeys(false)
  }, [uid])

  const unlock = useCallback(async (passphrase: string) => {
    if (!uid) return
    const data = (await getDoc(privRef(uid))).data()
    if (!data?.vault || !data?.kdf) { setStatus('setup'); return }
    const vaultKey = await E.deriveVaultKey(passphrase, E.unb64(data.kdf.salt), data.kdf.iterations)
    let vault: VaultData
    try {
      vault = await E.openJson<VaultData>(vaultKey, data.vault, vaultAad(uid))
    } catch {
      throw new Error('Wrong passphrase.')
    }
    await E.storeDeviceVaultKey(uid, vaultKey)
    clearCaches()
    await activate(uid, vault, vaultKey, data.kdf)
  }, [uid])

  const resetEncryption = useCallback(async (passphrase: string) => {
    if (!uid) return
    checkPassphrase(passphrase)
    const vault: VaultData = {
      v: 3,
      identity: await freshIdentity(),
      dmKeys: [await freshDmKey()],
      personal: E.b64(E.randomBytes(32)),
      pins: {},
    }
    clearCaches()
    await writeNewVault(uid, vault, passphrase)
  }, [uid])

  const changePassphrase = useCallback(async (passphrase: string) => {
    const s = sess.current
    if (!s) throw new E2EError('Encryption is locked', 'locked')
    checkPassphrase(passphrase)
    // Pick up anything another device added before re-sealing.
    lastVaultRefresh.current = 0
    await refreshVault()
    await writeNewVault(s.uid, sess.current!.vault, passphrase)
  }, [])

  // ── Peers & trust ─────────────────────────────────────────────────────────

  const getPeer = useCallback((peerUid: string, maxAgeMs = 5 * 60_000): Promise<Peer> => {
    const hit = peers.current.get(peerUid)
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.p
    const p = getDoc(doc(db, 'users', peerUid)).then(snap => {
      const d = snap.data() || {}
      const signed: Record<string, string> = {}
      for (const k of d.dmKeys || []) if (k?.pub && k?.sig) signed[k.pub] = k.sig
      if (d.publicKey && d.publicKeySig) signed[d.publicKey] = d.publicKeySig
      return {
        uid: peerUid,
        name: d.displayName || d.username || 'This user',
        identityKey: d.identityKey || null,
        current: d.publicKey || null,
        signed,
        history: [...new Set([d.publicKey, ...(d.publicKeyHistory || []), ...Object.keys(signed)].filter(Boolean))],
      } as Peer
    })
    p.catch(() => peers.current.delete(peerUid))
    peers.current.set(peerUid, { at: Date.now(), p })
    return p
  }, [])

  /** Re-read a profile now (a key we don't know yet may be brand new). At most every 10 s per person. */
  const refetchPeer = useCallback(async (peerUid: string): Promise<Peer> => {
    const last = lastPeerRefetch.current.get(peerUid) || 0
    if (Date.now() - last < 10_000) return getPeer(peerUid)
    lastPeerRefetch.current.set(peerUid, Date.now())
    return getPeer(peerUid, 0)
  }, [getPeer])

  /** Is `pub` a DM key that `peer`'s identity key really signed? */
  const isSigned = useCallback((peer: Peer, pub: string): Promise<boolean> => {
    if (!peer.identityKey || !peer.signed[pub]) return Promise.resolve(false)
    const id = `${peer.uid}|${peer.identityKey}|${pub}|${peer.signed[pub]}`
    let p = sigChecks.current.get(id)
    if (!p) {
      p = E.verifyStatement(peer.identityKey, peer.signed[pub], E.dmKeyStatement(peer.uid, pub))
      sigChecks.current.set(id, p)
    }
    return p
  }, [])

  const trustOf = (peer: Peer): TrustState => {
    const s = sess.current
    if (s && peer.uid === s.uid) return 'self'
    if (!peer.identityKey) return 'no-keys'
    const pin = s?.vault.pins[peer.uid] || pendingPins.current.get(peer.uid)
    if (!pin) return 'unverified'
    if (pin.identityKey !== peer.identityKey) return 'changed'
    return pin.verified ? 'verified' : 'unverified'
  }

  /** Trust on first use: remember a contact's identity key the first time we see it. */
  const pinIfNew = (peer: Peer) => {
    const s = sess.current
    if (!s || !peer.identityKey || peer.uid === s.uid) return
    if (s.vault.pins[peer.uid] || pendingPins.current.has(peer.uid)) return
    pendingPins.current.set(peer.uid, { identityKey: peer.identityKey, verified: false, since: Date.now() })
    if (pinTimer.current) clearTimeout(pinTimer.current)
    pinTimer.current = setTimeout(() => {
      const batch = new Map(pendingPins.current)
      saveVault(v => { for (const [u, pin] of batch) if (!v.pins[u]) v.pins[u] = pin })
        .then(() => { for (const u of batch.keys()) pendingPins.current.delete(u) })
        .catch(err => console.warn('[e2e] saving contact keys failed', err))
    }, 1500)
  }

  const peerTrust = useCallback(async (peerUid: string): Promise<PeerTrust> => {
    const s = sess.current
    if (!s) return { state: 'no-keys' }
    const peer = await getPeer(peerUid, 15_000)
    const state = trustOf(peer)
    if (state === 'self' || !peer.identityKey) return { state, name: peer.name }
    pinIfNew(peer)
    const safetyNumber = await E.safetyNumber({ uid: s.uid, key: s.vault.identity.pub }, { uid: peer.uid, key: peer.identityKey })
    return { state, safetyNumber, name: peer.name }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getPeer, trustVersion])

  const setVerified = useCallback(async (peerUid: string, verified: boolean) => {
    const peer = await getPeer(peerUid, 0)
    if (!peer.identityKey) return
    await saveVault(v => { v.pins[peerUid] = { identityKey: peer.identityKey!, verified, since: Date.now() } })
    setTrustVersion(n => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getPeer])

  const acceptIdentity = useCallback((peerUid: string) => setVerified(peerUid, false), [setVerified])

  // ── Direct messages ───────────────────────────────────────────────────────

  const getBase = (myPub: string, peerPub: string): Promise<CryptoKey> => {
    const s = sess.current!
    const id = `${myPub}|${peerPub}`
    let p = bases.current.get(id)
    if (!p) {
      const priv = s.ring.get(myPub)
      if (!priv) return Promise.reject(new Error('no private key'))
      p = E.ecdhBase(priv, peerPub)
      p.catch(() => bases.current.delete(id))
      bases.current.set(id, p)
    }
    return p
  }

  const sealDM = async (otherUid: string, ctx: MessageContext, plaintext: string): Promise<string> => {
    const s = sess.current!
    let peerPub = s.sendPub
    if (otherUid !== s.uid) {
      const peer = await getPeer(otherUid, 15_000)
      if (!peer.identityKey || !peer.current) {
        throw new E2EError(`${peer.name} hasn't set up secure encryption yet. They need to open VoidTalk once.`, 'no-keys')
      }
      if (trustOf(peer) === 'changed') {
        throw new E2EError(`${peer.name}'s security key changed. Open the chat's encryption info to review it before sending.`, 'changed')
      }
      if (!(await isSigned(peer, peer.current))) {
        throw new E2EError(`${peer.name}'s encryption key has an invalid signature. Message not sent.`, 'bad-signature')
      }
      pinIfNew(peer)
      peerPub = peer.current
    }
    const base = await getBase(s.sendPub, peerPub)
    const ct = await E.sealText(base, E.dmInfo(s.sendPub, peerPub), E.messageAad(ctx.chatId, ctx.messageId, s.uid, ctx.field), plaintext)
    return `e3:${s.sendPub}:${peerPub}:${ct}`
  }

  const openDM = async (otherUid: string, ctx: MessageContext, cipher: string): Promise<string> => {
    const s = sess.current!
    if (!cipher.startsWith('e3:')) return openLegacyDM(otherUid, cipher)
    const [senderPub, recipientPub, ct] = cipher.slice(3).split(':')
    if (!senderPub || !recipientPub || !ct) return ENCRYPTED_PLACEHOLDER
    const fromMe = ctx.senderUid === s.uid
    const myPub = fromMe ? senderPub : recipientPub
    const peerPub = fromMe ? recipientPub : senderPub
    const peerUid = fromMe ? otherUid : ctx.senderUid
    if (!s.ring.has(myPub) && !(await refreshVault() && sess.current!.ring.has(myPub))) return ENCRYPTED_PLACEHOLDER

    // Authenticate the other side's key: it must be signed by that person's identity.
    if (peerUid === s.uid) {
      if (!sess.current!.ring.has(peerPub)) return UNVERIFIED_PLACEHOLDER
    } else {
      let peer = await getPeer(peerUid)
      let ok = await isSigned(peer, peerPub)
      if (!ok) { peer = await refetchPeer(peerUid); ok = await isSigned(peer, peerPub) }
      if (!ok) return UNVERIFIED_PLACEHOLDER
      pinIfNew(peer)
    }
    try {
      const base = await getBase(myPub, peerPub)
      return await E.openText(base, E.dmInfo(senderPub, recipientPub), E.messageAad(ctx.chatId, ctx.messageId, ctx.senderUid, ctx.field), ct)
    } catch {
      return ENCRYPTED_PLACEHOLDER
    }
  }

  /** v1/v2 messages: ECDH output used directly as the AES key. Read-only. */
  const openLegacyDM = async (otherUid: string, cipher: string): Promise<string> => {
    const s = sess.current!
    const legacyKey = (myPub: string, peerPub: string) => {
      const id = `${myPub}|${peerPub}`
      let p = legacyShared.current.get(id)
      if (!p) {
        const priv = s.ring.get(myPub)
        p = priv ? importLegacyPublic(peerPub).then(pub => deriveSharedKey(priv, pub)).catch(() => null) : Promise.resolve(null)
        legacyShared.current.set(id, p)
      }
      return p
    }
    const attempt = async (myPub: string, peerPub: string, ct: string) => {
      const key = await legacyKey(myPub, peerPub)
      if (!key) return null
      try { return await legacyDecrypt(key, ct) } catch { return null }
    }
    if (cipher.startsWith('e2:')) {
      const [senderPub, recipientPub, ct] = cipher.slice(3).split(':')
      if (!senderPub || !recipientPub || !ct) return ENCRYPTED_PLACEHOLDER
      if (s.ring.has(senderPub)) { const out = await attempt(senderPub, recipientPub, ct); if (out !== null) return out }
      if (s.ring.has(recipientPub)) { const out = await attempt(recipientPub, senderPub, ct); if (out !== null) return out }
      return ENCRYPTED_PLACEHOLDER
    }
    const peer = await getPeer(otherUid)
    const peerPubs = otherUid === s.uid ? [...s.ring.keys()] : peer.history
    for (const myPub of s.ring.keys()) {
      for (const peerPub of peerPubs) {
        const out = await attempt(myPub, peerPub, cipher)
        if (out !== null) return out
      }
    }
    return ENCRYPTED_PLACEHOLDER
  }

  // ── Groups ────────────────────────────────────────────────────────────────

  const loadGroupKey = (chatId: string, version: number): Promise<GroupKey | null> => {
    const id = `${chatId}:${version}`
    let p = groupKeys.current.get(id)
    if (p) return p
    p = (async () => {
      const s = sess.current!
      const snap = await getDoc(doc(db, 'chats', chatId, 'keys', String(version)))
      const d = snap.data()
      const w: E.KeyWrap | undefined = d?.wrapped?.[s.uid]
      if (!d || !w) return null
      // The wrap must come from a member of this key version, signed by their identity key.
      if (!(d.members || []).includes(w.by)) return null
      const statement = E.wrapStatement(chatId, version, s.uid, w)
      let signer = w.by === s.uid ? s.vault.identity.pub : (await getPeer(w.by)).identityKey
      let valid = !!signer && await E.verifyStatement(signer, w.sig, statement)
      if (!valid && w.by !== s.uid) {
        signer = (await refetchPeer(w.by)).identityKey
        valid = !!signer && await E.verifyStatement(signer, w.sig, statement)
      }
      if (!valid) {
        console.warn('[e2e] group key wrap has a bad signature', chatId, version)
        return null
      }
      let priv = s.ring.get(w.to)
      if (!priv && await refreshVault()) priv = sess.current!.ring.get(w.to)
      if (!priv) return null
      const raw = await E.unwrapGroupKey(w, priv, E.wrapInfo(chatId, version, s.uid))
      const key: GroupKey = { version, base: await E.hkdfBaseFromRaw(raw), members: d.members || [] }
      if (d.legacy) { key.raw = raw; key.legacyAes = await importGroupKey(E.b64(raw)) }
      return key
    })().catch(err => { console.warn('[e2e] group key unavailable', err); return null })
    p.then(k => { if (!k) groupKeys.current.delete(id) })
    groupKeys.current.set(id, p)
    return p
  }

  /** Members who can receive a group key: signed-up with a valid signed DM key. */
  const eligibleMembers = async (participants: string[]): Promise<Array<{ uid: string; pub: string }>> => {
    const s = sess.current!
    const out: Array<{ uid: string; pub: string }> = []
    await Promise.all(participants.map(async p => {
      if (p === s.uid) { out.push({ uid: p, pub: s.sendPub }); return }
      try {
        const peer = await getPeer(p, 60_000)
        if (peer.current && await isSigned(peer, peer.current)) out.push({ uid: p, pub: peer.current })
      } catch { /* unreadable profile: skip */ }
    }))
    return out.sort((a, b) => (a.uid < b.uid ? -1 : 1))
  }

  const makeWraps = async (chatId: string, version: number, raw: Uint8Array, members: Array<{ uid: string; pub: string }>) => {
    const s = sess.current!
    const wrapped: Record<string, E.KeyWrap> = {}
    await Promise.all(members.map(async m => {
      const w = { ...(await E.wrapGroupKey(raw, m.pub, E.wrapInfo(chatId, version, m.uid))), by: s.uid }
      wrapped[m.uid] = { ...w, sig: await E.signStatement(s.identityPriv, E.wrapStatement(chatId, version, m.uid, w)) }
    }))
    return wrapped
  }

  /**
   * The key to send with. A new version is created when the set of members
   * changed (someone joined, left or was removed) or the chat still uses the
   * old plaintext key — so removed members can't read new messages and new
   * members can't read the history.
   */
  const groupSendKey = async (chatId: string, attempt = 0): Promise<GroupKey> => {
    const s = sess.current!
    const chatRef = doc(db, 'chats', chatId)
    const chat = (await getDoc(chatRef)).data()
    if (!chat) throw new Error('chat not found')
    const eligible = await eligibleMembers(chat.participants || [])
    const uids = eligible.map(m => m.uid)
    const current: number | undefined = typeof chat.keyVersion === 'number' ? chat.keyVersion : undefined

    if (current !== undefined && current > 0) {
      const key = await loadGroupKey(chatId, current)
      if (key && sameSet(key.members, uids)) {
        topUpLegacy(chatId, eligible).catch(() => { })
        return key
      }
    }

    // Rotate: new random key, wrapped for each eligible member.
    const next = (current ?? 0) + 1
    const raw = E.randomBytes(32)
    const wrapped = await makeWraps(chatId, next, raw, eligible)
    const legacyB64: string | undefined = chat.encryptionKey
    const legacyWrapped = legacyB64 ? await makeWraps(chatId, 0, E.unb64(legacyB64), eligible) : null
    try {
      await runTransaction(db, async tx => {
        const fresh = (await tx.get(chatRef)).data()
        if ((fresh?.keyVersion ?? 0) !== (current ?? 0)) throw new Error('retry')
        tx.set(doc(db, 'chats', chatId, 'keys', String(next)), { version: next, members: uids, wrapped, createdBy: s.uid, createdAt: serverTimestamp() })
        if (legacyWrapped) {
          tx.set(doc(db, 'chats', chatId, 'keys', '0'), { version: 0, legacy: true, members: uids, wrapped: legacyWrapped, createdBy: s.uid, createdAt: serverTimestamp() })
        }
        tx.update(chatRef, { keyVersion: next, ...(legacyB64 ? { encryptionKey: deleteField() } : {}) })
      })
    } catch (err: any) {
      if (err?.message === 'retry' && attempt < 3) return groupSendKey(chatId, attempt + 1)
      throw err
    }
    const key: GroupKey = { version: next, base: await E.hkdfBaseFromRaw(raw), members: uids }
    groupKeys.current.set(`${chatId}:${next}`, Promise.resolve(key))
    if (!legacyWrapped) topUpLegacy(chatId, eligible).catch(() => { })
    return key
  }

  /** Give members who set up encryption later access to the pre-v3 history. */
  const topUpLegacy = async (chatId: string, eligible: Array<{ uid: string; pub: string }>) => {
    const legacy = await loadGroupKey(chatId, 0)
    if (!legacy?.raw) return
    const missing = eligible.filter(m => !legacy.members.includes(m.uid))
    if (!missing.length) return
    const wraps = await makeWraps(chatId, 0, legacy.raw, missing)
    const update: Record<string, any> = { members: arrayUnion(...missing.map(m => m.uid)) }
    for (const [u, w] of Object.entries(wraps)) update[`wrapped.${u}`] = w
    await updateDoc(doc(db, 'chats', chatId, 'keys', '0'), update)
    legacy.members.push(...missing.map(m => m.uid))
  }

  const sealGroup = async (chat: any, ctx: MessageContext, plaintext: string): Promise<string> => {
    const s = sess.current!
    // One key lookup per chat at a time (a send seals the body and the preview).
    let p = sendKeys.current.get(chat.id)
    if (!p) {
      p = groupSendKey(chat.id)
      sendKeys.current.set(chat.id, p)
      p.finally(() => setTimeout(() => { if (sendKeys.current.get(chat.id) === p) sendKeys.current.delete(chat.id) }, 3000)).catch(() => { })
    }
    const key = await p
    const ct = await E.sealText(key.base, E.groupInfo(chat.id, key.version), E.messageAad(ctx.chatId, ctx.messageId, s.uid, ctx.field), plaintext)
    return `g3:${key.version}:${ct}`
  }

  const openGroup = async (chat: any, ctx: MessageContext, cipher: string): Promise<string> => {
    if (cipher.startsWith('g3:')) {
      const [, v, ct] = cipher.split(':')
      const key = await loadGroupKey(chat.id, Number(v))
      if (!key || !ct) return ENCRYPTED_PLACEHOLDER
      try {
        return await E.openText(key.base, E.groupInfo(chat.id, Number(v)), E.messageAad(ctx.chatId, ctx.messageId, ctx.senderUid, ctx.field), ct)
      } catch { return ENCRYPTED_PLACEHOLDER }
    }
    // Pre-v3 message: the old shared key (plaintext on the chat until migrated, then key version 0).
    try {
      const aes = chat.encryptionKey ? await importGroupKey(chat.encryptionKey) : (await loadGroupKey(chat.id, 0))?.legacyAes
      return aes ? await legacyDecrypt(aes, cipher) : ENCRYPTED_PLACEHOLDER
    } catch { return ENCRYPTED_PLACEHOLDER }
  }

  // ── Public API ────────────────────────────────────────────────────────────

  const otherOf = (chat: any, me: string) => (chat.participants || []).find((p: string) => p !== me) || me

  const seal = useCallback(async (chat: any, ctx: MessageContext, plaintext: string) => {
    const s = sess.current
    if (!s) throw new E2EError('Encryption is not unlocked yet.', 'not-ready')
    return chat?.type === 'group' ? sealGroup(chat, ctx, plaintext) : sealDM(otherOf(chat, s.uid), ctx, plaintext)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const open = useCallback(async (chat: any, ctx: MessageContext, ciphertext: string) => {
    const s = sess.current
    if (!s || !chat || !ciphertext) return ENCRYPTED_PLACEHOLDER
    try {
      return chat.type === 'group' ? await openGroup(chat, ctx, ciphertext) : await openDM(otherOf(chat, s.uid), ctx, ciphertext)
    } catch (err) {
      console.warn('[e2e] decrypt failed', err)
      return ENCRYPTED_PLACEHOLDER
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const sealPersonal = useCallback(async (value: unknown, label: string) => {
    const s = sess.current
    if (!s) throw new E2EError('Encryption is locked', 'locked')
    return E.sealJson(s.personalKey, value, `voidtalk/personal/v3|${s.uid}|${label}`)
  }, [])

  const openPersonal = useCallback(async <T,>(sealed: string, label: string): Promise<T> => {
    const s = sess.current
    if (!s) throw new E2EError('Encryption is locked', 'locked')
    return E.openJson<T>(s.personalKey, sealed, `voidtalk/personal/v3|${s.uid}|${label}`)
  }, [])

  const api = useMemo<CryptoApi>(() => ({
    status, ready: status === 'ready', error, trustVersion, hasLegacyKeys,
    setupPassphrase, unlock, resetEncryption, changePassphrase,
    seal, open, peerTrust, setVerified, acceptIdentity, sealPersonal, openPersonal,
  }), [status, error, trustVersion, hasLegacyKeys, setupPassphrase, unlock, resetEncryption, changePassphrase,
    seal, open, peerTrust, setVerified, acceptIdentity, sealPersonal, openPersonal])

  return <CryptoCtx.Provider value={api}>{children}</CryptoCtx.Provider>
}
