/**
 * Platform layer: the one place that knows whether VoidTalk runs in a browser
 * or inside a native WebView shell (Android WebView, Windows WebView2,
 * macOS/iOS WKWebView).
 *
 * The web app never calls browser-only APIs for notifications, push, wake
 * locks or call UI directly. It calls `platform.*`, which uses the browser API
 * on the web and forwards to the native shell when one is present. A shell
 * therefore only needs to implement the small JSON bridge described below.
 *
 * ── Web → native ────────────────────────────────────────────────────────────
 * Messages are JSON objects `{ type, ...fields }`, delivered to whichever of
 * these exists:
 *   Android      window.VoidTalkNative.postMessage(jsonString)   (addJavascriptInterface)
 *   WebView2     window.chrome.webview.postMessage(object)
 *   WKWebView    window.webkit.messageHandlers.voidtalk.postMessage(object)
 *
 *   { type: 'hello', version }                     sent once at startup
 *   { type: 'notify', title, body, tag, data }     show a system notification
 *   { type: 'incomingCall', callId, name, photoURL, video }   ring with native UI
 *   { type: 'dismissCall', callId }                stop ringing (answered/ended elsewhere)
 *   { type: 'callActive', active, video }          keep the call alive (foreground
 *                                                  service, wake lock, audio focus)
 *   { type: 'speaker', on }                        route audio to speaker/earpiece
 *   { type: 'vibrate', pattern }
 *   { type: 'getPushToken' }                       reply with a 'pushToken' event
 *   { type: 'openExternal', url }
 *
 * ── Native → web ────────────────────────────────────────────────────────────
 * The shell calls `window.__voidtalk.receive({ type, ...fields })`
 * (WebView2 may instead use chrome.webview's 'message' event):
 *
 *   { type: 'pushToken', token }                   FCM token of the native app
 *   { type: 'callAction', callId, action: 'answer' | 'decline' | 'end' }
 *   { type: 'resume' }                             app came back to the foreground
 *
 * Shell requirements for calls: grant camera/microphone to the WebView
 * (Android: WebChromeClient.onPermissionRequest; WebView2: PermissionRequested),
 * allow media playback without a user gesture
 * (Android: setMediaPlaybackRequiresUserGesture(false)), and serve the app
 * over https (getUserMedia needs a secure context).
 */

export type PlatformKind = 'web' | 'android' | 'windows' | 'apple'

export interface NativeEvent {
  type: string
  [key: string]: unknown
}

type Listener = (event: NativeEvent) => void

declare global {
  interface Window {
    VoidTalkNative?: { postMessage(json: string): void }
    chrome?: any
    webkit?: any
    __voidtalk?: { receive(event: NativeEvent): void }
  }
}

const BRIDGE_VERSION = 1

function detect(): PlatformKind {
  if (typeof window === 'undefined') return 'web'
  if (window.VoidTalkNative?.postMessage) return 'android'
  if (window.chrome?.webview?.postMessage) return 'windows'
  if (window.webkit?.messageHandlers?.voidtalk) return 'apple'
  return 'web'
}

const kind = detect()
const listeners = new Set<Listener>()

function post(message: NativeEvent): boolean {
  try {
    if (kind === 'android') window.VoidTalkNative!.postMessage(JSON.stringify(message))
    else if (kind === 'windows') window.chrome.webview.postMessage(message)
    else if (kind === 'apple') window.webkit.messageHandlers.voidtalk.postMessage(message)
    else return false
    return true
  } catch (err) {
    console.warn('[platform] bridge message failed', err)
    return false
  }
}

function emit(event: NativeEvent) {
  if (!event || typeof event.type !== 'string') return
  listeners.forEach((l) => {
    try { l(event) } catch (err) { console.error('[platform] listener failed', err) }
  })
}

if (typeof window !== 'undefined') {
  window.__voidtalk = { receive: emit }
  if (kind === 'windows') window.chrome.webview.addEventListener?.('message', (e: any) => emit(e.data))
  if (kind !== 'web') post({ type: 'hello', version: BRIDGE_VERSION })
}

let wakeLock: any = null
async function holdWakeLock(on: boolean) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await (navigator as any).wakeLock.request('screen')
      wakeLock.addEventListener?.('release', () => { wakeLock = null })
    } else if (!on && wakeLock) {
      await wakeLock.release()
      wakeLock = null
    }
  } catch { /* battery saver or not visible: harmless */ }
}

export const platform = {
  kind,
  isNative: kind !== 'web',

  /** Subscribe to events from the native shell. Returns an unsubscribe function. */
  on(listener: Listener): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },

  /** Screen sharing needs getDisplayMedia, which mobile browsers and Android WebView lack. */
  canShareScreen(): boolean {
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    return !mobile && !!navigator.mediaDevices?.getDisplayMedia
  },

  /** Choosing the audio output device (HTMLMediaElement.setSinkId). */
  canSelectAudioOutput(): boolean {
    return kind === 'web' && typeof (HTMLMediaElement.prototype as any).setSinkId === 'function'
  },

  /** Speaker/earpiece switching only exists in native shells. */
  canSwitchSpeaker(): boolean {
    return kind === 'android' || kind === 'apple'
  },

  notify(opts: { title: string; body: string; tag?: string; icon?: string; data?: Record<string, string>; onClick?: () => void }) {
    if (post({ type: 'notify', title: opts.title, body: opts.body, tag: opts.tag, data: opts.data })) return
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    try {
      const n = new Notification(opts.title, { body: opts.body, tag: opts.tag, icon: opts.icon || '/assets/VoidTalk.png', requireInteraction: !!opts.tag })
      n.onclick = () => { window.focus(); opts.onClick?.(); n.close() }
    } catch { /* some mobile browsers only allow notifications from a service worker */ }
  },

  /** Native shells show their own full-screen incoming call UI (lock screen, heads-up). */
  showIncomingCall(info: { callId: string; name: string; photoURL?: string | null; video: boolean }): boolean {
    return post({ type: 'incomingCall', ...info })
  },

  dismissIncomingCall(callId: string) {
    post({ type: 'dismissCall', callId })
  },

  /** While a call runs: keep the screen/app awake and tell the shell to hold audio focus. */
  setCallActive(active: boolean, video = false) {
    if (!post({ type: 'callActive', active, video })) void holdWakeLock(active)
  },

  /** Re-acquire the wake lock after the tab becomes visible again (browsers drop it). */
  refreshWakeLock() {
    if (kind === 'web' && wakeLock === null) void holdWakeLock(true)
  },

  setSpeaker(on: boolean) {
    post({ type: 'speaker', on })
  },

  vibrate(pattern: number[] | number) {
    if (post({ type: 'vibrate', pattern: Array.isArray(pattern) ? pattern : [pattern] })) return
    try { navigator.vibrate?.(pattern) } catch { /* not supported */ }
  },

  /** Push token of the native app, or null on the web (the web uses Firebase Messaging). */
  nativePushToken(timeoutMs = 5000): Promise<string | null> {
    if (kind === 'web') return Promise.resolve(null)
    return new Promise((resolve) => {
      const timer = setTimeout(() => { off(); resolve(null) }, timeoutMs)
      const off = platform.on((e) => {
        if (e.type === 'pushToken') { clearTimeout(timer); off(); resolve(typeof e.token === 'string' ? e.token : null) }
      })
      post({ type: 'getPushToken' })
    })
  },

  openExternal(url: string) {
    if (!post({ type: 'openExternal', url })) window.open(url, '_blank', 'noopener,noreferrer')
  },
}
