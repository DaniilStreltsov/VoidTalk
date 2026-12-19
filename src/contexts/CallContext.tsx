/**
 * Calls: lifecycle and state for the UI.
 *
 * The media engine lives in lib/calls/session.ts (WebRTC mesh); signalling in
 * lib/calls/signaling.ts (Firestore, end-to-end encrypted). This provider
 * decides when a call rings, connects and ends, keeps the call document in
 * sync, writes the call-history message and exposes everything CallScreen needs.
 *
 * calls/{id} document:
 *   type 'call', chatId, isGroup, callType 'audio'|'video',
 *   callerId/Name/PhotoURL, calleeId (1:1), groupName (group),
 *   members[]  allowed participants, joined[]  currently in the call,
 *   status     ringing | connected | ended | declined | busy | missed | canceled,
 *   startedAt (ms), createdAt (ISO), answeredAt, endedAt, expireAt (TTL)
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  arrayRemove, arrayUnion, collection, doc, getDoc, onSnapshot, query, setDoc, Timestamp, updateDoc, where,
} from 'firebase/firestore'
import toast from 'react-hot-toast'
import { db } from '../firebase'
import { useAuth } from './AuthContext'
import { E2EError, ENCRYPTED_PLACEHOLDER, UNVERIFIED_PLACEHOLDER, useE2E } from './CryptoContext'
import { CallSession, type PeerConnectionState } from '../lib/calls/session'
import { firestoreSignaling } from '../lib/calls/signaling'
import { getIceServers } from '../lib/calls/iceServers'
import { platform } from '../lib/platform'
import { saveFcmToken } from '../lib/notifications'

export const MAX_GROUP_CALL = 8
const RING_TIMEOUT_MS = 45_000
const INCOMING_MAX_AGE_MS = 60_000
const LOST_PEER_MS = 15_000
const ENDED_SCREEN_MS = 1600
const TTL_MS = 24 * 3600 * 1000

export type CallPhase = 'idle' | 'ringing' | 'connecting' | 'connected' | 'ended'
export type CallType = 'audio' | 'video'

export interface ActiveCall {
  callId: string
  chatId: string
  isGroup: boolean
  callType: CallType
  type: 'incoming' | 'outgoing'
  callerName: string          // the other person (1:1) or the group name
  callerPhotoURL: string | null
  peerUid: string | null
  groupName?: string
  startedAt: number
}

export interface Participant {
  uid: string
  name: string
  photoURL: string | null
  isLocal: boolean
  stream: MediaStream | null
  mic: boolean
  cam: boolean
  screen: boolean
  speaking: boolean
  connection: PeerConnectionState
  relayed: boolean
}

export interface GroupCallInfo {
  callId: string
  chatId: string
  callType: CallType
  joined: string[]
  startedAt: number
  callerId: string
  callerName: string
  groupName: string
}

interface CallApi {
  callStatus: CallPhase
  callData: ActiveCall | null
  endReason: string | null
  isMinimized: boolean
  setIsMinimized(v: boolean): void
  callDuration: number
  formatDuration(seconds: number): string
  participants: Participant[]
  localPreview: MediaStream | null
  micOn: boolean
  camOn: boolean
  screenOn: boolean
  emojiKey: string[] | null
  activeGroupCalls: Record<string, GroupCallInfo>
  groupInvite: GroupCallInfo | null
  dismissGroupInvite(): void
  startCall(calleeId: string, calleeName: string, calleePhotoURL: string | null, callType?: CallType, chatId?: string | null): Promise<void>
  startGroupCall(members: Array<{ uid: string }>, groupName: string, chatId: string, callType?: CallType): Promise<void>
  joinGroupCall(callId: string, callType?: CallType): Promise<void>
  answerCall(withVideo?: boolean): Promise<void>
  endCall(): Promise<void>
  toggleMic(): void
  toggleCam(): Promise<void>
  flipCamera(): Promise<void>
  toggleScreen(): Promise<void>
  /** Kept for older components: members of the current group call. */
  groupCallMembers: Array<{ uid: string; name: string; photoURL: string | null }>
}

