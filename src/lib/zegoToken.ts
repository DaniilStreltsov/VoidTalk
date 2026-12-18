/**
 * ZegoCloud call tokens are issued by the VoidTalk backend (POST /api/zego-token).
 *
 * SECURITY: the Zego ServerSecret must never be in frontend code — anything in
 * a VITE_* variable is shipped to every browser. The backend checks the
 * caller's Firebase ID token and that they belong to the call/chat before it
 * signs a token for that room.
 */
import { auth } from '../firebase'

export interface ZegoTokenResponse {
  appId: number
  token: string
  userId: string
  expiresAt: number // unix seconds
}

const cache = new Map<string, Promise<ZegoTokenResponse>>()

async function requestToken(roomId: string): Promise<ZegoTokenResponse> {
  const user = auth.currentUser
  if (!user) throw new Error('Not signed in')
  const send = async (forceRefresh: boolean) => {
    const idToken = await user.getIdToken(forceRefresh)
    return fetch('/api/zego-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ roomId }),
    })
  }

  let res = await send(false)
  // A cached ID token can be stale (expired, or the device clock is off):
  // get a brand-new one from Firebase and try once more.
  if (res.status === 401) res = await send(true)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error || `Token request failed (${res.status})`)
  }
  return res.json()
}

/**
 * Returns a (cached) token for the room. Call it early — e.g. while the call is
 * still ringing — so joining doesn't wait on the network (iOS Safari drops the
 * user gesture needed for the microphone if joining is delayed).
 */
export function getZegoToken(roomId: string): Promise<ZegoTokenResponse> {
  const cached = cache.get(roomId)
  if (cached) return cached

  const p = requestToken(roomId)
  cache.set(roomId, p)
  p.then(
    (t) => {
      // Drop from cache a minute before it expires
      const ttl = Math.max(0, (t.expiresAt - 60) * 1000 - Date.now())
      setTimeout(() => { if (cache.get(roomId) === p) cache.delete(roomId) }, ttl)
    },
    () => { if (cache.get(roomId) === p) cache.delete(roomId) },
  )
  return p
}
