"use client"

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  Check, CheckCheck, ChevronDown, Copy, Download, FileText, Forward, Pause, Phone, PhoneIncoming,
  PhoneMissed, PhoneOutgoing, Pin, Play, Reply, Star, StarOff, Trash2, Video, CheckCircle2, Lock, Loader2,
} from "lucide-react"
import { useFileSrc } from "@/lib/encryptedFiles"
import toast from "react-hot-toast"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { avatarColor, describeMessage, isTouchDevice, localeFor } from "@/lib/chat-ui"
import { UserAvatar } from "./UserAvatar"
import { useLanguage } from "../contexts/LanguageContext"

interface ChatMessagesProps {
  otherUser?: any
  messages: any[]
  typing?: boolean
  isGroup?: boolean
  isAdmin?: boolean
  searchQuery?: string
  activeMatchId?: string
  selectedIds: Set<string>
  onSelectionChange: (next: Set<string>) => void
  onReply?: (message: any) => void
  onForwardMessages?: (messages: any[]) => void
  onDeleteMessages?: (messages: any[]) => void
  onStarMessage?: (message: any, starred: boolean) => void
  onPinMessage?: (messageId: string, text: string, scope: "everyone" | "me") => void
  onStartCall?: (type: "audio" | "video") => void
}

interface Action {
  key: string
  label: string
  icon: React.ReactNode
  run: () => void
  danger?: boolean
}

const MENU_WIDTH = 220