const CallContext = createContext<CallApi | null>(null)

export function useCall(): CallApi {
  const ctx = useContext(CallContext)
  if (!ctx) throw new Error('useCall must be used inside <CallProvider>')
  return ctx
}

const ringtone = typeof Audio !== 'undefined' ? new Audio('/ringtone.mp3') : null
if (ringtone) ringtone.loop = true

function playRing(on: boolean) {
  if (!ringtone) return
  if (on) ringtone.play().catch(() => { /* autoplay blocked until the first click */ })
  else { ringtone.pause(); ringtone.currentTime = 0 }
}

export const formatDuration = (seconds: number) => {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')
  const s = (seconds % 60).toString().padStart(2, '0')
  return h ? `${h}:${m}:${s}` : `${m}:${s}`
}

/**
 * Camera and microphone. Must be called synchronously from the click handler
 * (before any await): iOS Safari and WebViews only allow it during a user gesture.
 */
function getMedia(video: boolean, group: boolean): Promise<MediaStream> {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  const cam = group
    ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 }, facingMode: 'user' }
    : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' }
  if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new Error('Calls need a secure (https) connection.'))
  return navigator.mediaDevices.getUserMedia({ audio, video: video ? cam : false }).catch(async (err) => {
    if (!video) throw err
    const s = await navigator.mediaDevices.getUserMedia({ audio })
    toast('Camera unavailable — joined with audio only')
    return s
  })
}

