"use client"

import { Phone, Video, Search, MoreVertical, ArrowLeft, BellOff, BellRing, ChevronUp, ChevronDown, Info, Eraser, Trash2, Ban, Flag, X, ShieldCheck, PanelRight } from "lucide-react"
import { UserAvatar } from "./UserAvatar"
import { useLanguage } from "../contexts/LanguageContext"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useState, useEffect } from "react"
import { cn } from "@/lib/utils"
import { useCall } from "../contexts/CallContext"
import toast from "react-hot-toast"

interface ChatHeaderProps {
  user: { id: string; name: string; avatar?: string; status?: string; lastSeen?: string; photoURL?: string }
  typing?: boolean
  isMuted?: boolean
  messages?: any[]
  members?: Array<{ uid: string; name: string; photoURL?: string }>
  searchQuery?: string
  onSearchChange?: (query: string) => void
  onToggleMute?: () => void
  onBack?: () => void
  matchCount?: number
  currentMatchIndex?: number
  onPrevMatch?: () => void
  onNextMatch?: () => void
  activeChatId?: string | null
  isGroup?: boolean
  isAdmin?: boolean
  /** Open/close the contact or group info panel. */
  onOpenInfo?: () => void
  infoOpen?: boolean
  /** Incremented to open the in-chat search bar from outside. */
  openSearchSignal?: number
  onClearHistory?: () => void
  onBlockUser?: () => void
  onDeleteChat?: () => void
  isBlocked?: boolean
  onReport?: () => void
  onOpenEncryption?: () => void
}