export function ChatMessages({
  otherUser, messages, typing, isGroup, isAdmin, searchQuery, activeMatchId,
  selectedIds, onSelectionChange, onReply, onForwardMessages, onDeleteMessages,
  onStarMessage, onPinMessage, onStartCall,
}: ChatMessagesProps) {
  const { t, lang } = useLanguage()
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [newBelow, setNewBelow] = useState(0)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [starred, setStarred] = useState<Set<string>>(new Set())
  const [touchMenu, setTouchMenu] = useState<{ x: number; y: number; message: any } | null>(null)
  const selectionMode = selectedIds.size > 0
  const touch = isTouchDevice()

  // ── Scrolling ─────────────────────────────────────────────────────────────
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" })
  }, [])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    atBottomRef.current = atBottom
    setShowJump(!atBottom)
    if (atBottom) setNewBelow(0)
  }

  // Open the chat at the newest message (the parent remounts us per chat).
  const didInitialScroll = useRef(false)
  useLayoutEffect(() => {
    if (!didInitialScroll.current && messages.length > 0) {
      didInitialScroll.current = true
      scrollToBottom()
    }
  }, [messages.length, scrollToBottom])

  // New messages: follow them if we're at the bottom or we sent it; otherwise count them.
  const prevCount = useRef(messages.length)
  useEffect(() => {
    const added = messages.length - prevCount.current
    prevCount.current = messages.length
    if (added <= 0 || !didInitialScroll.current) return
    const last = messages[messages.length - 1]
    if (atBottomRef.current || last?.senderId === "me") requestAnimationFrame(() => scrollToBottom(true))
    else setNewBelow(n => n + added)
  }, [messages, scrollToBottom])

  const jumpTo = useCallback((id: string) => {
    const el = document.getElementById(`message-${id}`)
    if (!el) return
    el.scrollIntoView({ behavior: "smooth", block: "center" })
    setHighlightId(id)
    setTimeout(() => setHighlightId(h => (h === id ? null : h)), 1600)
  }, [])

  useEffect(() => { if (activeMatchId) jumpTo(activeMatchId) }, [activeMatchId, jumpTo])

  // Esc leaves selection mode.
  useEffect(() => {
    if (!selectionMode) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onSelectionChange(new Set()) }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [selectionMode, onSelectionChange])

  // ── Actions ───────────────────────────────────────────────────────────────
  const toggleSelected = (id: string) => {
    const next = new Set(selectedIds)
    next.has(id) ? next.delete(id) : next.add(id)
    onSelectionChange(next)
  }
  const canDelete = (m: any) => m.senderId === "me" || isAdmin || !isGroup

  const actionsFor = (m: any): Action[] => {
    const isCall = m.systemType?.startsWith("call_")
    const list: Action[] = []
    if (!isCall) {
      list.push({ key: "reply", label: t("reply"), icon: <Reply className="size-4" />, run: () => onReply?.(m) })
      if (m.text && !m.text.startsWith("🔒")) list.push({
        key: "copy", label: t("copyText"), icon: <Copy className="size-4" />,
        run: () => navigator.clipboard.writeText(m.text).then(() => toast.success(t("copied"), { duration: 1200 })).catch(() => { }),
      })
      list.push({ key: "forward", label: t("forward"), icon: <Forward className="size-4" />, run: () => onForwardMessages?.([m]) })
      list.push({ key: "pinAll", label: t("pinForEveryone"), icon: <Pin className="size-4" />, run: () => onPinMessage?.(m.id, "", "everyone") })
      list.push({ key: "pinMe", label: t("pinForMe"), icon: <Pin className="size-4" />, run: () => onPinMessage?.(m.id, "", "me") })
      const isStarred = starred.has(m.id)
      list.push({
        key: "star", label: isStarred ? t("unstar") : t("star"),
        icon: isStarred ? <StarOff className="size-4" /> : <Star className="size-4" />,
        run: () => {
          setStarred(prev => { const n = new Set(prev); isStarred ? n.delete(m.id) : n.add(m.id); return n })
          onStarMessage?.(m, !isStarred)
        },
      })
    }
    list.push({ key: "select", label: t("select"), icon: <CheckCircle2 className="size-4" />, run: () => onSelectionChange(new Set([...selectedIds, m.id])) })
    if (canDelete(m)) list.push({ key: "delete", label: t("delete"), icon: <Trash2 className="size-4" />, danger: true, run: () => onDeleteMessages?.([m]) })
    return list
  }

  // ── Swipe-to-reply (touch) ────────────────────────────────────────────────
  const swipe = useRef<{ id: string; x: number; y: number; dx: number; locked: boolean | null } | null>(null)
  const [swipeState, setSwipeState] = useState<{ id: string; dx: number } | null>(null)
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressFired = useRef(false)
  const cancelLongPress = () => { if (longPress.current) { clearTimeout(longPress.current); longPress.current = null } }

  const touchHandlers = (m: any, replyable: boolean) => ({
    onTouchStart: (e: React.TouchEvent) => {
      const p = e.touches[0]
      swipe.current = { id: m.id, x: p.clientX, y: p.clientY, dx: 0, locked: null }
      longPressFired.current = false
      cancelLongPress()
      longPress.current = setTimeout(() => {
        longPressFired.current = true
        navigator.vibrate?.(30)
        setTouchMenu(null)
        toggleSelected(m.id)
      }, 450)
    },
    onTouchMove: (e: React.TouchEvent) => {
      const s = swipe.current
      if (!s) return
      const p = e.touches[0]
      const dx = p.clientX - s.x, dy = p.clientY - s.y
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) cancelLongPress()
      if (s.locked === null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) s.locked = Math.abs(dx) > Math.abs(dy) && dx < 0
      if (s.locked && replyable && !selectionMode) {
        s.dx = Math.max(-80, Math.min(0, dx))
        setSwipeState({ id: m.id, dx: s.dx * 0.8 })
      }
    },
    onTouchEnd: () => {
      cancelLongPress()
      const s = swipe.current
      if (s?.locked && s.dx < -55 && replyable) { navigator.vibrate?.(20); onReply?.(m) }
      swipe.current = null
      setSwipeState(null)
    },
  })

  // Tap (touch) opens the action menu; click in selection mode toggles.
  const onRowClick = (e: React.MouseEvent, m: any) => {
    if (longPressFired.current) { longPressFired.current = false; return }
    if (selectionMode) { e.preventDefault(); toggleSelected(m.id); return }
    if ((e.ctrlKey || e.metaKey) && !touch) { toggleSelected(m.id); return }
    if (!touch) return
    const target = e.target as HTMLElement
    if (target.closest("[data-interactive]")) return
    if (swipe.current?.locked) return
    setTouchMenu({ x: e.clientX, y: e.clientY, message: m })
  }

  // ── Rendering helpers ─────────────────────────────────────────────────────
  const dayLabel = (d: Date) => {
    const today = new Date(), y = new Date(); y.setDate(today.getDate() - 1)
    if (d.toDateString() === today.toDateString()) return t("today")
    if (d.toDateString() === y.toDateString()) return t("yesterday")
    return d.toLocaleDateString(localeFor(lang), d.getFullYear() === today.getFullYear()
      ? { day: "numeric", month: "long" } : { day: "numeric", month: "long", year: "numeric" })
  }

  const items = (() => {
    const out: React.ReactNode[] = []
    let prevDay = ""
    messages.forEach((m, i) => {
      const d: Date | null = m.rawDate instanceof Date ? m.rawDate : null
      const day = d ? d.toDateString() : ""
      if (d && day !== prevDay) {
        prevDay = day
        out.push(
          <div key={`day-${m.id}`} className="pointer-events-none sticky top-2 z-10 my-2 flex justify-center">
            <span className="rounded-full bg-black/35 px-3 py-1 text-[13px] font-medium text-white backdrop-blur-md dark:bg-black/40">{dayLabel(d)}</span>
          </div>,
        )
      }
      out.push(renderRow(m, messages[i - 1], messages[i + 1]))
    })
    return out
  })()

  function sameSender(a: any, b: any) {
    if (!a || !b) return false
    if (a.systemType || b.systemType || a.senderId === "system" || b.senderId === "system") return false
    if (a.senderId !== b.senderId) return false
    const ta = a.rawDate?.getTime?.() || 0, tb = b.rawDate?.getTime?.() || 0
    return Math.abs(tb - ta) < 5 * 60_000 && a.rawDate?.toDateString?.() === b.rawDate?.toDateString?.()
  }

  function renderRow(m: any, prev: any, next: any) {
    // Plain system notices ("X joined", "Group created") → centred pill.
    if ((m.senderId === "system" || m.systemType) && !m.systemType?.startsWith("call_")) {
      return (
        <div key={m.id} id={`message-${m.id}`} className="my-1.5 flex justify-center">
          <span className="rounded-full bg-black/35 px-3 py-1 text-[13px] text-white backdrop-blur-md">{m.text}</span>
        </div>
      )
    }

    const isOwn = m.senderId === "me"
    const isCall = !!m.systemType?.startsWith("call_")
    const firstInGroup = !sameSender(prev, m)
    const lastInGroup = !sameSender(m, next)
    const selected = selectedIds.has(m.id)
    const showAvatar = isGroup && !isOwn
    const dx = swipeState?.id === m.id ? swipeState.dx : 0

    const bubble = isCall
      ? <CallBubble m={m} isOwn={isOwn} lastInGroup={lastInGroup} onStartCall={onStartCall} />
      : <MessageBubble
          m={m} isOwn={isOwn} isGroup={!!isGroup} firstInGroup={firstInGroup} lastInGroup={lastInGroup}
          starred={starred.has(m.id)} searchQuery={searchQuery} onJumpTo={jumpTo}
          onMediaLoad={() => { if (atBottomRef.current) scrollToBottom() }}
        />

    const bubbleWithMenu = touch || selectionMode ? bubble : (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div onDoubleClick={() => !isCall && onReply?.(m)}>{bubble}</div>
        </ContextMenuTrigger>
        <DesktopMenu actions={actionsFor(m)} />
      </ContextMenu>
    )

    return (
      <div
        key={m.id}
        id={`message-${m.id}`}
        onClick={e => onRowClick(e, m)}
        {...(touch ? touchHandlers(m, !isCall) : {})}
        className={cn(
          "relative flex w-full items-end gap-2 px-2 transition-colors duration-300 md:px-4",
          firstInGroup ? "mt-2" : "mt-0.5",
          selectionMode && "cursor-pointer",
          selected && "bg-primary/15",
          highlightId === m.id && "bg-primary/25",
        )}
      >
        {/* Selection checkbox */}
        <div className={cn("flex shrink-0 items-center self-center overflow-hidden transition-all duration-200", selectionMode ? "w-7" : "w-0")}>
          <span className={cn(
            "flex size-[22px] items-center justify-center rounded-full border-2 transition-colors",
            selected ? "border-primary bg-primary" : "border-muted-foreground/60 bg-background/40",
          )}>
            {selected && <Check className="size-3.5 text-primary-foreground" strokeWidth={3} />}
          </span>
        </div>

        <div className={cn("flex min-w-0 flex-1 items-end gap-2", isOwn ? "justify-end" : "justify-start")}>
          {showAvatar && (
            <div className="w-9 shrink-0">
              {lastInGroup && <UserAvatar id={m.realSenderId} name={m.senderName} photoURL={m.senderPhotoURL} size={36} />}
            </div>
          )}
          {/* Reply arrow revealed by swipe */}
          {dx < -10 && (
            <span className="absolute right-3 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-black/30 text-white"
              style={{ opacity: Math.min(1, -dx / 50) }}>
              <Reply className="size-4" />
            </span>
          )}
          <div
            className={cn("min-w-0 max-w-[85%] sm:max-w-[75%] lg:max-w-[min(70%,760px)]", selectionMode && "pointer-events-none")}
            style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? "none" : "transform .2s" }}
          >
            {bubbleWithMenu}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div ref={scrollRef} onScroll={onScroll} className="chat-bg min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="mx-auto flex min-h-full w-full max-w-[1200px] flex-col justify-end pb-3 pt-2 lg:px-4">
          {messages.length === 0 && !typing && (
            <div className="m-auto flex max-w-[260px] flex-col items-center gap-2 rounded-2xl bg-black/30 px-6 py-5 text-center text-white backdrop-blur-md">
              <Lock className="size-6 opacity-90" />
              <p className="text-sm font-medium">No messages here yet</p>
              <p className="text-xs opacity-80">Messages in this chat are end-to-end encrypted. Say hi 👋</p>
            </div>
          )}
          {items}
          {typing && (
            <div className="mt-2 flex px-4">
              <div className="flex items-center gap-1 rounded-2xl rounded-bl-md bg-message-in px-4 py-3 shadow-sm">
                {[0, 150, 300].map(d => <span key={d} className="size-2 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${d}ms` }} />)}
              </div>
            </div>
          )}
        </div>
      </div>

      {showJump && (
        <button
          onClick={() => { scrollToBottom(true); setNewBelow(0) }}
          className="absolute bottom-4 right-4 z-20 flex size-11 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-lg transition hover:text-foreground animate-in fade-in zoom-in-90 md:right-6"
          aria-label="Scroll to latest"
        >
          <ChevronDown className="size-6" />
          {newBelow > 0 && (
            <span className="absolute -top-2 left-1/2 flex h-5 min-w-5 -translate-x-1/2 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
              {newBelow > 99 ? "99+" : newBelow}
            </span>
          )}
        </button>
      )}

      {touchMenu && (
        <TouchMenu x={touchMenu.x} y={touchMenu.y} actions={actionsFor(touchMenu.message)} onClose={() => setTouchMenu(null)} />
      )}
    </div>
  )
}