function mediaError(err: any): string {
  const name = err?.name || ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Allow microphone access to make calls.'
  if (name === 'NotFoundError') return 'No microphone found.'
  if (name === 'NotReadableError') return 'Your microphone is being used by another app.'
  return err?.message || 'Could not start the call.'
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth() as any
  const uid: string | undefined = currentUser?.uid
  const e2e = useE2E()

  const [phase, setPhase] = useState<CallPhase>('idle')
  const [call, setCall] = useState<ActiveCall | null>(null)
  const [endReason, setEndReason] = useState<string | null>(null)
  const [isMinimized, setIsMinimized] = useState(false)
  const [connectedAt, setConnectedAt] = useState<number | null>(null)
  const [, setTick] = useState(0)
  const [version, setVersion] = useState(0)
  const [emoji, setEmoji] = useState<string[] | null>(null)
  const [profiles, setProfiles] = useState<Record<string, { name: string; photoURL: string | null }>>({})
  const [activeGroupCalls, setActiveGroupCalls] = useState<Record<string, GroupCallInfo>>({})
  const [groupInvite, setGroupInvite] = useState<GroupCallInfo | null>(null)

  const sessionRef = useRef<CallSession | null>(null)
  const callRef = useRef<ActiveCall | null>(null)
  const phaseRef = useRef<CallPhase>('idle')
  const connectedAtRef = useRef<number | null>(null)
  const lastStartRef = useRef(0)
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lostTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handledRef = useRef(new Set<string>())
  const endingRef = useRef(false)
  callRef.current = call
  phaseRef.current = phase
  connectedAtRef.current = connectedAt

  // ── Profiles of participants ──────────────────────────────────────────────
  const loadProfile = useCallback((who: string) => {
    setProfiles((prev) => {
      if (prev[who]) return prev
      getDoc(doc(db, 'users', who)).then((snap) => {
        const d: any = snap.data() || {}
        setProfiles((p) => ({ ...p, [who]: { name: d.displayName || d.username || 'User', photoURL: d.photoURL || null } }))
      }).catch(() => {})
      return { ...prev, [who]: { name: '…', photoURL: null } }
    })
  }, [])

  // ── Teardown ──────────────────────────────────────────────────────────────
  const clearTimers = () => {
    if (ringTimer.current) { clearTimeout(ringTimer.current); ringTimer.current = null }
    if (lostTimer.current) { clearTimeout(lostTimer.current); lostTimer.current = null }
  }

  const resetToIdle = useCallback(() => {
    setPhase('idle')
    setCall(null)
    setEndReason(null)
    setIsMinimized(false)
    setConnectedAt(null)
    setEmoji(null)
    endingRef.current = false
  }, [])

  /** Stop media and UI locally. `reason` is shown for a moment ("Line busy"...). */
  const finishLocally = useCallback(async (reason: string | null) => {
    endingRef.current = true
    clearTimers()
    playRing(false)
    const c = callRef.current
    if (c) platform.dismissIncomingCall(c.callId)
    platform.setCallActive(false)
    const s = sessionRef.current
    sessionRef.current = null
    if (s) await s.stop().catch(() => {})
    if (reason && c) {
      setEndReason(reason)
      setPhase('ended')
      setTimeout(resetToIdle, ENDED_SCREEN_MS)
    } else {
      resetToIdle()
    }
  }, [resetToIdle])

  /** "📞 Call · 3:12" entry in the chat (written by the caller, or the last to leave a group call). */
  const writeHistory = useCallback(async (c: ActiveCall, status: 'completed' | 'canceled', durationSec: number) => {
    if (!uid || !c.chatId) return
    try {
      await setDoc(doc(db, 'chats', c.chatId, 'messages', `call_${c.callId}`), {
        text: status,
        senderId: uid,
        systemType: 'call_ended',
        callType: c.callType,
        callStatus: status,
        callDurationSec: durationSec,
        isGroupCall: c.isGroup,
        timestamp: new Date(),
      })
      const chatRef = doc(db, 'chats', c.chatId)
      const chat: any = (await getDoc(chatRef)).data()
      if (!chat) return
      const label = c.isGroup
        ? (c.callType === 'video' ? '📹 Video chat' : '📞 Voice chat')
        : c.callType === 'video'
          ? (status === 'canceled' ? '📵 Missed video call' : '📹 Video call')
          : (status === 'canceled' ? '📵 Missed call' : '📞 Call')
      const unreadCounts = { ...(chat.unreadCounts || {}) }
      for (const p of chat.participants || []) if (p !== uid) unreadCounts[p] = (unreadCounts[p] || 0) + 1
      await updateDoc(chatRef, { lastMessage: label, lastSenderId: uid, updatedAt: new Date(), unreadCounts })
    } catch (e) {
      console.warn('[calls] could not write call history', e)
    }
  }, [uid])

  // ── Session (WebRTC) ──────────────────────────────────────────────────────
  const startSession = useCallback(async (c: ActiveCall, stream: MediaStream) => {
    if (!uid) throw new Error('Not signed in')
    const iceServers = await getIceServers()
    const ctxFor = (signalId: string, sender: string) => ({ chatId: `call:${c.callId}`, messageId: signalId, senderUid: sender, field: 'signal' })
    const signaling = firestoreSignaling(db, c.callId, uid, {
      seal: (peer, id, text) => e2e.seal({ type: 'direct', participants: [uid, peer] }, ctxFor(id, uid), text),
      open: async (peer, id, ct) => {
        if (!ct.startsWith('e3:')) return null // only authenticated v3 envelopes
        const r = await e2e.open({ type: 'direct', participants: [uid, peer] }, ctxFor(id, peer), ct)
        return r === ENCRYPTED_PLACEHOLDER || r === UNVERIFIED_PLACEHOLDER ? null : r
      },
    })
    const session = new CallSession({
      uid,
      signaling,
      iceServers,
      localStream: stream,
      maxVideoBitrate: c.isGroup ? 600_000 : 1_500_000,
      videoConstraints: c.isGroup
        ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      onChange: () => setVersion((v) => v + 1),
      onError: (msg, err) => toast.error(err instanceof E2EError ? err.message : msg),
    })
    sessionRef.current = session
    platform.setCallActive(true, c.callType === 'video')
    await session.start()
  }, [uid, e2e])

  // React to engine changes: connected state, lost peers, emoji key, names.
  useEffect(() => {
    const s = sessionRef.current
    const c = callRef.current
    if (!s || !c) return
    const remotes = s.remotes
    remotes.forEach((r) => loadProfile(r.uid))
    const anyConnected = remotes.some((r) => r.connection === 'connected')

    if (!c.isGroup) {
      if (anyConnected && phaseRef.current === 'connecting') {
        setPhase('connected')
        setConnectedAt(Date.now())
      }
      if (c.peerUid && anyConnected && !emoji) s.emojiFor(c.peerUid).then((e) => e && setEmoji(e)).catch(() => {})
      // The other side vanished (closed the tab, lost network): end after a grace period.
      const peerHere = remotes.some((r) => r.uid === c.peerUid)
      if (phaseRef.current === 'connected' && !peerHere && !lostTimer.current) {
        lostTimer.current = setTimeout(() => {
          lostTimer.current = null
          if (sessionRef.current && !sessionRef.current.remotes.some((r) => r.uid === c.peerUid)) void endCallRef.current('Call ended')
        }, LOST_PEER_MS)
      } else if (peerHere && lostTimer.current) {
        clearTimeout(lostTimer.current)
        lostTimer.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])

  // Call timer
  useEffect(() => {
    if (phase !== 'connected') return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [phase])

  // Browsers drop the wake lock when the tab is hidden; take it again on return.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && sessionRef.current) platform.refreshWakeLock() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  // ── Ending ────────────────────────────────────────────────────────────────
  const endCall = useCallback(async (remoteReason?: string) => {
    const c = callRef.current
    if (!c || endingRef.current || phaseRef.current === 'ended') return
    endingRef.current = true
    const ph = phaseRef.current
    const callDoc = doc(db, 'calls', c.callId)
    const duration = connectedAtRef.current ? Math.round((Date.now() - connectedAtRef.current) / 1000) : 0

    if (c.isGroup) {
      await finishLocally(null)
      try {
        await updateDoc(callDoc, { joined: arrayRemove(uid) })
        const after: any = (await getDoc(callDoc)).data()
        if (after && after.status === 'connected' && (after.joined || []).length === 0) {
          await updateDoc(callDoc, { status: 'ended', endedAt: Date.now() })
          await writeHistory(c, 'completed', Math.round((Date.now() - (after.startedAt || c.startedAt)) / 1000))
        }
      } catch (e) { console.warn('[calls] leaving group call', e) }
      return
    }

    // 1:1
    let status: string
    if (remoteReason) status = ''
    else if (ph === 'ringing') status = c.type === 'outgoing' ? 'canceled' : 'declined'
    else status = 'ended'
    if (status) updateDoc(callDoc, { status, endedAt: Date.now() }).catch(() => {})
    if (c.type === 'outgoing') void writeHistory(c, duration > 0 ? 'completed' : 'canceled', duration)
    await finishLocally(remoteReason || (ph === 'connected' || ph === 'connecting' ? 'Call ended' : null))
  }, [uid, finishLocally, writeHistory])
  const endCallRef = useRef(endCall)
  endCallRef.current = endCall

  // ── Incoming calls & group-call discovery ─────────────────────────────────
  useEffect(() => {
    if (!uid) return
    const unsub = onSnapshot(query(collection(db, 'calls'), where('members', 'array-contains', uid)), (snap) => {
      const groups: Record<string, GroupCallInfo> = {}
      snap.docs.forEach((d) => {
        const data: any = d.data()
        if (data.isGroup && data.status === 'connected' && Date.now() - (data.startedAt || 0) < 12 * 3600 * 1000 && (data.joined || []).length > 0) {
          groups[data.chatId] = {
            callId: d.id, chatId: data.chatId, callType: data.callType || 'audio', joined: data.joined || [],
            startedAt: data.startedAt || 0, callerId: data.callerId, callerName: data.callerName || 'Someone', groupName: data.groupName || 'Group',
          }
        }
      })
      setActiveGroupCalls(groups)

      snap.docChanges().forEach((change) => {
        const id = change.doc.id
        const data: any = change.doc.data()
        const current = callRef.current

        // Updates to the call we're in.
        if (current && current.callId === id) {
          if (change.type === 'removed') { void endCallRef.current('Call ended'); return }
          if (!current.isGroup) {
            // Answered on another of my devices: stop ringing here.
            if (current.type === 'incoming' && phaseRef.current === 'ringing' && data.status !== 'ringing') {
              void finishLocally(null)
              return
            }
            if (data.status === 'connected' && current.type === 'outgoing' && phaseRef.current === 'ringing') {
              if (ringTimer.current) { clearTimeout(ringTimer.current); ringTimer.current = null }
              playRing(false)
              setPhase('connecting')
            }
            const reasons: Record<string, string> = { declined: 'Call declined', busy: 'Line busy', ended: 'Call ended', canceled: 'Call canceled', missed: 'No answer' }
            if (reasons[data.status]) void endCallRef.current(reasons[data.status])
          } else if (data.status === 'ended') {
            void endCallRef.current('Call ended')
          }
          return
        }
        if (change.type === 'removed' || handledRef.current.has(id)) return

        // New incoming 1:1 call.
        if (!data.isGroup && data.calleeId === uid && data.status === 'ringing' && Date.now() - (data.startedAt || 0) < INCOMING_MAX_AGE_MS) {
          handledRef.current.add(id)
          if (callRef.current) {
            updateDoc(change.doc.ref, { status: 'busy' }).catch(() => {})
            return
          }
          const incoming: ActiveCall = {
            callId: id, chatId: data.chatId, isGroup: false, callType: data.callType || 'audio', type: 'incoming',
            callerName: data.callerName || 'Unknown', callerPhotoURL: data.callerPhotoURL || null,
            peerUid: data.callerId, startedAt: data.startedAt || Date.now(),
          }
          setCall(incoming)
          setPhase('ringing')
          setIsMinimized(false)
          playRing(true)
          platform.vibrate([400, 200, 400])
          void getIceServers()
          if (!platform.showIncomingCall({ callId: id, name: incoming.callerName, photoURL: incoming.callerPhotoURL, video: incoming.callType === 'video' }) && document.visibilityState === 'hidden') {
            platform.notify({ title: incoming.callType === 'video' ? 'Incoming video call' : 'Incoming call', body: `${incoming.callerName} is calling you`, tag: `call-${id}` })
          }
          // Stop ringing if the caller's client never updates the call.
          ringTimer.current = setTimeout(() => {
            if (callRef.current?.callId === id && phaseRef.current === 'ringing') void finishLocally(null)
          }, RING_TIMEOUT_MS + 5000)
          return
        }

        // A group call someone else just started: offer to join (no ringing, like Telegram).
        if (data.isGroup && data.status === 'connected' && data.callerId !== uid && Date.now() - (data.startedAt || 0) < INCOMING_MAX_AGE_MS) {
          handledRef.current.add(id)
          if (callRef.current) return
          const info = groups[data.chatId]
          if (info) {
            setGroupInvite(info)
            setTimeout(() => setGroupInvite((g) => (g?.callId === id ? null : g)), 30_000)
            if (document.visibilityState === 'hidden') {
              platform.notify({ title: data.callType === 'video' ? 'Video chat started' : 'Voice chat started', body: `${info.callerName} in ${info.groupName}`, tag: `group-call-${id}` })
            }
          }
        }
      })
    }, (err) => console.warn('[calls] listener failed', err))
    return () => unsub()
  }, [uid, finishLocally])

  // ── Starting, answering, joining ──────────────────────────────────────────
  const guardBusy = (): boolean => {
    if (callRef.current) { toast.error('You are already in a call.'); return true }
    if (Date.now() - lastStartRef.current < 2000) return true
    if (!e2e.ready) { toast.error('Unlock encryption first.'); return true }
    lastStartRef.current = Date.now()
    return false
  }

  const failStart = useCallback(async (err: any) => {
    console.error('[calls] could not start', err)
    toast.error(err instanceof E2EError ? err.message : mediaError(err))
    const c = callRef.current
    if (c && !c.isGroup) updateDoc(doc(db, 'calls', c.callId), { status: 'canceled', endedAt: Date.now() }).catch(() => {})
    if (c && c.isGroup) updateDoc(doc(db, 'calls', c.callId), { joined: arrayRemove(uid) }).catch(() => {})
    await finishLocally(null)
  }, [uid, finishLocally])

  const startCall = useCallback<CallApi['startCall']>(async (calleeId, calleeName, calleePhotoURL, callType = 'audio', chatId = null) => {
    if (!uid || !chatId || guardBusy()) return
    const media = getMedia(callType === 'video', false) // inside the click
    const callDoc = doc(collection(db, 'calls'))
    const c: ActiveCall = {
      callId: callDoc.id, chatId, isGroup: false, callType, type: 'outgoing',
      callerName: calleeName || 'Contact', callerPhotoURL: calleePhotoURL || null, peerUid: calleeId, startedAt: Date.now(),
    }
    setCall(c)
    callRef.current = c
    setPhase('ringing')
    setIsMinimized(false)
    loadProfile(calleeId)
    try {
      // The call is negotiated with both people's end-to-end keys: check them first.
      const trust = await e2e.peerTrust(calleeId)
      if (trust.state === 'no-keys') throw new E2EError(`${calleeName || 'This person'} hasn't set up secure encryption yet, so you can't call them.`, 'no-keys')
      if (trust.state === 'changed') throw new E2EError(`${calleeName || 'This person'}'s security key changed. Review it in the chat's encryption info before calling.`, 'changed')
      const stream = await media
      await setDoc(callDoc, {
        type: 'call', chatId, isGroup: false, callType,
        callerId: uid, callerName: currentUser.displayName || currentUser.username || 'User', callerPhotoURL: currentUser.photoURL || null,
        calleeId, members: [uid, calleeId], joined: [uid],
        status: 'ringing', startedAt: c.startedAt, createdAt: new Date().toISOString(),
        expireAt: Timestamp.fromMillis(Date.now() + TTL_MS),
      })
      if (callRef.current?.callId !== c.callId) {
        stream.getTracks().forEach((t) => t.stop())
        updateDoc(callDoc, { status: 'canceled', endedAt: Date.now() }).catch(() => {})
        return
      }
      playRing(true)
      await startSession(c, stream)
      ringTimer.current = setTimeout(() => {
        if (callRef.current?.callId === c.callId && phaseRef.current === 'ringing') {
          updateDoc(callDoc, { status: 'missed', endedAt: Date.now() }).catch(() => {})
          void writeHistory(c, 'canceled', 0)
          void finishLocally('No answer')
        }
      }, RING_TIMEOUT_MS)
    } catch (err) {
      media.then((s) => { if (!sessionRef.current) s.getTracks().forEach((t) => t.stop()) }).catch(() => {})
      await failStart(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, currentUser, startSession, finishLocally, writeHistory, failStart, loadProfile, e2e])

  const answerCall = useCallback<CallApi['answerCall']>(async (withVideo) => {
    const c = callRef.current
    if (!c || c.type !== 'incoming' || phaseRef.current !== 'ringing') return
    const video = withVideo ?? c.callType === 'video'
    const media = getMedia(video, false) // inside the click
    playRing(false)
    clearTimers()
    platform.dismissIncomingCall(c.callId)
    setPhase('connecting')
    try {
      const stream = await media
      await updateDoc(doc(db, 'calls', c.callId), { status: 'connected', answeredAt: Date.now(), joined: arrayUnion(uid) })
      await startSession(c, stream)
    } catch (err) {
      toast.error(err instanceof E2EError ? err.message : mediaError(err))
      updateDoc(doc(db, 'calls', c.callId), { status: 'declined', endedAt: Date.now() }).catch(() => {})
      await finishLocally(null)
    }
  }, [uid, startSession, finishLocally])

  const joinGroupCall = useCallback<CallApi['joinGroupCall']>(async (callId, callType) => {
    if (!uid) return
    const info = Object.values(activeGroupCalls).find((g) => g.callId === callId)
    if (!info || guardBusy()) return
    if (info.joined.length >= MAX_GROUP_CALL) { toast.error(`This call is full (${MAX_GROUP_CALL} people max).`); return }
    const type = callType || info.callType
    const media = getMedia(type === 'video', true) // inside the click
    const c: ActiveCall = {
      callId, chatId: info.chatId, isGroup: true, callType: type, type: 'incoming',
      callerName: info.groupName, callerPhotoURL: null, peerUid: null, groupName: info.groupName, startedAt: info.startedAt,
    }
    setGroupInvite(null)
    setCall(c)
    callRef.current = c
    setPhase('connecting')
    setIsMinimized(false)
    try {
      const stream = await media
      await updateDoc(doc(db, 'calls', callId), { joined: arrayUnion(uid) })
      await startSession(c, stream)
      setPhase('connected')
      setConnectedAt(Date.now())
    } catch (err) {
      await failStart(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, activeGroupCalls, startSession, failStart, e2e.ready])

  const startGroupCall = useCallback<CallApi['startGroupCall']>(async (members, groupName, chatId, callType = 'audio') => {
    if (!uid) return
    const existing = activeGroupCalls[chatId]
    if (existing) return joinGroupCall(existing.callId, callType)
    const memberIds = [...new Set(members.map((m) => m.uid))].slice(0, 50)
    if (memberIds.filter((m) => m !== uid).length === 0) { toast.error('No other members to call.'); return }
    if (guardBusy()) return
    const media = getMedia(callType === 'video', true) // inside the click
    const callDoc = doc(collection(db, 'calls'))
    const c: ActiveCall = {
      callId: callDoc.id, chatId, isGroup: true, callType, type: 'outgoing',
      callerName: groupName, callerPhotoURL: null, peerUid: null, groupName, startedAt: Date.now(),
    }
    setCall(c)
    callRef.current = c
    setPhase('connecting')
    setIsMinimized(false)
    try {
      const stream = await media
      await setDoc(callDoc, {
        type: 'call', chatId, isGroup: true, callType, groupName,
        callerId: uid, callerName: currentUser.displayName || currentUser.username || 'User', callerPhotoURL: currentUser.photoURL || null,
        members: memberIds.includes(uid) ? memberIds : [uid, ...memberIds], joined: [uid],
        status: 'connected', startedAt: c.startedAt, createdAt: new Date().toISOString(),
        expireAt: Timestamp.fromMillis(Date.now() + TTL_MS),
      })
      await startSession(c, stream)
      setPhase('connected')
      setConnectedAt(Date.now())
    } catch (err) {
      await failStart(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, currentUser, activeGroupCalls, joinGroupCall, startSession, failStart, e2e.ready])

  // Answer/decline from the native shell's call UI.
  useEffect(() => platform.on((ev) => {
    if (ev.type !== 'callAction' || ev.callId !== callRef.current?.callId) return
    if (ev.action === 'answer') void answerCall()
    else void endCallRef.current()
  }), [answerCall])

  // Native shells: register the app's push token so calls ring even when it's closed.
  useEffect(() => { if (uid && platform.isNative) void saveFcmToken() }, [uid])

  // Leave cleanly if the user signs out mid-call.
  useEffect(() => { if (!uid && callRef.current) void finishLocally(null) }, [uid, finishLocally])

  // ── Controls ──────────────────────────────────────────────────────────────
  const toggleMic = useCallback(() => {
    const s = sessionRef.current
    if (s) s.setMic(!s.localState.mic)
  }, [])
  const toggleCam = useCallback(async () => {
    const s = sessionRef.current
    if (!s) return
    try { await s.setCamera(!s.localState.cam) } catch (err) { toast.error(mediaError(err)) }
  }, [])
  const flipCamera = useCallback(async () => {
    try { await sessionRef.current?.flipCamera() } catch (err) { toast.error(mediaError(err)) }
  }, [])
  const toggleScreen = useCallback(async () => {
    const s = sessionRef.current
    if (!s) return
    try { await s.setScreenShare(!s.localState.screen) } catch (err: any) {
      if (err?.name !== 'NotAllowedError') toast.error('Could not share the screen.')
    }
  }, [])

  // ── Snapshot for the UI ───────────────────────────────────────────────────
  const session = sessionRef.current
  const local = session?.localState
  const preview = session?.previewTrack || null
  const localPreview = useMemo(() => (preview ? new MediaStream([preview]) : null), [preview])

  const participants: Participant[] = useMemo(() => {
    if (!session || !uid || !local) return []
    const me: Participant = {
      uid, name: currentUser?.displayName || 'You', photoURL: currentUser?.photoURL || null, isLocal: true,
      stream: localPreview, mic: local.mic, cam: local.cam || local.screen, screen: local.screen,
      speaking: local.speaking, connection: 'connected', relayed: false,
    }
    const others = session.remotes.map((r) => ({
      uid: r.uid, name: profiles[r.uid]?.name || '…', photoURL: profiles[r.uid]?.photoURL || null, isLocal: false,
      stream: r.stream, mic: r.mic, cam: r.cam, screen: r.screen, speaking: r.speaking, connection: r.connection, relayed: r.relayed,
    }))
    return [me, ...others]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, profiles, uid, localPreview])

  const callDuration = phase === 'connected' && connectedAt ? Math.floor((Date.now() - connectedAt) / 1000) : 0

  const value: CallApi = {
    callStatus: phase,
    callData: call,
    endReason,
    isMinimized,
    setIsMinimized,
    callDuration,
    formatDuration,
    participants,
    localPreview,
    micOn: local?.mic ?? true,
    camOn: !!(local?.cam || local?.screen),
    screenOn: !!local?.screen,
    emojiKey: emoji,
    activeGroupCalls,
    groupInvite,
    dismissGroupInvite: () => setGroupInvite(null),
    startCall,
    startGroupCall,
    joinGroupCall,
    answerCall,
    endCall: () => endCall(),
    toggleMic,
    toggleCam,
    flipCamera,
    toggleScreen,
    groupCallMembers: participants.map((p) => ({ uid: p.uid, name: p.name, photoURL: p.photoURL })),
  }

  return (
    <CallContext.Provider value={value}>
      {children}
      {/* Remote audio lives here, so it keeps playing while the call UI is minimized. */}
      <div aria-hidden className="hidden">
        {participants.filter((p) => !p.isLocal && p.stream).map((p) => <RemoteAudio key={p.uid} stream={p.stream!} />)}
      </div>
    </CallContext.Provider>
  )
}

function RemoteAudio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.srcObject = stream
    el.play().catch(() => {
      // Autoplay blocked (no gesture yet): start on the next tap anywhere.
      const resume = () => { el.play().catch(() => {}); window.removeEventListener('pointerdown', resume) }
      window.addEventListener('pointerdown', resume)
    })
  }, [stream])
  return <audio ref={ref} autoPlay playsInline />
}