export function ChatHeader({ user, typing, isMuted, messages = [], members = [], searchQuery = "", onSearchChange, onToggleMute, onBack, matchCount, currentMatchIndex, onPrevMatch, onNextMatch, activeChatId, isGroup, isAdmin, onOpenInfo, infoOpen, openSearchSignal, onClearHistory, onBlockUser, onReport, onDeleteChat, isBlocked, onOpenEncryption }: ChatHeaderProps) {
  const { startCall, startGroupCall, joinGroupCall, activeGroupCalls, callData } = useCall()
  const liveCall = activeChatId ? activeGroupCalls[activeChatId] : undefined
  const inLiveCall = !!liveCall && callData?.callId === liveCall.callId
  const { t, lang } = useLanguage()
  const [isSearchOpen, setIsSearchOpen] = useState(false)

  // Automatically open the search bar if a query is passed in (e.g. from global search)
  useEffect(() => {
    if (searchQuery) {
      setIsSearchOpen(true)
    }
  }, [searchQuery])

  useEffect(() => {
    if (openSearchSignal) setIsSearchOpen(true)
  }, [openSearchSignal])

  const handleVoiceCall = async () => {
    if (isGroup) {
      if (members.length === 0) {
        toast('No members to call.', { icon: 'ℹ️' })
        return
      }
      await startGroupCall(members, user.name, activeChatId, 'audio')
      return
    }
    await startCall(user.id, user.name, user.photoURL, 'audio', activeChatId);
  }

  const handleVideoCall = async () => {
    if (isGroup) {
      if (members.length === 0) {
        toast('No members to call.', { icon: 'ℹ️' })
        return
      }
      await startGroupCall(members, user.name, activeChatId, 'video')
      return
    }
    await startCall(user.id, user.name, user.photoURL, 'video', activeChatId);
  }

  const statusText = isGroup
    ? `${members.length} ${lang === 'RU' ? 'участников' : members.length === 1 ? 'member' : 'members'}`
    : typing
      ? t('typing')
      : user.status === "online"
        ? (lang === 'RU' ? 'в сети' : 'online')
        : user.status || ""

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-card px-1.5 md:gap-2 md:px-3">
        {onBack && (
          <button onClick={onBack} className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent md:hidden" aria-label="Back to chats">
            <ArrowLeft className="size-5" />
          </button>
        )}

        <button
          onClick={() => onOpenInfo?.()}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-1 text-left transition-colors hover:bg-accent/40"
        >
          <UserAvatar id={isGroup ? activeChatId || user.id : user.id} name={user.name} photoURL={user.photoURL} size={42} group={isGroup} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-semibold leading-tight text-card-foreground">{user.name}</h2>
            <p className={cn("truncate text-[13px] leading-tight",
              !isGroup && (typing || user.status === "online") ? "text-primary" : "text-muted-foreground")}>
              {statusText}
            </p>
          </div>
        </button>

        <div className="flex shrink-0 items-center">
          <HeaderButton onClick={handleVoiceCall} label="Voice call"><Phone className="size-5" /></HeaderButton>
          <HeaderButton onClick={handleVideoCall} label="Video call" className="hidden sm:flex"><Video className="size-5" /></HeaderButton>
          <HeaderButton
            onClick={() => { setIsSearchOpen(!isSearchOpen); if (isSearchOpen) onSearchChange?.("") }}
            label={t('searchInChat')}
            className={cn("hidden sm:flex", isSearchOpen && "bg-accent text-foreground")}
          ><Search className="size-5" /></HeaderButton>
          <HeaderButton onClick={() => onOpenInfo?.()} label={isGroup ? t('groupInfo') : t('viewProfile')}
            className={cn("hidden xl:flex", infoOpen && "bg-accent text-primary")}><PanelRight className="size-5" /></HeaderButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent" aria-label="More options">
                <MoreVertical className="size-5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={() => onOpenInfo?.()} className="gap-3">
                <Info className="size-4" />{isGroup ? t('groupInfo') : t('viewProfile')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setIsSearchOpen(true)} className="gap-3 sm:hidden">
                <Search className="size-4" />{t('searchInChat')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleVideoCall} className="gap-3 sm:hidden">
                <Video className="size-4" />Video call
              </DropdownMenuItem>
              {onOpenEncryption && (
                <DropdownMenuItem onClick={onOpenEncryption} className="gap-3">
                  <ShieldCheck className="size-4" />{lang === 'RU' ? 'Шифрование' : 'Encryption'}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onToggleMute} className="gap-3">
                {isMuted ? <BellRing className="size-4" /> : <BellOff className="size-4" />}
                {isMuted ? t('unmuteNotifications') : t('muteNotifications')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onClearHistory} className="gap-3">
                <Eraser className="size-4" />{t('clearHistory')}
              </DropdownMenuItem>
              {!isGroup && (
                <DropdownMenuItem onClick={onBlockUser} className="gap-3">
                  <Ban className="size-4" />{isBlocked ? t('unblockUser') : t('blockUser')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onReport} className="gap-3">
                <Flag className="size-4" />{t('report')}
              </DropdownMenuItem>
              {(!isGroup || isAdmin) && onDeleteChat && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={onDeleteChat} variant="destructive" className="gap-3">
                    <Trash2 className="size-4" />{t('deleteChat')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* A group call is running in this chat: Telegram-style join bar */}
      {liveCall && !inLiveCall && (
        <div className="flex items-center gap-3 border-b border-border bg-card px-3 py-1.5 animate-in fade-in slide-in-from-top-1 duration-200 md:px-4">
          <span className="relative flex size-2.5 shrink-0">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#3fc35a] opacity-60" />
            <span className="relative inline-flex size-2.5 rounded-full bg-[#3fc35a]" />
          </span>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[14px] font-medium">
              {liveCall.callType === 'video' ? (lang === 'RU' ? 'Видеочат' : 'Video chat') : (lang === 'RU' ? 'Голосовой чат' : 'Voice chat')}
            </div>
            <div className="truncate text-[12.5px] text-muted-foreground">
              {lang === 'RU' ? `участников: ${liveCall.joined.length}` : `${liveCall.joined.length} ${liveCall.joined.length === 1 ? 'participant' : 'participants'}`}
            </div>
          </div>
          <button
            onClick={() => joinGroupCall(liveCall.callId)}
            className="rounded-full bg-primary px-4 py-1 text-[13px] font-semibold uppercase tracking-wide text-primary-foreground hover:bg-primary/90"
          >
            {lang === 'RU' ? 'Войти' : 'Join'}
          </button>
        </div>
      )}

      {/* Expanded Search Bar */}
      {isSearchOpen && (
        <div className="border-b border-border bg-card/50 px-3 py-2 md:px-4 flex items-center justify-between gap-2 slide-in-from-top-2 animate-in fade-in duration-200">
          <div className="flex-1 flex items-center gap-2">
            <Search className="size-4 text-muted-foreground shrink-0" />
            <input
              type="text"
              autoFocus
              placeholder="Search messages..."
              value={searchQuery}
              onChange={(e) => onSearchChange?.(e.target.value)}
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          {searchQuery && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
              <span className="mr-1">{matchCount && matchCount > 0 ? (currentMatchIndex ?? 0) + 1 : 0} of {matchCount || 0}</span>
              <button onClick={onPrevMatch} disabled={(currentMatchIndex ?? 0) <= 0} className="p-1 hover:bg-accent rounded disabled:opacity-50 transition-opacity">
                <ChevronUp className="size-4" />
              </button>
              <button onClick={onNextMatch} disabled={(currentMatchIndex ?? 0) >= (matchCount ?? 0) - 1} className="p-1 hover:bg-accent rounded disabled:opacity-50 transition-opacity">
                <ChevronDown className="size-4" />
              </button>
            </div>
          )}
          <button onClick={() => { setIsSearchOpen(false); onSearchChange?.("") }} className="p-1 hover:bg-accent rounded-full text-muted-foreground" aria-label="Close search">
            <X className="size-4" />
          </button>
        </div>
      )}

    </>
  )
}

function HeaderButton({ children, onClick, label, className }: { children: React.ReactNode; onClick: () => void; label: string; className?: string }) {
  return (
    <button onClick={onClick} aria-label={label} title={label}
      className={cn("flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent", className)}>
      {children}
    </button>
  )
}