// ── Menus ────────────────────────────────────────────────────────────────────

function DesktopMenu({ actions }: { actions: Action[] }) {
  const { t } = useLanguage()
  const pins = actions.filter(a => a.key.startsWith("pin"))
  const rest = actions.filter(a => !a.key.startsWith("pin"))
  const danger = rest.filter(a => a.danger)
  const normal = rest.filter(a => !a.danger)
  return (
    <ContextMenuContent className="w-52">
      {normal.map(a => (
        <React.Fragment key={a.key}>
          <ContextMenuItem onClick={a.run} className="gap-3">{a.icon}{a.label}</ContextMenuItem>
          {a.key === "forward" && pins.length > 0 && (
            <ContextMenuSub>
              <ContextMenuSubTrigger className="gap-3"><Pin className="size-4" />{t("pin")}</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {pins.map(p => <ContextMenuItem key={p.key} onClick={p.run}>{p.label}</ContextMenuItem>)}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
        </React.Fragment>
      ))}
      {danger.length > 0 && <ContextMenuSeparator />}
      {danger.map(a => (
        <ContextMenuItem key={a.key} onClick={a.run} variant="destructive" className="gap-3">{a.icon}{a.label}</ContextMenuItem>
      ))}
    </ContextMenuContent>
  )
}

/** Telegram-mobile style popup menu shown where the message was tapped. */
function TouchMenu({ x, y, actions, onClose }: { x: number; y: number; actions: Action[]; onClose: () => void }) {
  const height = actions.length * 46 + 12
  const left = Math.min(Math.max(8, x - MENU_WIDTH / 2), window.innerWidth - MENU_WIDTH - 8)
  const top = Math.min(Math.max(8, y + 8), window.innerHeight - height - 8)
  return (
    <div className="fixed inset-0 z-[70]" onClick={onClose} onContextMenu={e => e.preventDefault()}>
      <div className="absolute inset-0 bg-black/30 animate-in fade-in duration-150" />
      <div
        className="absolute overflow-hidden rounded-2xl border border-border/60 bg-popover py-1.5 shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        style={{ left, top, width: MENU_WIDTH }}
        onClick={e => e.stopPropagation()}
      >
        {actions.map(a => (
          <button
            key={a.key}
            onClick={() => { onClose(); a.run() }}
            className={cn("flex h-11 w-full items-center gap-4 px-4 text-left text-[15px] active:bg-accent", a.danger ? "text-red-500" : "text-popover-foreground")}
          >
            <span className={a.danger ? "" : "text-muted-foreground"}>{a.icon}</span>
            {a.label}
          </button>
        ))}
      </div>
    </div>
  )
}

// ── Bubbles ──────────────────────────────────────────────────────────────────

function Tail({ isOwn }: { isOwn: boolean }) {
  // Small curved tail at the bottom corner of the last bubble in a group.
  return (
    <svg viewBox="0 0 11 20" width="11" height="20" aria-hidden
      className={cn("absolute bottom-0", isOwn ? "-right-[9px] text-message-out" : "-left-[9px] -scale-x-100 text-message-in")}>
      <path d="M0 0v20h11C5.5 18.5 1 14 0 0z" fill="currentColor" />
    </svg>
  )
}

function Meta({ m, isOwn, starred, overlay }: { m: any; isOwn: boolean; starred: boolean; overlay?: boolean }) {
  return (
    <span className={cn(
      "flex items-center gap-1 whitespace-nowrap text-[11px] leading-none",
      overlay ? "rounded-full bg-black/45 px-1.5 py-1 text-white" : isOwn ? "text-message-out-foreground/60" : "text-muted-foreground",
    )}>
      {starred && <Star className="size-3 fill-current" />}
      {m.edited && <span>edited</span>}
      {m.timestamp}
      {isOwn && (m.status === "read"
        ? <CheckCheck className={cn("size-[15px]", !overlay && "text-primary dark:text-sky-300")} />
        : <Check className="size-[15px]" />)}
    </span>
  )
}

function HighlightText({ text, query }: { text: string; query?: string }) {
  const q = query?.trim()
  if (!q) return <>{text}</>
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"))
  return <>{parts.map((p, i) => p.toLowerCase() === q.toLowerCase() ? <mark key={i} className="rounded bg-yellow-300/80 px-0.5 text-black">{p}</mark> : p)}</>
}

function MessageBubble({ m, isOwn, isGroup, firstInGroup, lastInGroup, starred, searchQuery, onJumpTo, onMediaLoad }: {
  m: any; isOwn: boolean; isGroup: boolean; firstInGroup: boolean; lastInGroup: boolean; starred: boolean
  searchQuery?: string; onJumpTo: (id: string) => void; onMediaLoad: () => void
}) {
  const { t } = useLanguage()
  const isImage = m.fileType?.startsWith("image/")
  const isVideo = m.fileType?.startsWith("video/")
  const isAudio = m.fileType?.startsWith("audio/")
  // Encrypted attachments are downloaded and decrypted into a local blob: URL.
  const { src: fileSrc, failed: fileFailed } = useFileSrc(m.fileUrl ? m : null)
  const hasText = !!m.text
  const mediaOnly = (isImage || isVideo) && !hasText && !m.replyTo && !m.forwardedFrom
  const showName = isGroup && !isOwn && firstInGroup

  return (
    <div className={cn(
      "relative rounded-[18px] text-[15px] leading-[1.35] shadow-sm",
      isOwn ? "bg-message-out text-message-out-foreground" : "bg-message-in text-message-in-foreground",
      lastInGroup && (isOwn ? "rounded-br-[4px]" : "rounded-bl-[4px]"),
      !firstInGroup && (isOwn ? "rounded-tr-[6px]" : "rounded-tl-[6px]"),
      !lastInGroup && (isOwn ? "rounded-br-[6px]" : "rounded-bl-[6px]"),
      mediaOnly ? "p-1" : "px-3 py-1.5",
    )}>
      {lastInGroup && !mediaOnly && <Tail isOwn={isOwn} />}

      {showName && (
        <p className="mb-0.5 truncate text-[13px] font-semibold" style={{ color: avatarColor(m.realSenderId) }}>{m.senderName}</p>
      )}

      {m.forwardedFrom && (
        <p className={cn("mb-0.5 text-[13px] font-medium", isOwn ? "text-message-out-foreground/80" : "text-primary")}>
          {t("forwardedFrom")} <span className="font-semibold">{m.forwardedFrom}</span>
        </p>
      )}

      {m.replyTo && (
        <button
          data-interactive
          onClick={e => { e.stopPropagation(); onJumpTo(m.replyTo.messageId) }}
          className={cn(
            "mb-1 flex w-full min-w-0 flex-col rounded-md border-l-[3px] py-0.5 pl-2 pr-2 text-left text-[13px] transition-opacity hover:opacity-80",
            isOwn ? "border-message-out-foreground/70 bg-black/10" : "border-primary bg-primary/10",
          )}
          style={!isOwn && m.replyTo.senderId ? { borderColor: avatarColor(m.replyTo.senderId) } : undefined}
        >
          <span className="truncate font-semibold" style={!isOwn && m.replyTo.senderId ? { color: avatarColor(m.replyTo.senderId) } : undefined}>
            {m.replyTo.senderName}
          </span>
          <span className="truncate opacity-80">{m.replyTo.text}</span>
        </button>
      )}

      {m.fileUrl && !fileSrc && (
        <div className={cn("flex items-center gap-2 py-2 text-[13px] opacity-70", (isImage || isVideo) && "h-40 w-56 justify-center")}>
          {fileFailed
            ? <span>🔒 Attachment could not be decrypted</span>
            : <><Loader2 className="size-4 animate-spin" /><span>Decrypting{m.fileName && !isAudio ? ` ${m.fileName}` : "…"}</span></>}
        </div>
      )}

      {(isImage || isVideo) && fileSrc && (
        <Dialog>
          <DialogTrigger asChild>
            <button data-interactive className={cn("relative block overflow-hidden", mediaOnly ? "rounded-[14px]" : "-mx-1.5 mb-1 rounded-xl")}>
              {isImage
                ? <img src={fileSrc} alt={m.fileName || "Photo"} onLoad={onMediaLoad} className="block max-h-[360px] w-auto max-w-full object-cover" />
                : <>
                    <video src={fileSrc} onLoadedMetadata={onMediaLoad} preload="metadata" className="block max-h-[360px] max-w-full" />
                    <span className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/50 text-white"><Play className="ml-0.5 size-6 fill-current" /></span>
                  </>}
              {mediaOnly && (
                <span className="absolute bottom-1.5 right-1.5"><Meta m={m} isOwn={isOwn} starred={starred} overlay /></span>
              )}
            </button>
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} className="flex max-w-5xl flex-col items-center border-none bg-transparent p-2 shadow-none">
            <DialogTitle className="sr-only">{m.fileName || "Media"}</DialogTitle>
            {isImage
              ? <img src={fileSrc} alt={m.fileName || "Photo"} className="max-h-[85vh] max-w-full rounded-lg object-contain" />
              : <video src={fileSrc} controls autoPlay className="max-h-[85vh] max-w-full rounded-lg" />}
            <a href={fileSrc} download={m.fileName || "media"} target="_blank" rel="noopener noreferrer"
              className="mt-3 flex items-center gap-2 rounded-full bg-background/80 px-4 py-2 text-sm font-medium text-foreground backdrop-blur hover:bg-background">
              <Download className="size-4" /> Download
            </a>
          </DialogContent>
        </Dialog>
      )}

      {isAudio && fileSrc && (
        <div data-interactive className="pb-3"><VoiceMessagePlayer src={fileSrc} waveform={m.waveform} isOwn={isOwn} fileType={m.fileType} /></div>
      )}

      {fileSrc && !isImage && !isVideo && !isAudio && (
        <a data-interactive href={fileSrc} download={m.fileName || "file"} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
          className="flex items-center gap-3 py-1 pr-2">
          <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", isOwn ? "bg-white/20" : "bg-primary text-primary-foreground")}>
            <FileText className="size-5" />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{m.fileName || "File"}</span>
            <span className={cn("text-xs", isOwn ? "text-message-out-foreground/70" : "text-primary")}>Download</span>
          </span>
        </a>
      )}

      {hasText && (
        <p className={cn("whitespace-pre-wrap break-words [overflow-wrap:anywhere]", m.text.startsWith("🔒") && "italic opacity-70")}>
          <HighlightText text={m.text} query={searchQuery} />
          {/* Invisible copy of the time reserves room for it on the last line, like Telegram. */}
          <span aria-hidden className="invisible ml-2 inline-flex align-middle"><Meta m={m} isOwn={isOwn} starred={starred} /></span>
        </p>
      )}

      {!mediaOnly && (
        <span className={cn("absolute bottom-1.5 right-2.5", !hasText && !isAudio && "static mt-0.5 flex justify-end")}>
          <Meta m={m} isOwn={isOwn} starred={starred} />
        </span>
      )}
    </div>
  )
}

function CallBubble({ m, isOwn, lastInGroup, onStartCall }: { m: any; isOwn: boolean; lastInGroup: boolean; onStartCall?: (t: "audio" | "video") => void }) {
  const isVideo = m.callType === "video"
  const missed = !isOwn && (m.callStatus === "canceled" || m.systemType === "call_missed")
  const canceled = isOwn && m.callStatus === "canceled"
  const dur = m.callDurationSec ? `${Math.floor(m.callDurationSec / 60)}:${String(m.callDurationSec % 60).padStart(2, "0")}` : ""
  const label = isOwn
    ? (canceled ? "Canceled" : "Outgoing") + (isVideo ? " video call" : " call")
    : missed ? (isVideo ? "Missed video call" : "Missed call") : (isVideo ? "Incoming video call" : "Incoming call")
  const Icon = isOwn ? PhoneOutgoing : missed ? PhoneMissed : PhoneIncoming

  return (
    <div className={cn(
      "relative flex min-w-[220px] items-center gap-3 rounded-[18px] py-2 pl-3 pr-2 shadow-sm",
      isOwn ? "bg-message-out text-message-out-foreground" : "bg-message-in text-message-in-foreground",
      lastInGroup && (isOwn ? "rounded-br-[4px]" : "rounded-bl-[4px]"),
    )}>
      {lastInGroup && <Tail isOwn={isOwn} />}
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">{label}</p>
        <p className="flex items-center gap-1 text-[13px] opacity-75">
          <Icon className={cn("size-3.5", missed ? "text-red-500" : "text-green-500")} />
          {m.timestamp}{dur && `, ${dur}`}
        </p>
      </div>
      <button
        data-interactive
        onClick={e => { e.stopPropagation(); onStartCall?.(isVideo ? "video" : "audio") }}
        className={cn("flex size-10 shrink-0 items-center justify-center rounded-full transition hover:bg-black/10", isOwn ? "text-message-out-foreground" : "text-primary")}
        aria-label="Call back"
      >
        {isVideo ? <Video className="size-5" /> : <Phone className="size-5" />}
      </button>
    </div>
  )
}

// ── Voice messages ───────────────────────────────────────────────────────────

function VoiceMessagePlayer({ src, waveform, isOwn, fileType }: { src: string; waveform?: number[]; isOwn: boolean; fileType?: string }) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [audioSrc, setAudioSrc] = useState<string>(src)
  const audioRef = useRef<HTMLAudioElement>(null)

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  // iOS cannot play WebM/Ogg; the backend transcodes them to MP3 and updates the message.
  const iosIncompatible = isIOS && (fileType?.includes("webm") || fileType?.includes("ogg"))

  // Same-origin blob URL: avoids Android Chrome's silent playback with
  // cross-origin range requests on Firebase Storage.
  useEffect(() => {
    let objectUrl: string | null = null
    let cancelled = false
    fetch(src)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob() })
      .then(blob => { if (cancelled) return; objectUrl = URL.createObjectURL(blob); setAudioSrc(objectUrl) })
      .catch(() => { if (!cancelled) setAudioSrc(src) })
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [src])

  const togglePlay = async () => {
    const a = audioRef.current
    if (!a) return
    if (iosIncompatible) {
      toast("This voice message was recorded in a format iOS can't play (WebM/Ogg).", { icon: "ℹ️" })
      return
    }
    try { isPlaying ? a.pause() : await a.play() } catch (err) { console.warn("Audio play error:", err) }
  }

  const onLoadedMetadata = () => {
    const a = audioRef.current
    if (!a) return
    if (a.duration === Infinity) {
      // Chrome reports Infinity for MediaRecorder WebM until it seeks to the end.
      a.currentTime = 1e101
      setTimeout(() => { if (audioRef.current) { audioRef.current.currentTime = 0; setDuration(audioRef.current.duration) } }, 100)
    } else setDuration(a.duration)
  }

  const bars = waveform && waveform.length > 0 ? waveform : Array.from({ length: 40 }, (_, i) => 0.25 + Math.abs(Math.sin(i * 0.7)) * 0.6)
  const fmt = (s: number) => (!s || !isFinite(s) ? "0:00" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`)

  return (
    <div className="flex w-[230px] select-none items-center gap-3 pt-1 md:w-[260px]">
      <audio ref={audioRef} src={audioSrc} playsInline preload="metadata"
        onTimeUpdate={() => { const a = audioRef.current; if (a && a.duration) setProgress(a.currentTime / a.duration) }}
        onEnded={() => { setIsPlaying(false); setProgress(0) }}
        onLoadedMetadata={onLoadedMetadata}
        onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} />
      <button
        onClick={e => { e.stopPropagation(); togglePlay() }}
        onTouchStart={e => e.stopPropagation()}
        className={cn("flex size-11 shrink-0 items-center justify-center rounded-full shadow-sm transition-transform active:scale-95",
          isOwn ? "bg-message-out-foreground text-message-out" : "bg-primary text-primary-foreground")}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? <Pause className="size-5 fill-current" /> : <Play className="ml-0.5 size-5 fill-current" />}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex h-6 cursor-pointer items-end gap-[2px]"
          onClick={e => {
            e.stopPropagation()
            const a = audioRef.current
            if (!a || !duration || !isFinite(duration)) return
            const rect = e.currentTarget.getBoundingClientRect()
            const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
            a.currentTime = pct * duration
            setProgress(pct)
          }}>
          {bars.map((v, i) => (
            <div key={i} className={cn("flex-1 rounded-full",
              i / bars.length <= progress
                ? (isOwn ? "bg-message-out-foreground" : "bg-primary")
                : (isOwn ? "bg-message-out-foreground/35" : "bg-primary/30"))}
              style={{ height: `${Math.max(15, Math.min(100, v * 100))}%` }} />
          ))}
        </div>
        <span className={cn("text-xs", isOwn ? "text-message-out-foreground/70" : "text-muted-foreground")}>
          {fmt(isPlaying || progress > 0 ? progress * duration : duration)}
        </span>
      </div>
    </div>
  )
}

export { describeMessage }
