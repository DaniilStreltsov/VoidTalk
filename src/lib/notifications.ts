/**
 * Browsers only show the notification prompt when it is requested directly
 * from a click or key press. Call this from such a handler, never on load or
 * after an await. When permission is granted it also saves this device's push
 * token, so incoming calls and messages can be delivered.
 */
import { doc, setDoc } from 'firebase/firestore'
import { getToken } from 'firebase/messaging'
import { auth, db, messaging } from '../firebase'

export async function saveFcmToken(): Promise<void> {
  const user = auth.currentUser
  if (!user || !messaging || !('Notification' in window) || Notification.permission !== 'granted') return
  try {
    const token = await getToken(messaging, { vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY })
    if (token) await setDoc(doc(db, 'users', user.uid), { fcmToken: token }, { merge: true })
  } catch (e) {
    console.warn('FCM token generation failed:', e)
  }
}

export function requestNotificationsFromGesture(): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return
  if (Notification.permission !== 'default') return
  // Must be called synchronously inside the user's event handler.
  Notification.requestPermission()
    .then((p) => { if (p === 'granted') return saveFcmToken() })
    .catch(() => {})
}
