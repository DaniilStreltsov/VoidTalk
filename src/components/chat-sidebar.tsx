"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  Menu, Search, X, Pencil, Users, UserPlus, Settings as SettingsIcon, Moon, LogOut,
  VolumeX, Volume2, Check, CheckCheck, Trash2, Eraser, CheckCircle2, Mic, Phone, Loader2,
} from "lucide-react"
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { formatListTime, isTouchDevice } from "@/lib/chat-ui"
import { UserAvatar } from "./UserAvatar"
import { NewChatPanel, CreateGroupPanel, type Contact } from "./people-panels"
import { StoriesList } from "./StoriesList"
import ProfileSettings from "./ProfileSettings"
import { useAuth } from "../contexts/AuthContext"
import { useTheme } from "../contexts/ThemeProvider"
import { useLanguage } from "../contexts/LanguageContext"
import { useUserSearch, nameOf } from "../hooks/useUserSearch"

export interface Chat {
  id: string
  type?: string
  user: {
    id: string
    name: string
    avatar: string
    photoURL?: string
    status: string
    lastSeenMs?: number
    username?: string
  }
  lastMessage: string
  lastMessageTime: string
  /** Group chats: short name of whoever sent the last message ("You" for me). */
  lastSenderName?: string
  lastFromMe?: boolean
  unreadCount: number
  pinned: boolean
  muted: boolean
  typing: boolean
  messages: any[]
}

export interface ChatSidebarProps {
  chats: Chat[]
  activeChatId: string | null
  onSelectChat: (chatId: string, isMessageSearch?: boolean) => void
  onCreateDirectChat: (otherUser: any) => Promise<void>
  searchQuery: string
  onSearchChange: (query: string) => void
  onGoToStarredMessage?: (chatId: string, messageId: string) => void
  onClearChatHistory?: (chatId: string) => void
  onDeleteChat?: (chatId: string) => void
  onDeleteChats?: (chatIds: string[]) => void
  onClearChats?: (chatIds: string[]) => void
  onToggleMuteChat?: (chatId: string, mute: boolean) => void
  onOpenMessage?: (chatId: string, messageId: string) => void
}

type Panel = null | "newChat" | "newGroup"

