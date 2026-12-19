/**
 * Call signalling over Firestore, end-to-end encrypted.
 *
 *   calls/{callId}/peers/{uid}      who is in the call right now (+ heartbeat)
 *   calls/{callId}/signals/{id}     one message to one participant
 *
 * A signal document holds only `from`, `to`, timestamps and `ct`: the SDP
 * offer/answer or ICE candidates, sealed with the same pairwise keys as direct
 * messages (ECDH between both people's signed keys + AES-256-GCM). The
 * associated data binds each message to this call, this document id and the
 * sender, so it can't be replayed elsewhere or attributed to someone else.
 * The server therefore never sees anyone's IP addresses or DTLS fingerprints,
 * and can't tamper with them to intercept the media.
 */
import {
  collection, deleteDoc, doc, onSnapshot, query, setDoc, Timestamp, updateDoc, where,
  type Firestore,
} from 'firebase/firestore'
import type { RosterEntry, SignalEnvelope, SignalPayload, Signaling } from './session'

/** Peers that haven't sent a heartbeat for this long are treated as gone. */
export const STALE_PEER_MS = 35_000
/** Firestore TTL deletes call documents after a day (see backend/deploy.sh). */
const TTL_MS = 24 * 3600 * 1000

export interface SignalCrypto {
  seal(peerUid: string, signalId: string, plaintext: string): Promise<string>
  /** Must throw (or return null) if the message isn't authentic. */
  open(peerUid: string, signalId: string, ciphertext: string): Promise<string | null>
}

export function firestoreSignaling(db: Firestore, callId: string, uid: string, crypto: SignalCrypto): Signaling {
  const peersCol = collection(db, 'calls', callId, 'peers')
  const signalsCol = collection(db, 'calls', callId, 'signals')
  const myPeer = doc(peersCol, uid)
  let mySession = ''
  let seq = 0
  const expireAt = () => Timestamp.fromMillis(Date.now() + TTL_MS)

  return {
    async join(self) {
      mySession = self.session
      await setDoc(myPeer, { uid, session: self.session, joinedAt: self.joinedAt, heartbeat: Date.now(), expireAt: expireAt() })
    },

    async heartbeat() {
      await updateDoc(myPeer, { heartbeat: Date.now() })
    },

    async leave() {
      await deleteDoc(myPeer)
    },

    async send(to, payload) {
      const ref = doc(signalsCol)
      const body = JSON.stringify({ p: payload, s: mySession, ts: to.session, n: ++seq })
      const ct = await crypto.seal(to.uid, ref.id, body)
      await setDoc(ref, { from: uid, to: to.uid, ct, at: Date.now(), expireAt: expireAt() })
    },

    onRoster(cb) {
      let latest: RosterEntry[] = []
      const emit = () => cb(latest.filter((e) => Date.now() - (e as any).heartbeat < STALE_PEER_MS))
      const unsub = onSnapshot(peersCol, (snap) => {
        latest = snap.docs.map((d) => d.data() as any).filter((d) => typeof d.uid === 'string' && typeof d.session === 'string')
        emit()
      }, (err) => console.warn('[calls] roster listener', err))
      // Re-check staleness even when nothing changes in Firestore.
      const timer = setInterval(emit, 5000)
      return () => { unsub(); clearInterval(timer) }
    },

    onSignal(cb) {
      const seen = new Set<string>()
      let chain = Promise.resolve()
      const unsub = onSnapshot(query(signalsCol, where('to', '==', uid)), (snap) => {
        const added = snap.docChanges()
          .filter((c) => c.type === 'added' && !seen.has(c.doc.id))
          .map((c) => ({ id: c.doc.id, ref: c.doc.ref, data: c.doc.data() as any }))
          .sort((a, b) => (a.data.at || 0) - (b.data.at || 0))
        for (const item of added) {
          seen.add(item.id)
          // Decrypt and handle strictly one at a time, in order.
          chain = chain.then(async () => {
            try {
              const { from, ct } = item.data
              if (typeof from !== 'string' || typeof ct !== 'string') return
              const plain = await crypto.open(from, item.id, ct)
              if (!plain) { console.warn('[calls] dropped a signal that failed authentication'); return }
              const msg = JSON.parse(plain) as { p: SignalPayload; s: string; ts: string }
              const env: SignalEnvelope = { from, fromSession: msg.s, toSession: msg.ts, payload: msg.p }
              cb(env)
            } catch (e) {
              console.warn('[calls] could not read a signal', e)
            } finally {
              deleteDoc(item.ref).catch(() => {})
            }
          })
        }
      }, (err) => console.warn('[calls] signal listener', err))
      return unsub
    },
  }
}
