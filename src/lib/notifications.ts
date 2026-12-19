/**
 * Push notifications (incoming calls, messages).
 *
 * Web: browsers only show the permission prompt when it is requested directly
 * from a click or key press, so call requestNotificationsFromGesture() from
 * such a handler, never on load or after an await. Once allowed, this device's
 * Firebase Messaging token is saved to users/{uid}.fcmToken.
 *
 * Native WebView shells: the shell owns the permission and the FCM token and
 * hands the token over through the platform bridge (lib/platform.ts). The C++
 * backend sends to either kind of token the same way.
 */
import { doc, setDoc } from 'firebase/firestore'
import { getToken } from 'firebase/messaging'
import { auth, db, messaging } from '../firebase'
import { platform } from './platform'

async function storeToken(token: string | null) {
  const user = auth.currentUser
  if (!user || !token) return
  await setDoc(doc(db, 'users', user.uid), { fcmToken: token }, { merge: true })
}

export async function saveFcmToken(): Promise<void> {
  try {
    if (platform.isNative) return await storeToken(await platform.nativePushToken())
    if (!auth.currentUser || !messaging || !('Notification' in window) || Notification.permission !== 'granted') return
    await storeToken(await getToken(messaging, { vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY }))
  } catch (e) {
    console.warn('FCM token generation failed:', e)
  }
}

export function requestNotificationsFromGesture(): void {
  if (platform.isNative) { void saveFcmToken(); return }
  if (typeof window === 'undefined' || !('Notification' in window)) return
  if (Notification.permission !== 'default') return
  // Must be called synchronously inside the user's event handler.
  Notification.requestPermission()
    .then((p) => { if (p === 'granted') return saveFcmToken() })
    .catch(() => {})
}

// Native shells may refresh their token at any time.
platform.on((e) => {
  if (e.type === 'pushToken' && typeof e.token === 'string') storeToken(e.token).catch(() => {})
})
