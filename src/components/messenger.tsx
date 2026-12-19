import React, { useState, useEffect, useCallback, useRef } from "react"
import { db, storage } from "../firebase"
import { collection, query, where, orderBy, onSnapshot, addDoc, serverTimestamp, doc, updateDoc, deleteDoc, arrayUnion, arrayRemove, getDocs, writeBatch, getDoc, runTransaction, setDoc } from "firebase/firestore"
import { ref, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage"
import { useAuth } from "../contexts/AuthContext"
import { useCall } from "../contexts/CallContext"
import { ChatSidebar } from "./chat-sidebar"
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar"
import { Phone, PhoneOff, Flag } from "lucide-react"
import { ChatHeader } from "./chat-header"
import { ChatMessages } from "./chat-messages"
import { ChatInput } from "./chat-input"
import { ChatEmpty } from "./chat-empty"
import { InfoPanel, type InfoMember } from "./info-panel"
import { PinBanner } from "./PinBanner"
import { cn } from "@/lib/utils"
import toast from "react-hot-toast"
import { useLanguage } from "../contexts/LanguageContext"
import { useE2E, ENCRYPTED_PLACEHOLDER, E2EError } from "../contexts/CryptoContext"
import { encryptAndUpload, loadFileBlob } from "../lib/encryptedFiles"
import { EncryptionGate } from "./EncryptionGate"
import { EncryptionInfoDialog, TrustBanner } from "./EncryptionInfo"
import { ConfirmHost, confirmDialog } from "./ConfirmDialog"
import { SelectionBar, ForwardDialog } from "./message-selection"
import { requestNotificationsFromGesture } from "../lib/notifications"
import { platform } from "../lib/platform"
import { formatListTime, formatLastSeen, isOnline, describeMessage } from "@/lib/chat-ui"

export function Messenger() {
  const { currentUser } = useAuth()
  const { lang, t } = useLanguage()
  const e2e = useE2E()
  const cryptoReady = e2e.ready
  const [showEncryptionInfo, setShowEncryptionInfo] = useState(false)

  /** Decrypt any ciphertext that belongs to a chat (DM or group). */
  const decryptForChat = useCallback(async (fbChat: any, ciphertext: string, ctx?: { messageId: string; senderUid: string; field: string }): Promise<string> => {
    if (!fbChat || !currentUser || !ciphertext) return ENCRYPTED_PLACEHOLDER
    // Legacy formats ignore the context; v3 ciphertexts are bound to it.
    return e2e.open(fbChat, { chatId: fbChat.id, messageId: '', senderUid: '', field: '', ...ctx }, ciphertext)
  }, [currentUser, e2e.open])
  const decryptForChatRef = useRef(decryptForChat)
  decryptForChatRef.current = decryptForChat

  /** Chat-list preview of a chat document (v3 previews are bound to their message). */
  const decryptPreview = useCallback((fbChat: any): Promise<string> =>
    decryptForChat(fbChat, fbChat.lastMessageCipher, fbChat.lastMessageId && fbChat.lastPreviewBy
      ? { messageId: fbChat.lastMessageId, senderUid: fbChat.lastPreviewBy, field: 'preview' }
      : undefined), [decryptForChat])
  const decryptPreviewRef = useRef(decryptPreview)
  decryptPreviewRef.current = decryptPreview
  const { isMinimized, callStatus, callData, answerCall, endCall, callDuration, formatDuration, setIsMinimized, startCall, startGroupCall } = useCall() as any
  const hasBanner = isMinimized && callStatus !== 'idle'

  const [fbChats, setFbChats] = useState<any[]>([])

  const renderCallBanner = () => {
    if (!hasBanner) return null;
    return (
      <div
        className="w-full h-14 bg-primary shrink-0 flex items-center shadow-lg transition-transform cursor-pointer"
        onClick={() => setIsMinimized(false)}
      >
        <div className="flex items-center justify-between w-full h-full px-4 text-white hover:bg-white/10 transition-colors">
          <div className="flex items-center gap-3 w-1/3">
            {callStatus === 'connected' ? <Phone className="w-5 h-5 text-white animate-pulse" /> : <div className="w-5 h-5" />}
            <Avatar className="w-8 h-8 border border-white/20">
              {callData?.callerPhotoURL && <AvatarImage src={callData.callerPhotoURL} className="object-cover" />}
              <AvatarFallback className="text-[10px] bg-purple-500/80 text-white font-bold">{(callData?.callerName || 'User').charAt(0).toUpperCase()}</AvatarFallback>
            </Avatar>
            <span className="font-semibold text-sm truncate">{callData?.callerName || 'Unknown'}</span>
          </div>

          <div className="font-mono text-sm font-bold w-1/3 text-center">
            {callStatus === 'ringing' ? (callData?.type === 'incoming' ? 'Ringing...' : 'Calling...') : callStatus === 'connecting' ? 'Connecting...' : callStatus === 'ended' ? 'Call ended' : formatDuration(callDuration)}
          </div>

          <div className="flex items-center justify-end gap-3 w-1/3">
            {callData?.type === 'incoming' && callStatus === 'ringing' && (
              <button
                onClick={(e) => { e.stopPropagation(); answerCall(); }}
                className="w-8 h-8 rounded-full bg-green-500 hover:bg-green-400 flex items-center justify-center transition-all shadow-md z-10"
              >
                <Phone className="w-4 h-4 text-white" fill="currentColor" />
              </button>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); endCall(); }}
              className="w-8 h-8 rounded-full bg-red-500 hover:bg-red-400 flex items-center justify-center transition-all shadow-md z-10"
            >
              <PhoneOff className="w-4 h-4 text-white" fill="currentColor" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  const [activeChatId, setActiveChatId] = useState<string | null>(null)
  const [globalMessages, setGlobalMessages] = useState<Record<string, any[]>>({})
  const [rawMessages, setRawMessages] = useState<Record<string, any[]>>({}) // ciphertext as-is from Firestore
  const [globalSearchQuery, setGlobalSearchQuery] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [searchMatchIndex, setSearchMatchIndex] = useState(0)
  const [pendingSearchHandoff, setPendingSearchHandoff] = useState(false)
  const [replyingTo, setReplyingTo] = useState<any>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [headerSearchSignal, setHeaderSearchSignal] = useState(0)
  const [activePinIndex, setActivePinIndex] = useState(0)
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(new Set())
  const [forwarding, setForwarding] = useState<any[] | null>(null)
  const [jumpTarget, setJumpTarget] = useState<string | null>(null)
  const [showReportModal, setShowReportModal] = useState(false)

  // Sidebar drag resizer state
  const [sidebarWidth, setSidebarWidth] = useState(340)
  const [isDraggingSidebar, setIsDraggingSidebar] = useState(false)

  // Global mouse listeners for sidebar dragging
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingSidebar) return
      let newWidth = e.clientX
      if (newWidth < 260) newWidth = 260
      if (newWidth > 500) newWidth = 500
      setSidebarWidth(newWidth)
    }
    const handleMouseUp = () => {
      setIsDraggingSidebar(false)
    }

    if (isDraggingSidebar) {
      document.addEventListener("mousemove", handleMouseMove)
      document.addEventListener("mouseup", handleMouseUp)
      document.body.style.userSelect = "none"
      document.body.style.cursor = "col-resize"
    } else {
      document.removeEventListener("mousemove", handleMouseMove)
      document.removeEventListener("mouseup", handleMouseUp)
      document.body.style.userSelect = ""
      document.body.style.cursor = ""
    }

    return () => {
      document.removeEventListener("mousemove", handleMouseMove)
      document.removeEventListener("mouseup", handleMouseUp)
      document.body.style.userSelect = ""
      document.body.style.cursor = ""
    }
  }, [isDraggingSidebar])

  const activeChatIdRef = useRef(activeChatId)
  useEffect(() => {
    activeChatIdRef.current = activeChatId
    setReplyingTo(null)
    setSelectedMsgIds(new Set())
  }, [activeChatId])

  // --- PRESENCE TRACKING ---
  const [presenceMap, setPresenceMap] = useState<Record<string, number>>({})
  // Live name / photo of everyone we chat with. Chat documents keep a copy of
  // the names from when the chat was created; that copy goes stale (and was
  // "User" when a brand-new account started the chat), so prefer this.
  const [profileMap, setProfileMap] = useState<Record<string, { name?: string; photoURL?: string; username?: string; bio?: string }>>({})
  const subscribedUids = useRef(new Set<string>())
  const profileMapRef = useRef<Record<string, { name?: string; photoURL?: string }>>({})
  profileMapRef.current = profileMap
  const presenceUnsubs = useRef<Record<string, () => void>>({})
  const [now, setNow] = useState(Date.now())

  // Force re-renders every minute to recalculate "last seen recently" vs "online"
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(interval)
  }, [])

  // 1. Fetch Chats
  useEffect(() => {
    if (!currentUser) return

    const q = query(
      collection(db, "chats"),
      where("participants", "array-contains", currentUser.uid)
    )

    const unsubscribe = onSnapshot(q, (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === "modified") {
          const data = change.doc.data()

          const isNotActiveChat = change.doc.id !== activeChatIdRef.current;
          const isAppHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

          if (data.lastSenderId && data.lastSenderId !== currentUser.uid && (isNotActiveChat || isAppHidden)) {
            // Respect Mute configuration
            if (data.mutedBy && data.mutedBy.includes(currentUser.uid)) return;

            const isGroup = data.type === 'group'
            const otherId = data.participants.find((id: string) => id !== currentUser.uid)
            const chatName = isGroup ? data.name : (profileMapRef.current[otherId]?.name || data.participantNames?.[otherId] || "User")

            const notify = (messageBody: string) => {
              // Native WebView shells show their own system notification.
              if (platform.isNative) {
                platform.notify({ title: chatName, body: messageBody, tag: change.doc.id, data: { chatId: change.doc.id } })
              }
              // System Notification
              else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                if ('serviceWorker' in navigator) {
                  // Use getRegistration instead of ready to prevent hanging forever in dev mode
                  navigator.serviceWorker.getRegistration().then(registration => {
                    if (registration) {
                      try {
                        registration.showNotification(chatName, {
                          body: messageBody,
                          icon: '/vite.svg',
                          tag: change.doc.id
                        });
                      } catch (e) {
                        new Notification(chatName, { body: messageBody, icon: '/vite.svg' });
                      }
                    } else {
                      new Notification(chatName, { body: messageBody, icon: '/vite.svg' });
                    }
                  }).catch(() => {
                    new Notification(chatName, { body: messageBody, icon: '/vite.svg' });
                  });
                } else {
                  new Notification(chatName, {
                    body: messageBody,
                    icon: '/vite.svg'
                  });
                }
              } else {
                // Fallback if permissions aren't granted
                toast.success(`${chatName}: ${messageBody}`, {
                  icon: '💬',
                });
              }
            }

            // Encrypted previews are decrypted locally before being shown.
            if (data.lastMessageEncrypted && data.lastMessageCipher) {
              decryptPreviewRef.current({ id: change.doc.id, ...data })
                .then(notify)
                .catch(() => notify(data.lastMessage || "New message"))
            } else {
              notify(data.lastMessage || "New message")
            }
          }
        }
      })

      const chatData: any[] = []
      snapshot.forEach((doc) => {
        chatData.push({ id: doc.id, ...doc.data() })
      })
      chatData.sort((a, b) => {
        const timeA = a.updatedAt?.toMillis?.() || (a.updatedAt?.seconds ? a.updatedAt.seconds * 1000 : Date.now());
        const timeB = b.updatedAt?.toMillis?.() || (b.updatedAt?.seconds ? b.updatedAt.seconds * 1000 : Date.now());
        return timeB - timeA;
      })
      setFbChats(chatData)
    })

    return unsubscribe
  }, [currentUser])

  // 1b. Presence Listeners for Participants
  useEffect(() => {
    if (!currentUser) return

    fbChats.forEach(chat => {
      // Everyone in direct chats and groups (names + photos); presence is
      // only shown for direct chats.
      (chat.participants || []).forEach((otherId: string) => {
        if (!otherId || otherId === currentUser.uid || subscribedUids.current.has(otherId)) return
        subscribedUids.current.add(otherId)

        const unsub = onSnapshot(doc(db, 'users', otherId), (docSnap) => {
          if (!docSnap.exists()) return
          const data = docSnap.data()
          if (data.lastSeen) {
            const lastSeenTime = new Date(data.lastSeen).getTime()
            setPresenceMap(prev => prev[otherId] === lastSeenTime ? prev : ({ ...prev, [otherId]: lastSeenTime }))
          }
          const name = data.displayName || data.username || data.phone || undefined
          const photoURL = data.photoURL || undefined
          const username = data.username || undefined
          const bio = typeof data.bio === "string" ? data.bio.slice(0, 140) : undefined
          setProfileMap(prev => {
            const p = prev[otherId]
            return (p?.name === name && p?.photoURL === photoURL && p?.username === username && p?.bio === bio)
              ? prev
              : ({ ...prev, [otherId]: { name, photoURL, username, bio } })
          })
        }, () => { /* profile not readable: keep the stored names */ })
        presenceUnsubs.current[otherId] = unsub
      })
    })

  }, [fbChats, currentUser])

  // Cleanup presence listeners on unmount
  useEffect(() => {
    return () => {
      Object.values(presenceUnsubs.current).forEach(unsub => unsub())
    }
  }, [])

  // 2. Fetch All Chat Messages globally for cross-chat search
  const messagesUnsubs = useRef<Record<string, () => void>>({})

  useEffect(() => {
    if (!currentUser) return

    fbChats.forEach(chat => {
      // If we are not already listening to this chat's messages
      if (!messagesUnsubs.current[chat.id]) {
        const messagesRef = collection(db, "chats", chat.id, "messages")
        const q = query(messagesRef, orderBy("timestamp", "asc"))

        const unsub = onSnapshot(q, (snapshot) => {
          // Store raw (possibly encrypted) messages — decryption happens in a
          // separate effect so it can always wait for cryptoReady === true.
          const rawMsgs: any[] = []
          snapshot.forEach((doc) => {
            const data = doc.data()
            rawMsgs.push({
              id: doc.id,
              senderId: data.senderId === currentUser.uid ? "me" : data.senderId,
              realSenderId: data.senderId,
              senderName: data.senderName,
              senderPhotoURL: data.senderPhotoURL || null,
              text: data.text,           // ← may be ciphertext
              encrypted: data.encrypted || false,
              v: data.v || 0,            // 3 = sealed envelope (text, file, reply, forward)
              timestamp: data.timestamp ? (data.timestamp.toDate ? data.timestamp.toDate() : new Date()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              rawDate: data.timestamp ? (data.timestamp.toDate ? data.timestamp.toDate() : new Date()) : new Date(),
              status: "read",
              fileUrl: data.fileUrl,
              fileType: data.fileType,
              fileName: data.fileName,
              waveform: data.waveform,
              replyTo: data.replyTo,
              forwardedFrom: data.forwardedFrom,
              forwarded: data.forwarded || false,
              edited: data.edited || false,
              systemType: data.systemType,
              callType: data.callType,
              callStatus: data.callStatus,
              callDurationSec: data.callDurationSec,
              // Keep a reference to the parent chat for decryption context
              _chatId: chat.id,
            })
          })

          setRawMessages(prev => ({ ...prev, [chat.id]: rawMsgs }))
        })

        messagesUnsubs.current[chat.id] = unsub
      }
    })
  }, [fbChats, currentUser])

  // Decryption effect — runs whenever raw messages change OR crypto becomes ready.
  //  • Successful decryptions are memoised by ciphertext (each ciphertext has a
  //    random IV, so it is unique), so a new message only decrypts that message
  //    instead of re-decrypting every message of every chat.
  //  • A run counter drops results of stale runs: before this, an older, slower
  //    run could finish last and overwrite the newer state right after sending.
  const decryptedCache = useRef<Map<string, any>>(new Map())
  const decryptRunId = useRef(0)
  const [chatPreviews, setChatPreviews] = useState<Record<string, string>>({})

  useEffect(() => {
    decryptedCache.current.clear()
  }, [currentUser?.uid])

  useEffect(() => {
    const runId = ++decryptRunId.current
    const failed = (s: string) => s === ENCRYPTED_PLACEHOLDER || s.startsWith('⚠️')

    const cachedOrNull = (key: string) => decryptedCache.current.get(key) ?? null
    const decryptCached = async (fbChat: any, cipher: string): Promise<string> => {
      const hit = cachedOrNull(cipher)
      if (hit !== null) return hit
      const plain = await decryptForChat(fbChat, cipher)
      if (!failed(plain)) decryptedCache.current.set(cipher, plain)
      return plain
    }
    const previewCached = async (c: any): Promise<string> => {
      const key = `preview|${c.lastMessageId || ''}|${c.lastMessageCipher}`
      const hit = cachedOrNull(key)
      if (hit !== null) return hit
      const plain = await decryptPreview(c)
      if (!failed(plain)) decryptedCache.current.set(key, plain)
      return plain
    }

    // v3: one sealed JSON envelope holds the text, attachment (URL, key, name,
    // type, waveform), reply quote and forward source.
    const envelopeKey = (msg: any) => `env|${msg._chatId}|${msg.id}|${msg.text}`
    const fromEnvelope = (env: any) => ({
      text: env.t || '',
      ...(env.f ? { fileUrl: env.f.url, fileName: env.f.name, fileType: env.f.type, waveform: env.f.wf, fileEnc: env.f } : {}),
      ...(env.r ? { replyTo: env.r } : {}),
      ...(env.fw ? { forwardedFrom: env.fw, forwarded: true } : {}),
    })
    const openEnvelope = async (fbChat: any, msg: any) => {
      const key = envelopeKey(msg)
      const hit = cachedOrNull(key)
      if (hit) return hit
      const plain = await decryptForChat(fbChat, msg.text, { messageId: msg.id, senderUid: msg.realSenderId, field: 'body' })
      if (failed(plain)) return { text: plain }
      try {
        const fields = fromEnvelope(JSON.parse(plain))
        decryptedCache.current.set(key, fields)
        return fields
      } catch { return { text: ENCRYPTED_PLACEHOLDER } }
    }

    if (!cryptoReady || !currentUser) {
      // Keys not loaded yet: never show raw ciphertext.
      const placeholder = (msg: any) => msg.v === 3
        ? { ...msg, ...(cachedOrNull(envelopeKey(msg)) ?? { text: '🔒 Decrypting…' }) }
        : {
          ...msg,
          text: msg.encrypted ? (cachedOrNull(msg.text) ?? '🔒 Decrypting…') : msg.text,
          replyTo: msg.replyTo?.encrypted ? { ...msg.replyTo, text: cachedOrNull(msg.replyTo.text) ?? '🔒' } : msg.replyTo,
        }
      const result: Record<string, any[]> = {}
      for (const [chatId, msgs] of Object.entries(rawMessages)) result[chatId] = msgs.map(placeholder)
      setGlobalMessages(result)
      return
    }

    const decryptAll = async () => {
      const result: Record<string, any[]> = {}
      const previews: Record<string, string> = {}

      await Promise.all([
        ...Object.entries(rawMessages).map(async ([chatId, msgs]) => {
          const fbChat = fbChats.find(c => c.id === chatId)
          if (!fbChat) { result[chatId] = msgs; return }

          result[chatId] = await Promise.all(msgs.map(async (msg) => {
            if (msg.v === 3 && msg.text) return { ...msg, ...(await openEnvelope(fbChat, msg)) }
            let out = msg
            if (msg.encrypted && msg.text) {
              out = { ...out, text: await decryptCached(fbChat, msg.text) }
            }
            if (msg.replyTo?.encrypted && msg.replyTo.text) {
              out = { ...out, replyTo: { ...msg.replyTo, text: await decryptCached(fbChat, msg.replyTo.text), encrypted: false } }
            }
            return out
          }))
        }),
        // Sidebar previews for chats whose lastMessage is encrypted
        ...fbChats
          .filter(c => c.lastMessageEncrypted && c.lastMessageCipher)
          .map(async (c) => { previews[c.id] = await previewCached(c) }),
      ])

      if (runId !== decryptRunId.current) return // a newer run superseded us
      setGlobalMessages(result)
      setChatPreviews(previews)
    }

    decryptAll()
  }, [rawMessages, cryptoReady, fbChats, currentUser, decryptForChat, decryptPreview])

  // Cleanup message listeners on unmount
  useEffect(() => {
    return () => {
      Object.values(messagesUnsubs.current).forEach(unsub => unsub())
    }
  }, [])

  // Sidebar preview text. Encrypted chats store only ciphertext on the chat
  // document, so the readable preview is produced on this device.
  const getPreview = (fbChat: any): string => {
    const stored: string = fbChat.lastMessage || "Started a chat"
    const isEncryptedPreview = fbChat.lastMessageEncrypted || stored === ENCRYPTED_PLACEHOLDER
    if (!isEncryptedPreview) return stored

    const fromCipher = chatPreviews[fbChat.id]
    if (fromCipher && fromCipher !== ENCRYPTED_PLACEHOLDER) return fromCipher

    // Fallback (chats written by older app versions without lastMessageCipher):
    // use the newest decrypted text message we already have for this chat.
    const msgs = globalMessages[fbChat.id] || []
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.systemType) continue
      if (m.fileUrl) return m.fileType?.startsWith('audio/') ? '🎤 Voice Message' : `📎 ${m.fileName || 'File'}`
      if (m.text && m.text !== ENCRYPTED_PLACEHOLDER && !m.text.startsWith('🔒')) return m.text
      break
    }
    return stored
  }

  // Helper to map Firestore chat to Design System 'Chat' interface
  const mapChatToDesignType = (fbChat) => {
    const isGroup = fbChat.type === 'group'
    const otherId = fbChat.participants.find(id => id !== currentUser.uid)
    const nameOf = (uid: string) => profileMap[uid]?.name || fbChat.participantNames?.[uid] || "User"
    const photoOf = (uid: string) => profileMap[uid]?.photoURL || fbChat.participantPhotos?.[uid] || undefined
    const chatName = isGroup ? (fbChat.name || "Group") : nameOf(otherId)

    const lastSeenMs = otherId ? presenceMap[otherId] : undefined
    const online = isOnline(lastSeenMs, now)
    const userStatus = online ? "online" : formatLastSeen(lastSeenMs, lang, now)
    const lastTime = formatListTime(fbChat.updatedAt || fbChat.createdAt, lang, new Date(now))

    let lastSenderName: string | undefined
    if (isGroup && fbChat.lastSenderId) {
      lastSenderName = fbChat.lastSenderId === currentUser.uid
        ? (lang === 'RU' ? 'Вы' : 'You')
        : (profileMap[fbChat.lastSenderId]?.name || fbChat.participantNames?.[fbChat.lastSenderId] || '').split(' ')[0] || undefined
    }

    return {
      id: fbChat.id,
      type: fbChat.type || 'direct',
      user: {
        id: otherId || "group",
        name: chatName,
        avatar: chatName.substring(0, 2).toUpperCase(),
        photoURL: isGroup ? (fbChat.photoURL || undefined) : photoOf(otherId),
        status: userStatus,
        lastSeenMs,
        username: isGroup ? undefined : profileMap[otherId]?.username,
        bio: isGroup ? undefined : profileMap[otherId]?.bio,
      },
      lastMessage: getPreview(fbChat),
      lastMessageTime: lastTime,
      lastSenderName,
      lastFromMe: fbChat.lastSenderId === currentUser.uid,
      admins: fbChat.admins || [],
      members: (fbChat.participants || []).map((uid: string) => ({
        uid,
        name: uid === currentUser.uid ? (currentUser.displayName || currentUser.username || "You") : nameOf(uid),
        photoURL: (uid === currentUser.uid ? currentUser.photoURL : photoOf(uid)) || "",
        lastSeenMs: uid === currentUser.uid ? Date.now() : presenceMap[uid],
        username: uid === currentUser.uid ? currentUser.username : profileMap[uid]?.username,
      })),
      unreadCount: fbChat.unreadCounts?.[currentUser.uid] || 0,
      pinned: false,
      muted: fbChat.mutedBy?.includes(currentUser.uid) || false,
      typing: false,
      // Show the sender's current name in group messages
      messages: (globalMessages[fbChat.id] || []).map((m: any) => {
        const live = m.senderId !== 'me' && m.realSenderId ? profileMap[m.realSenderId]?.name : undefined
        return live && live !== m.senderName ? { ...m, senderName: live } : m
      })
    }
  }

  const designChats = fbChats.map(mapChatToDesignType)
  const activeChat = designChats.find(c => c.id === activeChatId)

  // Clear unread count when chat is active
  useEffect(() => {
    if (!activeChatId || !currentUser) return

    const clearUnread = () => {
      // Don't clear unread counts if the user isn't actually looking at the app
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

      const chatDoc = fbChats.find(c => c.id === activeChatId)
      if (chatDoc) {
        const currentUnread = chatDoc.unreadCounts?.[currentUser.uid]
        const isLegacyUnread = currentUnread === undefined && chatDoc.lastSenderId && chatDoc.lastSenderId !== currentUser.uid
        if ((currentUnread && currentUnread > 0) || isLegacyUnread) {
          updateDoc(doc(db, "chats", activeChatId), {
            [`unreadCounts.${currentUser.uid}`]: 0
          }).catch(console.error)
        }
      }
    }

    clearUnread()

    document.addEventListener('visibilitychange', clearUnread)
    return () => document.removeEventListener('visibilitychange', clearUnread)
  }, [activeChatId, currentUser, fbChats])

  // 3. Send Message Action
  // One code path for typing, voice notes and forwarding: everything that
  // carries text is encrypted for the *target* chat before it leaves the device.
  const sendToChat = useCallback(async (chatId: string, text: string, opts: {
    file?: File | null
    waveform?: number[]
    reply?: any
    /** Forwarding a pre-v3 (unencrypted) upload: reuse its URL. */
    existingFile?: { fileUrl: string; fileName?: string; fileType?: string }
    forwardedFrom?: string
    quiet?: boolean
  } = {}): Promise<boolean> => {
    const { file, waveform, reply, existingFile, forwardedFrom, quiet } = opts
    if (!chatId || (!text.trim() && !file && !existingFile)) return false

    requestNotificationsFromGesture()

    if (!cryptoReady) {
      toast.error("Encryption is still initializing. Please wait a moment.")
      return false
    }
    const targetChat = fbChats.find(c => c.id === chatId)
    if (!targetChat) return false

    // The id is chosen up front: every ciphertext is bound to its message id.
    const msgRef = doc(collection(db, "chats", chatId, "messages"))
    let uploadedUrl: string | null = null
    try {
      // ── Envelope: everything about the message except who sent it and when ──
      const body = text.trim()
      const env: Record<string, any> = {}
      if (body) env.t = body
      if (file) {
        const meta = await encryptAndUpload(file, chatId)
        uploadedUrl = meta.url
        env.f = { ...meta, ...(waveform ? { wf: waveform } : {}) }
      } else if (existingFile) {
        env.f = { url: existingFile.fileUrl, name: existingFile.fileName, type: existingFile.fileType, ...(waveform ? { wf: waveform } : {}) }
      }
      if (reply) {
        env.r = {
          messageId: reply.id,
          senderId: reply.senderId === 'me' ? currentUser.uid : (reply.realSenderId || reply.senderId),
          senderName: reply.senderId === 'me' ? (currentUser.displayName || currentUser.username) : (reply.senderName || "User"),
          text: describeMessage(reply),
        }
      }
      if (forwardedFrom) env.fw = forwardedFrom

      const ctx = { chatId, messageId: msgRef.id, senderUid: currentUser.uid }
      const cipher = await e2e.seal(targetChat, { ...ctx, field: 'body' }, JSON.stringify(env))
      const preview = describeMessage({ text: body, fileUrl: env.f?.url, fileType: env.f?.type, fileName: env.f?.name })
      const previewCipher = await e2e.seal(targetChat, { ...ctx, field: 'preview' }, preview)

      await setDoc(msgRef, {
        v: 3,
        text: cipher,
        encrypted: true,
        senderId: currentUser.uid,
        senderName: currentUser.displayName || currentUser.username || currentUser.phoneNumber || "User",
        senderPhotoURL: currentUser.photoURL || null,
        timestamp: serverTimestamp(),
      })

      // Chat-list preview: only ciphertext on the shared chat document.
      const chatRef = doc(db, "chats", chatId)
      const freshChatSnap = await getDoc(chatRef)
      const freshChatData = freshChatSnap.exists() ? freshChatSnap.data() : null
      const newUnreadCounts = { ...(freshChatData?.unreadCounts || {}) }
      freshChatData?.participants?.forEach((p: string) => {
        if (p !== currentUser.uid) newUnreadCounts[p] = (newUnreadCounts[p] || 0) + 1
      })

      await updateDoc(chatRef, {
        lastMessage: ENCRYPTED_PLACEHOLDER, // shown only by old app versions
        lastMessageEncrypted: true,
        lastMessageCipher: previewCipher,
        lastMessageId: msgRef.id,
        lastPreviewBy: currentUser.uid,
        lastSenderId: currentUser.uid,
        updatedAt: serverTimestamp(),
        unreadCounts: newUnreadCounts
      })
      return true
    } catch (err) {
      if (uploadedUrl) deleteObject(ref(storage, uploadedUrl)).catch(() => { })
      if (err instanceof E2EError) {
        toast.error(err.message, { duration: 6000 })
        if (err.code === 'changed' || err.code === 'bad-signature') setShowEncryptionInfo(true)
        return false // never fall back to plaintext
      }
      console.error(err)
      if (!quiet) toast.error("Failed to send message")
      return false
    }
  }, [currentUser, cryptoReady, e2e.seal, fbChats])

  const handleSend = useCallback(async (text: string, file?: File | null, waveform?: number[]) => {
    if (!activeChatId) return
    const reply = replyingTo
    setReplyingTo(null)
    const ok = await sendToChat(activeChatId, text, { file, waveform, reply })
    if (!ok && reply) setReplyingTo(reply)
  }, [activeChatId, replyingTo, sendToChat])

  const handleDeleteMessages = useCallback(async (msgs: any[]) => {
    if (!activeChatId || msgs.length === 0) return
    const ok = await confirmDialog({
      title: msgs.length === 1 ? "Delete message?" : `Delete ${msgs.length} messages?`,
      description: "They will be deleted for everyone in this chat. This cannot be undone.",
      confirmText: "Delete",
      destructive: true,
    })
    if (!ok) return
    const chatId = activeChatId
    try {
      for (let i = 0; i < msgs.length; i += 450) {
        const batch = writeBatch(db)
        msgs.slice(i, i + 450).forEach(m => batch.delete(doc(db, "chats", chatId, "messages", m.id)))
        await batch.commit()
      }
      // Encrypted uploads belong to one message. Pre-v3 forwarded copies share
      // the original upload, so only originals delete those.
      for (const m of msgs) {
        const owns = m.fileEnc ? !!m.fileEnc.key : !m.forwarded
        if (m.fileUrl && owns) await deleteObject(ref(storage, m.fileUrl)).catch(() => { })
      }
      setSelectedMsgIds(new Set())

      // If the newest message went away, point the chat-list preview at the
      // newest one that's left: its description is sealed again for the chat.
      const deleted = new Set(msgs.map(m => m.id))
      const shown = globalMessages[chatId] || []
      if (shown.length && deleted.has(shown[shown.length - 1].id)) {
        const rest = shown.filter(m => !deleted.has(m.id) && !m.systemType)
        const last = rest[rest.length - 1]
        const chat = fbChats.find(c => c.id === chatId)
        let update: Record<string, any> = { lastMessage: "", lastMessageEncrypted: false, lastMessageCipher: null, lastMessageId: null, lastPreviewBy: null }
        if (last && chat && !describeMessage(last).startsWith('🔒')) {
          try {
            const previewCipher = await e2e.seal(chat, { chatId, messageId: last.id, senderUid: currentUser.uid, field: 'preview' }, describeMessage(last))
            update = {
              lastMessage: ENCRYPTED_PLACEHOLDER, lastMessageEncrypted: true, lastMessageCipher: previewCipher,
              lastMessageId: last.id, lastPreviewBy: currentUser.uid, lastSenderId: last.realSenderId || null,
            }
          } catch { /* fall back to an empty preview */ }
        }
        await updateDoc(doc(db, "chats", chatId), update).catch(() => { })
      }
    } catch (err) {
      console.error(err)
      toast.error("Failed to delete")
    }
  }, [activeChatId, globalMessages, fbChats, currentUser, e2e.seal])

  const handleCopyMessages = useCallback(async (msgs: any[]) => {
    const text = msgs.length === 1
      ? describeMessage(msgs[0])
      : msgs.map(m => `${m.senderId === 'me' ? (currentUser.displayName || 'Me') : (m.senderName || 'User')}, [${m.timestamp}]\n${describeMessage(m)}`).join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('copied'), { duration: 1200 })
      setSelectedMsgIds(new Set())
    } catch { toast.error("Clipboard is not available") }
  }, [currentUser, t])

  const handleToggleMuteChat = useCallback(async (chatId: string, mute: boolean) => {
    if (!currentUser) return
    try {
      await updateDoc(doc(db, "chats", chatId), { mutedBy: mute ? arrayUnion(currentUser.uid) : arrayRemove(currentUser.uid) })
    } catch (err) {
      console.error(err)
      toast.error("Failed to update notifications")
    }
  }, [currentUser])

  const handleToggleMute = useCallback(async () => {
    if (!activeChatId) return
    const isCurrentlyMuted = !!fbChats.find(c => c.id === activeChatId)?.mutedBy?.includes(currentUser.uid)
    await handleToggleMuteChat(activeChatId, !isCurrentlyMuted)
    toast.success(isCurrentlyMuted ? "Notifications unmuted" : "Notifications muted")
  }, [activeChatId, fbChats, currentUser, handleToggleMuteChat])

  const handleForwardTo = useCallback(async (targetChatId: string) => {
    const msgs = forwarding || []
    setForwarding(null)
    setSelectedMsgIds(new Set())
    if (msgs.length === 0) return
    let sent = 0
    for (const m of msgs) {
      const original = m.forwardedFrom || (m.senderId === 'me'
        ? (currentUser.displayName || currentUser.username || 'User')
        : (m.senderName || 'User'))
      const text = typeof m.text === 'string' && !m.text.startsWith('🔒') && !m.text.startsWith('⚠️') ? m.text : ''
      // Encrypted attachments are decrypted and encrypted again with a new
      // key for the target chat (its members can't read this chat's files).
      let file: File | undefined
      if (m.fileEnc?.key) {
        try {
          const blob = await loadFileBlob(m.fileEnc)
          file = new File([blob], m.fileName || 'file', { type: m.fileType || blob.type })
        } catch { continue }
      }
      const ok = await sendToChat(targetChatId, text, {
        file,
        existingFile: !file && m.fileUrl ? { fileUrl: m.fileUrl, fileName: m.fileName, fileType: m.fileType } : undefined,
        waveform: m.waveform,
        forwardedFrom: original,
        quiet: true,
      })
      if (ok) sent++
    }
    if (sent === msgs.length) toast.success(sent === 1 ? "Message forwarded" : `${sent} messages forwarded`)
    else toast.error(`Forwarded ${sent} of ${msgs.length} messages`)
    setActiveChatId(targetChatId)
  }, [forwarding, currentUser, sendToChat])

  // Pins store only the message id; their text comes from the decrypted message.
  const withPinText = (pins: any[]) => {
    const msgs = (activeChatId && globalMessages[activeChatId]) || []
    return pins.map((p: any) => {
      const m = msgs.find((x: any) => x.id === p.messageId)
      const text = m
        ? (m.text || (m.fileUrl ? (m.fileType?.startsWith('audio/') ? '🎤 Voice Message' : `📎 ${m.fileName || 'File'}`) : ''))
        : (p.text || 'Message')
      return { ...p, text }
    })
  }

  const handlePinMessage = useCallback(async (messageId: string, text: string, scope: 'everyone' | 'me') => {
    if (!activeChatId || !currentUser) return
    try {
      const pinEntry = {
        id: `${messageId}_${scope === 'me' ? currentUser.uid : 'global'}`,
        messageId,
        // SECURITY: the pinned text is NOT stored on the (shared, unencrypted)
        // chat document. It is looked up from the decrypted message instead.
        text: '',
        senderName: currentUser.displayName || currentUser.username || 'You',
        pinnedAt: Date.now(),
        onlyForMe: scope === 'me' ? currentUser.uid : false
      }
      await updateDoc(doc(db, "chats", activeChatId), { pinnedMessages: arrayUnion(pinEntry) })
      toast.success(scope === 'everyone' ? "Pinned for everyone 📌" : "Pinned for you only 🔒")
    } catch (err) {
      console.error(err)
      toast.error("Failed to pin message")
    }
  }, [activeChatId, currentUser])

  const handleUnpinMessage = useCallback(async (pinId: string) => {
    if (!activeChatId) return
    try {
      // Find the entry to remove
      const chatSnap = fbChats.find(c => c.id === activeChatId)
      if (!chatSnap) return
      const existing = (chatSnap.pinnedMessages || []).find((p: any) => p.id === pinId)
      if (!existing) return
      await updateDoc(doc(db, "chats", activeChatId), { pinnedMessages: arrayRemove(existing) })
      setActivePinIndex(0)
    } catch (err) {
      console.error(err)
      toast.error("Failed to unpin")
    }
  }, [activeChatId, fbChats])

  const handleClearChatHistory = useCallback(async (chatId: string, skipConfirm = false) => {
    if (!chatId) return
    if (!skipConfirm && !(await confirmDialog({ title: "Clear chat history?", description: "All messages in this chat will be deleted for everyone. This cannot be undone.", confirmText: "Clear", destructive: true }))) return
    try {
      const snap = await getDocs(collection(db, "chats", chatId, "messages"))
      for (let i = 0; i < snap.docs.length; i += 450) {
        const batch = writeBatch(db)
        snap.docs.slice(i, i + 450).forEach(d => batch.delete(d.ref))
        await batch.commit()
      }
      await updateDoc(doc(db, "chats", chatId), { lastMessage: "", lastMessageEncrypted: false, lastMessageCipher: null, lastMessageId: null, lastPreviewBy: null, pinnedMessages: [] }).catch(() => { })
      if (!skipConfirm) toast.success("Chat history cleared")
    } catch (err) {
      console.error(err)
      toast.error("Failed to clear history")
    }
  }, [])

  const handleBlockUser = useCallback(async () => {
    if (!activeChat || !currentUser) return
    const isAlreadyBlocked = currentUser.blockedUsers?.includes(activeChat.user.id)
    try {
      if (isAlreadyBlocked) {
        await updateDoc(doc(db, "users", currentUser.uid), { blockedUsers: arrayRemove(activeChat.user.id) })
        toast.success(`${activeChat.user.name} unblocked ✅`)
      } else {
        await updateDoc(doc(db, "users", currentUser.uid), { blockedUsers: arrayUnion(activeChat.user.id) })
        toast.success(`${activeChat.user.name} blocked 🚫`)
      }
    } catch (err) {
      console.error(err)
      toast.error("Failed to update block status")
    }
  }, [activeChat, currentUser])

  const handleStarMessage = useCallback(async (message: any, starred: boolean) => {
    if (!currentUser || !activeChatId) return
    const fbChat = fbChats.find(c => c.id === activeChatId)
    const chatName = fbChat?.name || (fbChat?.participantNames ? Object.values(fbChat.participantNames).find((n: any) => n !== (currentUser.displayName || currentUser.username)) : 'Chat') as string
    const entry = {
      messageId: message.id,
      chatId: activeChatId,
      chatName: chatName || 'Chat',
      text: message.text || '',
      fileType: message.fileType || null,
      timestamp: message.timestamp || ''
    }
    try {
      // SECURITY: starred messages contain decrypted text, so the list is
      // sealed with the owner's personal key from the encryption vault.
      const starredRef = doc(db, "users", currentUser.uid, "private", "starred")
      await runTransaction(db, async (tx) => {
        const data = (await tx.get(starredRef)).data()
        let list: any[] = data?.data ? await e2e.openPersonal<any[]>(data.data, 'starred') : (data?.starredMessages || [])
        list = list.filter(e => !(e.messageId === entry.messageId && e.chatId === entry.chatId))
        if (starred) list.push(entry)
        tx.set(starredRef, { v: 3, data: await e2e.sealPersonal(list, 'starred') })
      })
    } catch (err) {
      console.error(err)
      toast.error("Failed to update starred messages")
    }
  }, [currentUser, activeChatId, fbChats, e2e.openPersonal, e2e.sealPersonal])

  const handleRenameGroup = useCallback(async (chatId: string, name: string) => {
    try {
      await updateDoc(doc(db, "chats", chatId), { name })
      toast.success("Group renamed")
    } catch (err) { toast.error("Failed to rename group") }
  }, [])

  const handleChangeGroupAvatar = useCallback(async (chatId: string, file: File) => {
    try {
      const storageRef = ref(storage, `groupAvatars/${chatId}`)
      const upload = await uploadBytes(storageRef, file)
      const url = await getDownloadURL(upload.ref)
      await updateDoc(doc(db, "chats", chatId), { photoURL: url })
      toast.success("Group photo updated")
    } catch (err) { toast.error("Failed to update group photo") }
  }, [])

  const handleMakeAdmin = useCallback(async (chatId: string, uid: string) => {
    try {
      await updateDoc(doc(db, "chats", chatId), { admins: arrayUnion(uid) })
      toast.success("User promoted to admin 👑")
    } catch (err) { toast.error("Failed to make admin") }
  }, [])

  const handleRemoveAdmin = useCallback(async (chatId: string, uid: string) => {
    try {
      await updateDoc(doc(db, "chats", chatId), { admins: arrayRemove(uid) })
      toast.success("Admin role removed")
    } catch (err) { toast.error("Failed to remove admin") }
  }, [])

  const handleRemoveMember = useCallback(async (chatId: string, uid: string) => {
    try {
      await updateDoc(doc(db, "chats", chatId), { participants: arrayRemove(uid), admins: arrayRemove(uid) })
      toast.success("Member removed from group")
    } catch (err) { toast.error("Failed to remove member") }
  }, [])

  const handleAddMember = useCallback(async (chatId: string, user: { uid: string; name: string; photoURL?: string }) => {
    try {
      const update: any = { participants: arrayUnion(user.uid) }
      if (user.photoURL) update[`participantPhotos.${user.uid}`] = user.photoURL
      await updateDoc(doc(db, "chats", chatId), update)
      // the info panel shows the toast
    } catch (err) {
      console.error(err)
      throw err // re-throw so the info panel can show an error
    }
  }, [])

  const handleLeaveGroup = useCallback(async (chatId: string) => {
    if (!currentUser) return
    try {
      await updateDoc(doc(db, "chats", chatId), { participants: arrayRemove(currentUser.uid), admins: arrayRemove(currentUser.uid) })
      setActiveChatId(null)
      setShowInfo(false)
      toast.success("You left the group")
    } catch (err) { toast.error("Failed to leave group") }
  }, [currentUser])


  const handleDeleteChat = useCallback(async (chatId: string, skipConfirm = false) => {
    if (!chatId) return
    if (!skipConfirm && !(await confirmDialog({ title: "Delete chat?", description: "The chat and all its messages will be deleted for everyone. This cannot be undone.", confirmText: "Delete", destructive: true }))) return
    try {
      // Delete all messages in the subcollection first
      const snap = await getDocs(collection(db, "chats", chatId, "messages"))
      if (snap.docs.length > 0) {
        // Batch in chunks of 450 to stay under 500 limit
        const chunks = []
        for (let i = 0; i < snap.docs.length; i += 450) {
          chunks.push(snap.docs.slice(i, i + 450))
        }
        for (const chunk of chunks) {
          const batch = writeBatch(db)
          chunk.forEach(d => batch.delete(d.ref))
          await batch.commit()
        }
      }
      // Group key versions (wrapped keys) go with the chat
      const keySnap = await getDocs(collection(db, "chats", chatId, "keys")).catch(() => null)
      if (keySnap && keySnap.docs.length > 0) {
        const batch = writeBatch(db)
        keySnap.docs.forEach(d => batch.delete(d.ref))
        await batch.commit().catch(err => console.warn("Could not delete key versions", err))
      }
      // Delete the chat document itself
      await deleteDoc(doc(db, "chats", chatId))
      if (activeChatIdRef.current === chatId) {
        setActiveChatId(null)
        setShowInfo(false)
      }
      toast.success("Chat deleted")
    } catch (err: any) {
      console.error("Delete chat error:", err)
      toast.error("Failed to delete chat: " + (err?.message || err))
    }
  }, [])

  const handleDeleteGroup = useCallback(async (chatId: string) => {
    await handleDeleteChat(chatId)
    setShowInfo(false)
  }, [handleDeleteChat])

  const handleSelectChat = useCallback((chatId: string, isMessageSearch = false) => {
    setActiveChatId(chatId)
    if (isMessageSearch) {
      setPendingSearchHandoff(true)
    } else {
      setGlobalSearchQuery("") // Clear the global search so it doesn't linger
    }

    // Request notification permission securely on first user interaction
    requestNotificationsFromGesture()
  }, [])

  const handleCreateDirectChat = useCallback(async (otherUser: any) => {
    if (!currentUser) return

    try {
      // Create new chat document
      const chatRef = await addDoc(collection(db, "chats"), {
        type: 'direct',
        participants: [currentUser.uid, otherUser.uid],
        participantNames: {
          [currentUser.uid]: currentUser.displayName || currentUser.username || currentUser.phoneNumber || "User",
          [otherUser.uid]: otherUser.displayName || otherUser.username || otherUser.phoneNumber || "User"
        },
        participantPhotos: {
          [currentUser.uid]: currentUser.photoURL || "",
          [otherUser.uid]: otherUser.photoURL || ""
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastMessage: "Started a chat",
        mutedBy: []
      })

      // Immediately select the new chat
      handleSelectChat(chatRef.id)
    } catch (err) {
      console.error("Error creating direct chat:", err)
      toast.error("Failed to start chat. Please try again.")
    }
  }, [currentUser, handleSelectChat])

  // Robustly handle search handoff when a new chat is selected via global search
  useEffect(() => {
    if (activeChatId && pendingSearchHandoff && globalSearchQuery) {
      setSearchQuery(globalSearchQuery)
      setGlobalSearchQuery("") // Clear the global search so it doesn't linger
      setPendingSearchHandoff(false)
    }
  }, [activeChatId, pendingSearchHandoff, globalSearchQuery])

  const handleBack = useCallback(() => {
    setActiveChatId(null)
    setShowInfo(false)
    setSearchQuery("")
  }, [])

  const activeMessages = activeChatId ? (globalMessages[activeChatId] || []) : []

  const matchedMessageIds = React.useMemo(() => {
    if (!searchQuery) return []
    const query = searchQuery.toLowerCase()
    return activeMessages
      .filter((msg: any) => msg.text?.toLowerCase().includes(query))
      .map((msg: any) => msg.id)
  }, [activeMessages, searchQuery])

  useEffect(() => {
    if (matchedMessageIds.length > 0) {
      setSearchMatchIndex(matchedMessageIds.length - 1)
    } else {
      setSearchMatchIndex(0)
    }
  }, [matchedMessageIds.length, searchQuery])

  const activeFbChat = fbChats.find(c => c.id === activeChatId)
  const activeIsGroup = activeFbChat?.type === 'group'
  const activeIsAdmin = (activeFbChat?.admins || []).includes(currentUser?.uid)
  // The other person of a direct chat; yourself in "Saved Messages".
  const activePeerUid: string | undefined = activeFbChat && !activeIsGroup
    ? (activeFbChat.participants?.find((p: string) => p !== currentUser?.uid) || currentUser?.uid)
    : undefined
  const selectedMessages = activeMessages.filter((m: any) => selectedMsgIds.has(m.id))
  const canDeleteSelected = selectedMessages.length > 0 &&
    selectedMessages.every((m: any) => m.senderId === 'me' || activeIsAdmin || !activeIsGroup)

  const openMessage = (chatId: string, messageId: string) => {
    setActiveChatId(chatId)
    setGlobalSearchQuery("")
    setJumpTarget(messageId)
    setTimeout(() => setJumpTarget(j => (j === messageId ? null : j)), 1500)
  }

  // ── Contact / group info panel ────────────────────────────────────────────
  const isNarrow = () => typeof window !== "undefined" && window.innerWidth < 1280

  const openDirectChatWith = async (m: InfoMember) => {
    const existing = fbChats.find(c => c.type !== 'group' && c.participants?.length === 2 && c.participants.includes(m.uid))
    if (isNarrow()) setShowInfo(false)
    if (existing) handleSelectChat(existing.id)
    else await handleCreateDirectChat({ uid: m.uid, displayName: m.name, username: m.username, photoURL: m.photoURL })
  }

  const renderInfoPanel = () => {
    if (!activeChat || !activeChatId || !activeFbChat) return null
    const chatId = activeChatId
    const close = () => setShowInfo(false)
    const base = {
      chatId,
      title: activeChat.user.name,
      photoURL: activeChat.user.photoURL,
      muted: activeChat.muted,
      messages: activeMessages,
      onClose: close,
      onToggleMute: handleToggleMute,
      onSearch: () => { if (isNarrow()) close(); setHeaderSearchSignal(n => n + 1) },
      onOpenEncryption: () => setShowEncryptionInfo(true),
      onJumpToMessage: (id: string) => {
        if (isNarrow()) close()
        setSearchQuery('')
        setJumpTarget(id)
        setTimeout(() => setJumpTarget(j => (j === id ? null : j)), 1500)
      },
      onReport: () => setShowReportModal(true),
      onClearHistory: () => handleClearChatHistory(chatId),
    }

    if (!activeIsGroup) {
      const peer = activePeerUid || activeChat.user.id
      return (
        <InfoPanel
          kind="user"
          {...base}
          peerUid={peer}
          username={activeChat.user.username}
          bio={activeChat.user.bio}
          lastSeenMs={activeChat.user.lastSeenMs}
          isSelf={peer === currentUser?.uid}
          isBlocked={!!currentUser?.blockedUsers?.includes(peer)}
          onBlock={handleBlockUser}
          onDeleteChat={() => handleDeleteChat(chatId)}
          onCall={(type) => { if (isNarrow()) close(); startCall(activeChat.user.id, activeChat.user.name, activeChat.user.photoURL, type, chatId) }}
        />
      )
    }

    // Contacts = people from existing direct chats
    const contacts: InfoMember[] = []
    for (const c of fbChats) {
      if (c.type === 'group') continue
      const otherId = c.participants?.find((p: string) => p !== currentUser?.uid)
      if (!otherId || contacts.some(x => x.uid === otherId)) continue
      contacts.push({
        uid: otherId,
        name: profileMap[otherId]?.name || c.participantNames?.[otherId] || 'User',
        photoURL: profileMap[otherId]?.photoURL || c.participantPhotos?.[otherId] || undefined,
        username: profileMap[otherId]?.username,
        lastSeenMs: presenceMap[otherId],
      })
    }
    const members: InfoMember[] = activeChat.members || []
    const nameOfMember = (uid: string) => members.find(m => m.uid === uid)?.name || 'this member'

    return (
      <InfoPanel
        kind="group"
        {...base}
        members={members}
        admins={activeFbChat.admins || []}
        keyVersion={activeFbChat.keyVersion}
        contacts={contacts}
        onOpenMember={openDirectChatWith}
        onCall={(type) => {
          if (isNarrow()) close()
          const others = members.filter(m => m.uid !== currentUser?.uid)
          if (others.length === 0) { toast('No members to call.', { icon: 'ℹ️' }); return }
          startGroupCall(members, activeChat.user.name, chatId, type)
        }}
        onRename={(name) => handleRenameGroup(chatId, name)}
        onChangePhoto={(file) => handleChangeGroupAvatar(chatId, file)}
        onMakeAdmin={(uid) => handleMakeAdmin(chatId, uid)}
        onRemoveAdmin={(uid) => handleRemoveAdmin(chatId, uid)}
        onRemoveMember={async (uid) => {
          if (await confirmDialog({ title: "Remove member?", description: `${nameOfMember(uid)} will be removed from the group and won't be able to read new messages.`, confirmText: "Remove", destructive: true }))
            await handleRemoveMember(chatId, uid)
        }}
        onAddMember={(m) => handleAddMember(chatId, { uid: m.uid, name: m.name, photoURL: m.photoURL })}
        onLeave={async () => {
          if (await confirmDialog({ title: "Leave group?", description: "You will no longer receive messages from this group. An admin can add you back.", confirmText: "Leave", destructive: true }))
            await handleLeaveGroup(chatId)
        }}
        onDeleteGroup={() => handleDeleteGroup(chatId)}
      />
    )
  }

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background relative">
      <div
        className={cn(
          "h-full shrink-0 relative max-md:!w-full",
          activeChatId ? "hidden md:block" : "block",
          hasBanner ? "pt-14 md:pt-0" : ""
        )}
        style={{ width: sidebarWidth, maxWidth: '100%' }}
      >
        {hasBanner && (
          <div className="md:hidden absolute top-0 left-0 w-full h-14 z-50">
            {renderCallBanner()}
          </div>
        )}
        <ChatSidebar
          chats={designChats}
          activeChatId={activeChatId}
          onSelectChat={handleSelectChat}
          onCreateDirectChat={handleCreateDirectChat}
          searchQuery={globalSearchQuery}
          onSearchChange={setGlobalSearchQuery}
          onGoToStarredMessage={openMessage}
          onOpenMessage={openMessage}
          onClearChatHistory={handleClearChatHistory}
          onDeleteChat={handleDeleteChat}
          onToggleMuteChat={handleToggleMuteChat}
          onDeleteChats={async (chatIds: string[]) => {
            const ok = await confirmDialog({
              title: `Delete ${chatIds.length} chat${chatIds.length > 1 ? 's' : ''}?`,
              description: "The chats and all their messages will be deleted for everyone. This cannot be undone.",
              confirmText: "Delete", destructive: true,
            })
            if (!ok) return
            for (const chatId of chatIds) await handleDeleteChat(chatId, true)
          }}
          onClearChats={async (chatIds: string[]) => {
            const ok = await confirmDialog({
              title: `Clear history of ${chatIds.length} chat${chatIds.length > 1 ? 's' : ''}?`,
              description: "All their messages will be deleted for everyone. This cannot be undone.",
              confirmText: "Clear", destructive: true,
            })
            if (!ok) return
            for (const chatId of chatIds) await handleClearChatHistory(chatId, true)
            toast.success("History cleared")
          }}
        />
        {/* Resize Handle */}
        <div
          className="hidden md:block absolute top-0 right-[-3px] w-[6px] h-full cursor-col-resize z-50 hover:bg-primary/50 active:bg-primary transition-colors"
          onMouseDown={() => setIsDraggingSidebar(true)}
        />
      </div>

      <div
        className={cn(
          "flex h-full min-w-0 flex-1 flex-col",
          !activeChatId ? "hidden md:flex" : "flex"
        )}
      >
        {renderCallBanner()}

        {activeChat ? (
          <>
            <ChatHeader
              user={activeChat.user}
              typing={activeChat.typing}
              isMuted={activeChat.muted}
              messages={activeMessages}
              members={activeChat.members || []}
              activeChatId={activeChatId}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onToggleMute={handleToggleMute}
              onBack={handleBack}
              matchCount={matchedMessageIds.length}
              currentMatchIndex={searchMatchIndex}
              onPrevMatch={() => setSearchMatchIndex(prev => Math.max(0, prev - 1))}
              onNextMatch={() => setSearchMatchIndex(prev => Math.min(matchedMessageIds.length - 1, prev + 1))}
              isGroup={activeIsGroup}
              isAdmin={activeIsAdmin}
              isBlocked={!activeIsGroup && !!currentUser?.blockedUsers?.includes(activeChat.user.id)}
              onOpenInfo={() => setShowInfo(v => !v)}
              infoOpen={showInfo}
              openSearchSignal={headerSearchSignal}
              onClearHistory={() => handleClearChatHistory(activeChatId)}
              onDeleteChat={() => handleDeleteChat(activeChatId)}
              onBlockUser={handleBlockUser}
              onReport={() => setShowReportModal(true)}
              onOpenEncryption={() => setShowEncryptionInfo(true)}
            />
            {activePeerUid && (
              <TrustBanner peerUid={activePeerUid} onReview={() => setShowEncryptionInfo(true)} />
            )}
            <PinBanner
              pinnedMessages={withPinText(activeFbChat?.pinnedMessages || [])}
              currentUserId={currentUser?.uid || ''}
              activePinIndex={activePinIndex}
              onClickBanner={() => {
                const pins = (activeFbChat?.pinnedMessages || []).filter((p: any) => p.onlyForMe === false || p.onlyForMe === currentUser?.uid)
                if (pins.length === 0) return
                const pin = pins[activePinIndex % pins.length]
                setSearchQuery('')
                setJumpTarget(pin.messageId)
                setTimeout(() => setJumpTarget(null), 1500)
                setActivePinIndex(prev => (prev + 1) % Math.max(pins.length, 1))
              }}
              onUnpin={handleUnpinMessage}
            />
            <ChatMessages
              key={`messages-${activeChatId}`}
              otherUser={activeChat.user}
              messages={activeMessages}
              typing={activeChat.typing}
              isGroup={activeIsGroup}
              isAdmin={activeIsAdmin}
              searchQuery={searchQuery}
              activeMatchId={jumpTarget || matchedMessageIds[searchMatchIndex]}
              selectedIds={selectedMsgIds}
              onSelectionChange={setSelectedMsgIds}
              onReply={setReplyingTo}
              onForwardMessages={(msgs) => setForwarding(msgs)}
              onDeleteMessages={handleDeleteMessages}
              onStarMessage={handleStarMessage}
              onPinMessage={handlePinMessage}
              onStartCall={(callType) => startCall(activeChat.user.id, activeChat.user.name, activeChat.user.photoURL, callType, activeChatId)}
            />
            {selectedMsgIds.size > 0 ? (
              <SelectionBar
                count={selectedMessages.length}
                canDelete={canDeleteSelected}
                onCancel={() => setSelectedMsgIds(new Set())}
                onCopy={() => handleCopyMessages(selectedMessages)}
                onForward={() => setForwarding(selectedMessages.filter((m: any) => !m.systemType))}
                onDelete={() => handleDeleteMessages(selectedMessages)}
              />
            ) : !activeIsGroup && currentUser?.blockedUsers?.includes(activeChat.user.id) ? (
              <div className="border-t border-border bg-card p-4 text-center text-sm font-medium">
                <button onClick={handleBlockUser} className="text-primary hover:underline">{t('unblockUser')}</button>
              </div>
            ) : (
              <ChatInput
                key={`input-${activeChatId}`}
                onSend={handleSend}
                replyingTo={replyingTo}
                onCancelReply={() => setReplyingTo(null)}
              />
            )}
          </>
        ) : (
          <ChatEmpty />
        )}
      </div>

      {showInfo && activeChat && activeChatId && activeFbChat && renderInfoPanel()}

      <ForwardDialog
        open={!!forwarding}
        chats={designChats}
        count={forwarding?.length || 0}
        onClose={() => setForwarding(null)}
        onPick={handleForwardTo}
      />
      <ConfirmHost />
      {activeChat && (
        <EncryptionInfoDialog
          open={showEncryptionInfo}
          onOpenChange={setShowEncryptionInfo}
          isGroup={activeIsGroup}
          peerUid={activePeerUid}
          name={activeChat.user.name}
          keyVersion={activeFbChat?.keyVersion}
        />
      )}
      <EncryptionGate />

      {/* Report Modal Dialog */}
      {showReportModal && activeChat && (
        <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4 backdrop-blur-sm" onClick={() => setShowReportModal(false)}>
          <div className="bg-card rounded-2xl shadow-lg max-w-sm w-full p-5 border border-border animate-in fade-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-semibold mb-1">{t('report')}</h2>
            <p className="text-sm text-muted-foreground mb-3">
              {lang === 'RU' ? 'Выберите причину жалобы:' : 'Please select a reason for reporting:'}
            </p>
            <div className="mb-3">
              {[
                { id: 'spam', en: 'Spam', ru: 'Спам' },
                { id: 'harassment', en: 'Harassment', ru: 'Домогательства' },
                { id: 'inappropriate', en: 'Inappropriate Content', ru: 'Неподобающий контент' },
                { id: 'scam', en: 'Scam or Fraud', ru: 'Мошенничество' },
                { id: 'other', en: 'Other', ru: 'Другое' },
              ].map((reason) => (
                <button
                  key={reason.id}
                  onClick={async () => {
                    if (!activeChatId) return;
                    try {
                      await addDoc(collection(db, 'reports'), {
                        reporterId: currentUser?.uid,
                        reportedEntityId: activeIsGroup ? activeChatId : activeChat?.user?.id,
                        entityType: activeIsGroup ? 'group' : 'user',
                        reason: reason.id,
                        status: 'pending',
                        timestamp: serverTimestamp()
                      });
                      toast.success(lang === 'RU' ? 'Жалоба отправлена. Спасибо.' : 'Report submitted. Thank you.');
                    } catch (e) {
                      toast.error('Failed to submit report');
                    }
                    setShowReportModal(false);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-accent transition-colors flex items-center"
                >
                  <Flag className="w-4 h-4 mr-3 text-muted-foreground" />
                  <span className="text-[15px]">{lang === 'RU' ? reason.ru : reason.en}</span>
                </button>
              ))}
            </div>
            <div className="flex justify-end">
              <button onClick={() => setShowReportModal(false)} className="px-4 py-2 rounded-full text-primary font-medium hover:bg-primary/10">
                {t('cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