export function ChatSidebar({
  chats, activeChatId, onSelectChat, onCreateDirectChat,
  searchQuery, onSearchChange, onGoToStarredMessage,
  onClearChatHistory, onDeleteChat, onDeleteChats, onClearChats, onToggleMuteChat, onOpenMessage,
}: ChatSidebarProps) {
  const [panel, setPanel] = useState<Panel>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [showProfile, setShowProfile] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectionMode = selected.size > 0
  const searchRef = useRef<HTMLInputElement>(null)

  const { currentUser, logout } = useAuth() as any
  const { theme, setTheme } = useTheme()
  const { t, lang } = useLanguage()

  const isDark = theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches)

  // Esc closes whatever is on top.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (drawerOpen) setDrawerOpen(false)
      else if (showProfile) setShowProfile(false)
      else if (selectionMode) setSelected(new Set())
      else if (searchQuery && document.activeElement === searchRef.current) onSearchChange("")
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [drawerOpen, showProfile, selectionMode, searchQuery, onSearchChange])

  // People you already have a direct chat with = your contacts.
  const contacts: Contact[] = useMemo(() => {
    const seen = new Map<string, Contact>()
    for (const c of chats) {
      if (c.type === "group" || !c.user.id || c.user.id === currentUser?.uid || c.user.id === "group") continue
      if (!seen.has(c.user.id)) seen.set(c.user.id, { uid: c.user.id, name: c.user.name, photoURL: c.user.photoURL, lastSeenMs: c.user.lastSeenMs })
    }
    return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [chats, currentUser?.uid])

  const openPerson = async (person: { uid: string; name?: string; displayName?: string; username?: string; photoURL?: string }) => {
    setPanel(null)
    onSearchChange("")
    const existing = chats.find(c => c.type !== "group" && c.user.id === person.uid)
    if (existing) onSelectChat(existing.id)
    else await onCreateDirectChat({ uid: person.uid, displayName: person.displayName || person.name, username: person.username, photoURL: person.photoURL })
  }

  const toggleSelect = (id: string) => setSelected(prev => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })

  // ── Search ────────────────────────────────────────────────────────────────
  const q = searchQuery.trim().toLowerCase()
  const hasQuery = q.length > 0
  const nameMatches = hasQuery ? chats.filter(c => c.user.name.toLowerCase().includes(q)) : chats
  const { results: people, loading: peopleLoading } = useUserSearch(searchQuery, currentUser?.uid)
  const knownIds = new Set(chats.filter(c => c.type !== "group").map(c => c.user.id))
  const globalPeople = people.filter(p => !knownIds.has(p.uid))
  const messageHits = useMemo(() => {
    if (q.length < 2) return []
    const hits: { chat: Chat; msg: any }[] = []
    for (const chat of chats) {
      for (const msg of chat.messages || []) {
        if (typeof msg.text === "string" && !msg.text.startsWith("🔒") && msg.text.toLowerCase().includes(q)) hits.push({ chat, msg })
      }
    }
    return hits.sort((a, b) => (b.msg.rawDate?.getTime?.() || 0) - (a.msg.rawDate?.getTime?.() || 0)).slice(0, 50)
  }, [chats, q])

  const userName = currentUser?.displayName || currentUser?.username || "VoidTalk User"

  return (
    <aside className="relative flex h-full w-full flex-col overflow-hidden border-r border-border bg-card">
      {/* ── Header: menu + search, or the selection bar ─────────────────── */}
      {selectionMode ? (
        <header className="flex h-14 shrink-0 items-center gap-1 px-2 animate-in fade-in duration-150">
          <button onClick={() => setSelected(new Set())} className="flex size-10 items-center justify-center rounded-full hover:bg-accent" aria-label={t('cancel')}>
            <X className="size-5" />
          </button>
          <span className="flex-1 pl-1 text-base font-semibold">{selected.size} {t('selected')}</span>
          <IconAction label={t('muteNotifications')} onClick={() => {
            const ids = Array.from(selected)
            const mute = ids.some(id => !chats.find(c => c.id === id)?.muted)
            ids.forEach(id => onToggleMuteChat?.(id, mute))
            setSelected(new Set())
          }}><VolumeX className="size-5" /></IconAction>
          <IconAction label={t('clearHistory')} onClick={() => { onClearChats?.(Array.from(selected)); setSelected(new Set()) }}>
            <Eraser className="size-5" />
          </IconAction>
          <IconAction label={t('delete')} danger onClick={() => { onDeleteChats?.(Array.from(selected)); setSelected(new Set()) }}>
            <Trash2 className="size-5" />
          </IconAction>
        </header>
      ) : (
        <header className="flex h-14 shrink-0 items-center gap-2 px-2">
          <button onClick={() => setDrawerOpen(true)} className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label={t('menu')}>
            <Menu className="size-5" />
          </button>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              type="text"
              placeholder={t('search')}
              value={searchQuery}
              onChange={e => onSearchChange(e.target.value)}
              className="h-10 w-full rounded-full bg-secondary pl-9 pr-9 text-sm text-foreground outline-none ring-primary/60 transition placeholder:text-muted-foreground focus:ring-2"
            />
            {searchQuery && (
              <button onClick={() => onSearchChange("")} className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label="Clear search">
                <X className="size-4" />
              </button>
            )}
          </div>
        </header>
      )}

      {/* ── List ─────────────────────────────────────────────────────────── */}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="pb-28 md:pb-20">
          {!hasQuery && <StoriesList isPC={false} />}

          {hasQuery && nameMatches.length > 0 && <SectionTitle>{t('chats')}</SectionTitle>}
          <nav aria-label="Chat list" className="px-1.5">
            {nameMatches.map(chat => (
              <ChatListItem
                key={chat.id}
                chat={chat}
                isActive={chat.id === activeChatId && !selectionMode}
                selectionMode={selectionMode}
                isSelected={selected.has(chat.id)}
                onClick={() => (selectionMode ? toggleSelect(chat.id) : onSelectChat(chat.id))}
                onSelect={() => toggleSelect(chat.id)}
                onToggleMute={() => onToggleMuteChat?.(chat.id, !chat.muted)}
                onClearChatHistory={() => onClearChatHistory?.(chat.id)}
                onDeleteChat={() => onDeleteChat?.(chat.id)}
              />
            ))}
          </nav>

          {hasQuery && q.replace(/^@/, "").length >= 2 && (globalPeople.length > 0 || peopleLoading) && (
            <>
              <SectionTitle>{t('globalSearch')}</SectionTitle>
              <div className="px-1.5">
                {globalPeople.map(p => (
                  <button key={p.uid} onClick={() => openPerson(p)} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-accent/60">
                    <UserAvatar id={p.uid} name={nameOf(p)} photoURL={p.photoURL} size={46} />
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-medium">{nameOf(p)}</p>
                      {p.username && <p className="truncate text-[13px] text-primary">@{p.username}</p>}
                    </div>
                  </button>
                ))}
                {peopleLoading && globalPeople.length === 0 && (
                  <div className="flex justify-center py-3"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
                )}
              </div>
            </>
          )}

          {messageHits.length > 0 && (
            <>
              <SectionTitle>{t('messages')}</SectionTitle>
              <div className="px-1.5">
                {messageHits.map(({ chat, msg }) => (
                  <button key={chat.id + msg.id}
                    onClick={() => (onOpenMessage ? onOpenMessage(chat.id, msg.id) : onSelectChat(chat.id, true))}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-accent/60">
                    <UserAvatar id={chat.type === "group" ? chat.id : chat.user.id} name={chat.user.name} photoURL={chat.user.photoURL} size={46} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="flex-1 truncate text-[15px] font-medium">{chat.user.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{formatListTime(msg.rawDate, lang)}</span>
                      </div>
                      <p className="truncate text-[13px] text-muted-foreground">
                        {msg.senderId === "me" && <span className="text-foreground/80">You: </span>}
                        <Highlight text={msg.text} query={q} />
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {hasQuery && nameMatches.length === 0 && globalPeople.length === 0 && messageHits.length === 0 && !peopleLoading && (
            <p className="px-6 py-12 text-center text-sm text-muted-foreground">{t('noResults')}</p>
          )}

          {!hasQuery && chats.length === 0 && (
            <div className="flex flex-col items-center px-8 py-16 text-center">
              <p className="text-sm text-muted-foreground">{t('selectChat')}</p>
              <button onClick={() => setPanel("newChat")} className="mt-4 rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground">
                {t('newMessage')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Compose button (Telegram's pencil) ───────────────────────────── */}
      {!selectionMode && !panel && !showProfile && (
        <button
          onClick={() => setPanel("newChat")}
          className="absolute bottom-24 right-4 z-20 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition hover:brightness-110 active:scale-95 md:bottom-5"
          aria-label={t('newMessage')}
          title={t('newMessage')}
        >
          <Pencil className="size-6" />
        </button>
      )}

      {panel === "newChat" && (
        <NewChatPanel contacts={contacts} onClose={() => setPanel(null)} onPick={openPerson} onNewGroup={() => setPanel("newGroup")} />
      )}
      {panel === "newGroup" && (
        <CreateGroupPanel contacts={contacts} onClose={() => setPanel(null)} onCreated={id => { setPanel(null); onSelectChat(id) }} />
      )}

      {/* ── Side drawer (hamburger menu) ─────────────────────────────────── */}
      {drawerOpen && (
        <div className="fixed inset-0 z-[60]" role="dialog" aria-label={t('menu')}>
          <div className="absolute inset-0 bg-black/50 animate-in fade-in duration-200" onClick={() => setDrawerOpen(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[290px] max-w-[85vw] flex-col bg-card shadow-2xl animate-in slide-in-from-left duration-200">
            <div className="flex flex-col gap-3 px-5 pb-4 pt-6">
              <UserAvatar id={currentUser?.uid} name={userName} photoURL={currentUser?.photoURL} size={64} />
              <div className="min-w-0">
                <p className="truncate text-base font-semibold">{userName}</p>
                {currentUser?.username && <p className="truncate text-sm text-muted-foreground">@{currentUser.username}</p>}
              </div>
            </div>
            <div className="border-t border-border py-2">
              <DrawerItem icon={<Users className="size-5" />} label={t('newGroup')} onClick={() => { setDrawerOpen(false); setPanel("newGroup") }} />
              <DrawerItem icon={<UserPlus className="size-5" />} label={t('newMessage')} onClick={() => { setDrawerOpen(false); setPanel("newChat") }} />
              <DrawerItem icon={<SettingsIcon className="size-5" />} label={t('settings')} onClick={() => { setDrawerOpen(false); setShowProfile(true) }} />
              <button
                role="switch"
                aria-checked={isDark}
                onClick={() => setTheme(isDark ? "light" : "dark")}
                className="flex w-full items-center gap-6 px-5 py-3 text-left text-[15px] hover:bg-accent/60 focus-visible:bg-accent/60 focus:outline-none"
              >
                <Moon className="size-5 text-muted-foreground" />
                <span className="flex-1">{t('nightMode')}</span>
                <span className={cn(
                  "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-200",
                  isDark ? "bg-primary" : "bg-muted-foreground/35",
                )}>
                  <span className={cn(
                    "absolute left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
                    isDark ? "translate-x-4" : "translate-x-0",
                  )} />
                </span>
              </button>
            </div>
            <div className="mt-auto border-t border-border py-2">
              <DrawerItem icon={<LogOut className="size-5" />} label={t('logOut')} danger onClick={() => { setDrawerOpen(false); logout() }} />
              <p className="px-5 pb-2 pt-1 text-xs text-muted-foreground">VoidTalk · end-to-end encrypted</p>
            </div>
          </div>
        </div>
      )}

      {showProfile && (
        <ProfileSettings
          onClose={() => setShowProfile(false)}
          onGoToStarredMessage={(chatId, messageId) => { setShowProfile(false); onGoToStarredMessage?.(chatId, messageId) }}
        />
      )}
    </aside>
  )
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="mt-1 px-4 pb-1 pt-2 text-[13px] font-medium text-muted-foreground">{children}</div>
}

function IconAction({ children, label, onClick, danger }: { children: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} title={label} aria-label={label}
      className={cn("flex size-10 items-center justify-center rounded-full hover:bg-accent", danger ? "text-red-500" : "text-muted-foreground")}>
      {children}
    </button>
  )
}

function DrawerItem({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} className={cn("flex w-full items-center gap-6 px-5 py-3 text-left text-[15px] hover:bg-accent/60", danger && "text-red-500")}>
      <span className={danger ? "" : "text-muted-foreground"}>{icon}</span>
      {label}
    </button>
  )
}

function Highlight({ text, query }: { text: string; query: string }) {
  const i = text.toLowerCase().indexOf(query)
  if (i < 0 || !query) return <>{text}</>
  const start = Math.max(0, i - 20)
  return (
    <>
      {start > 0 && "…"}{text.slice(start, i)}
      <span className="font-semibold text-primary">{text.slice(i, i + query.length)}</span>
      {text.slice(i + query.length)}
    </>
  )
}

function ChatListItem({
  chat, isActive, onClick, selectionMode, isSelected, onSelect, onToggleMute, onClearChatHistory, onDeleteChat,
}: {
  chat: Chat
  isActive: boolean
  onClick: () => void
  selectionMode: boolean
  isSelected: boolean
  onSelect: () => void
  onToggleMute: () => void
  onClearChatHistory: () => void
  onDeleteChat: () => void
}) {
  const { t } = useLanguage()
  const touch = isTouchDevice()
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressed = useRef(false)
  const isGroup = chat.type === "group"
  const last = chat.messages?.[chat.messages.length - 1]
  const lastIsCall = last?.systemType?.startsWith("call_")
  const lastIsVoice = last?.fileType?.startsWith("audio/")
  const online = !isGroup && chat.user.status === "online"

  const clearTimer = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null } }

  const row = (
    <button
      onClick={() => {
        if (longPressed.current) { longPressed.current = false; return }
        onClick()
      }}
      onPointerDown={e => {
        if (e.pointerType !== "touch") return
        longPressed.current = false
        clearTimer()
        pressTimer.current = setTimeout(() => {
          longPressed.current = true
          navigator.vibrate?.(30)
          onSelect()
        }, 450)
      }}
      onPointerUp={clearTimer}
      onPointerMove={clearTimer}
      onPointerCancel={clearTimer}
      onContextMenu={e => { if (touch) e.preventDefault() }}
      className={cn(
        "flex w-full items-center gap-3 overflow-hidden rounded-xl px-2.5 py-2 text-left transition-colors select-none",
        isSelected ? "bg-primary/15" : isActive ? "bg-primary text-primary-foreground" : "hover:bg-accent/60",
      )}
    >
      <div className="relative">
        <UserAvatar id={isGroup ? chat.id : chat.user.id} name={chat.user.name} photoURL={chat.user.photoURL} size={54} online={online && !isActive} group={isGroup} />
        {selectionMode && (
          <span className={cn(
            "absolute -bottom-0.5 -right-0.5 flex size-[22px] items-center justify-center rounded-full border-2 border-card transition-transform",
            isSelected ? "scale-100 bg-primary" : "scale-0",
          )}>
            <Check className="size-3.5 text-primary-foreground" strokeWidth={3} />
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          {isGroup && <Users className={cn("size-4 shrink-0", isActive ? "text-primary-foreground" : "text-muted-foreground")} />}
          <span className="truncate text-[15px] font-semibold">{chat.user.name}</span>
          {chat.muted && <VolumeX className={cn("size-3.5 shrink-0", isActive ? "text-primary-foreground/80" : "text-muted-foreground")} />}
          <span className={cn("ml-auto flex shrink-0 items-center gap-1 pl-1 text-xs", isActive ? "text-primary-foreground/80" : "text-muted-foreground")}>
            {chat.lastFromMe && !lastIsCall && (
              last?.status === "read"
                ? <CheckCheck className={cn("size-4", isActive ? "text-primary-foreground" : "text-primary")} />
                : <Check className="size-4" />
            )}
            {chat.lastMessageTime}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <p className={cn("min-w-0 flex-1 truncate text-sm", isActive ? "text-primary-foreground/85" : "text-muted-foreground")}>
            {chat.typing ? (
              <span className={isActive ? "" : "text-primary"}>{t('typing')}</span>
            ) : (
              <>
                {chat.lastSenderName && (
                  <span className={isActive ? "text-primary-foreground" : "text-foreground"}>{chat.lastSenderName}: </span>
                )}
                {lastIsCall ? (
                  <span className="inline-flex items-center gap-1"><Phone className="size-3.5" />{t('call')}</span>
                ) : lastIsVoice && !last?.text ? (
                  <span className="inline-flex items-center gap-1"><Mic className="size-3.5" />{t('voiceMessage')}</span>
                ) : (
                  chat.lastMessage
                )}
              </>
            )}
          </p>
          {chat.unreadCount > 0 && (
            <span className={cn(
              "flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold",
              isActive ? "bg-primary-foreground text-primary" : chat.muted ? "bg-muted-foreground/50 text-background" : "bg-primary text-primary-foreground",
            )}>
              {chat.unreadCount > 999 ? "999+" : chat.unreadCount}
            </span>
          )}
        </div>
      </div>
    </button>
  )

  if (touch) return row

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={onSelect}><CheckCircle2 className="mr-2 size-4" />{t('select')}</ContextMenuItem>
        <ContextMenuItem onClick={onToggleMute}>
          {chat.muted ? <Volume2 className="mr-2 size-4" /> : <VolumeX className="mr-2 size-4" />}
          {chat.muted ? t('unmuteNotifications') : t('muteNotifications')}
        </ContextMenuItem>
        <ContextMenuItem onClick={onClearChatHistory}><Eraser className="mr-2 size-4" />{t('clearHistory')}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={onDeleteChat} variant="destructive"><Trash2 className="mr-2 size-4" />{t('deleteChat')}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
