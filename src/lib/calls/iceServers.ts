/**
 * STUN/TURN servers for calls, from the C++ API (POST /api/ice-servers).
 *
 * The backend checks the Firebase ID token and returns short-lived TURN
 * credentials for VoidTalk's own relay (backend/turn). The relay only ever
 * sees DTLS-SRTP-encrypted packets. Without a backend (local dev without the
 * container) calls fall back to a public STUN server.
 */
import { auth } from '../../firebase'

const FALLBACK: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

let cached: { servers: RTCIceServer[]; until: number } | null = null
let inflight: Promise<RTCIceServer[]> | null = null

async function request(): Promise<RTCIceServer[]> {
  const user = auth.currentUser
  if (!user) throw new Error('Not signed in')
  const send = async (forceRefresh: boolean) =>
    fetch('/api/ice-servers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await user.getIdToken(forceRefresh)}` },
    })
  let res = await send(false)
  // A cached ID token can be stale (expired, or the clock is off): retry once with a fresh one.
  if (res.status === 401) res = await send(true)
  if (!res.ok) throw new Error(`ice-servers ${res.status}`)
  const body = await res.json()
  const servers: RTCIceServer[] = Array.isArray(body.iceServers) ? body.iceServers : []
  const ttl = Number(body.ttl) || 3600
  // Refresh well before the TURN credentials expire.
  cached = { servers: servers.length ? servers : FALLBACK, until: Date.now() + (ttl * 1000) / 2 }
  return cached.servers
}

/** Cached ICE servers. Call it early (e.g. while ringing) so joining doesn't wait. */
export function getIceServers(): Promise<RTCIceServer[]> {
  if (cached && cached.until > Date.now()) return Promise.resolve(cached.servers)
  if (!inflight) {
    inflight = request()
      .catch((err) => {
        console.warn('[calls] using fallback STUN server:', err?.message || err)
        return FALLBACK
      })
      .finally(() => { inflight = null })
  }
  return inflight
}
