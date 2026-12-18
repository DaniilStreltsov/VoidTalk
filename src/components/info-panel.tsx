/**
 * Telegram-style "User Info" / "Group Info" panel.
 *
 * Desktop (xl+): a column on the right of the chat. Tablet: slides over the
 * right side. Mobile: a full-screen page.
 */
import { useMemo, useRef, useState } from "react"
import {
  AtSign, Ban, Bell, BellOff, Camera, Check, Download, Eraser, FileText, Flag, Info, Link2, Loader2,
  LogOut, MessageCircle, Mic, MoreVertical, Pencil, Phone, Play, Search, ShieldAlert, ShieldCheck,
  ShieldQuestion, Trash2, UserPlus, Video, X,
} from "lucide-react"
import toast from "react-hot-toast"
import { cn } from "@/lib/utils"
import { formatLastSeen, isOnline } from "@/lib/chat-ui"
import { useFileSrc, loadFileSrc } from "@/lib/encryptedFiles"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { UserAvatar } from "./UserAvatar"
import { usePeerTrust } from "./EncryptionInfo"
import { PanelTopBar, Section, Row, ToggleRow, ActionTile } from "./panel-ui"
import { useLanguage } from "../contexts/LanguageContext"
import { useAuth } from "../contexts/AuthContext"
import { useUserSearch, nameOf } from "../hooks/useUserSearch"

export interface InfoMember { uid: string; name: string; photoURL?: string; lastSeenMs?: number; username?: string }

interface BaseProps {
  chatId: string
  title: string
  photoURL?: string
  muted: boolean
  messages: any[]
  onClose: () => void
  onToggleMute: () => void
  onCall: (type: "audio" | "video") => void
  onSearch: () => void
  onOpenEncryption: () => void
  onJumpToMessage: (messageId: string) => void
  onReport: () => void
  onClearHistory: () => void
}

interface UserProps extends BaseProps {
  kind: "user"
  peerUid: string
  username?: string
  bio?: string
  lastSeenMs?: number
  isSelf?: boolean
  isBlocked: boolean
  onBlock: () => void
  onDeleteChat: () => void
}

interface GroupProps extends BaseProps {
  kind: "group"
  members: InfoMember[]
  admins: string[]
  keyVersion?: number
  contacts: InfoMember[]
  onOpenMember: (m: InfoMember) => void
  onRename: (name: string) => Promise<void>
  onChangePhoto: (file: File) => Promise<void>
  onMakeAdmin: (uid: string) => Promise<void>
  onRemoveAdmin: (uid: string) => Promise<void>
  onRemoveMember: (uid: string) => Promise<void>
  onAddMember: (m: InfoMember) => Promise<void>
  onLeave: () => void
  onDeleteGroup: () => void
}

export type InfoPanelProps = UserProps | GroupProps

const shell = "fixed inset-0 z-50 flex flex-col bg-background animate-in slide-in-from-right-8 fade-in duration-200 " +
  "md:left-auto md:w-[380px] md:border-l md:border-border md:shadow-2xl " +
  "xl:static xl:z-auto xl:h-full xl:w-[380px] xl:shrink-0 xl:shadow-none xl:animate-none"

export function InfoPanel(props: InfoPanelProps) {
  const [view, setView] = useState<"main" | "add">("main")
  if (props.kind === "group" && view === "add") {
    return (
      <aside className={shell} aria-label="Add members">
        <AddMembersView {...props} onBack={() => setView("main")} />
      </aside>
    )
  }
  return (
    <aside className={shell} aria-label={props.kind === "group" ? "Group info" : "User info"}>
      <MainView {...props} onAddMembers={() => setView("add")} />
    </aside>
  )
}

// ── Main view ───────────────────────────────────────────────────────────────

function MainView(props: InfoPanelProps & { onAddMembers: () => void }) {
  const { lang } = useLanguage()
  const { currentUser } = useAuth() as any
  const ru = lang === "RU"
  const isGroup = props.kind === "group"
  const me = currentUser?.uid
  const iAmAdmin = isGroup && props.admins.includes(me)

  const [editing, setEditing] = useState(false)
  const [nameInput, setNameInput] = useState(props.title)
  const [saving, setSaving] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const photoRef = useRef<HTMLInputElement>(null)

  let subtitle: string
  let online = false
  if (props.kind === "group") {
    const onlineCount = props.members.filter(m => m.uid === me || isOnline(m.lastSeenMs)).length
    subtitle = `${props.members.length} ${ru ? "участников" : props.members.length === 1 ? "member" : "members"}`
      + (onlineCount > 1 ? `, ${onlineCount} ${ru ? "в сети" : "online"}` : "")
  } else if (props.isSelf) {
    subtitle = ru ? "ваши заметки" : "your cloud notes"
  } else {
    online = isOnline(props.lastSeenMs)
    subtitle = formatLastSeen(props.lastSeenMs, lang)
  }

  const saveName = async () => {
    if (props.kind !== "group") return
    const name = nameInput.trim()
    if (!name || name === props.title) { setEditing(false); return }
    setSaving(true)
    try { await props.onRename(name.slice(0, 64)); setEditing(false) } finally { setSaving(false) }
  }

  const changePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file || props.kind !== "group") return
    if (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024) { toast.error("Choose an image under 5 MB"); return }
    setPhotoBusy(true)
    try { await props.onChangePhoto(file) } finally { setPhotoBusy(false) }
  }

  return (
    <>
      <PanelTopBar
        title={isGroup ? (ru ? "Информация о группе" : "Group Info") : (ru ? "Информация" : "User Info")}
        onBack={props.onClose}
        close
        right={iAmAdmin && !editing ? (
          <button onClick={() => { setNameInput(props.title); setEditing(true) }} aria-label="Edit"
            className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent">
            <Pencil className="size-5" />
          </button>
        ) : undefined}
      />

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-6">
        {/* ── Photo, name, status ─────────────────────────────────────── */}
        <section className="flex flex-col items-center bg-card px-4 pb-4 pt-6 text-center">
          <div className="relative">
            <UserAvatar id={isGroup ? props.chatId : (props as UserProps).peerUid} name={props.title}
              photoURL={props.photoURL} size={112} group={isGroup} saved={props.kind === "user" && props.isSelf} />
            {iAmAdmin && (
              <>
                <input ref={photoRef} type="file" accept="image/*" className="hidden" onChange={changePhoto} />
                <button onClick={() => photoRef.current?.click()} aria-label={ru ? "Сменить фото" : "Change photo"}
                  className="absolute bottom-0 right-0 flex size-9 items-center justify-center rounded-full border-[3px] border-card bg-primary text-primary-foreground shadow hover:brightness-110">
                  {photoBusy ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
                </button>
              </>
            )}
          </div>

          {editing ? (
            <div className="mt-4 flex w-full max-w-xs items-center gap-2">
              <input autoFocus value={nameInput} maxLength={64} onChange={e => setNameInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") saveName(); if (e.key === "Escape") setEditing(false) }}
                className="h-10 min-w-0 flex-1 border-b-2 border-primary bg-transparent text-center text-lg font-semibold outline-none" />
              <button onClick={() => setEditing(false)} aria-label="Cancel" className="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-accent"><X className="size-5" /></button>
              <button onClick={saveName} disabled={saving} aria-label="Save" className="flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-60">
                {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-5" />}
              </button>
            </div>
          ) : (
            <h1 className="mt-4 max-w-full break-words text-xl font-semibold leading-tight">{props.title}</h1>
          )}
          <p className={cn("mt-1 text-sm", online ? "text-primary" : "text-muted-foreground")}>{subtitle}</p>

          {/* Quick actions */}
          <div className="mt-5 flex w-full gap-2">
            <ActionTile icon={<MessageCircle />} label={ru ? "Чат" : "Message"} onClick={props.onClose} />
            <ActionTile icon={props.muted ? <Bell /> : <BellOff />} label={props.muted ? (ru ? "Вкл. звук" : "Unmute") : (ru ? "Без звука" : "Mute")} onClick={props.onToggleMute} />
            {!(props.kind === "user" && props.isSelf) && (
              <>
                <ActionTile icon={<Phone />} label={ru ? "Звонок" : "Call"} onClick={() => props.onCall("audio")} />
                <ActionTile icon={<Video />} label={ru ? "Видео" : "Video"} onClick={() => props.onCall("video")} />
              </>
            )}
            <ActionTile icon={<Search />} label={ru ? "Поиск" : "Search"} onClick={props.onSearch} />
          </div>
        </section>

        {/* ── Info ─────────────────────────────────────────────────────── */}
        <Section>
          {props.kind === "user" && props.bio && (
            <Row icon={<Info />} label={ru ? "О себе" : "Bio"}><span className="whitespace-pre-wrap">{props.bio}</span></Row>
          )}
          {props.kind === "user" && props.username && (
            <Row icon={<AtSign />} label={ru ? "Имя пользователя" : "Username"}
              onClick={() => { navigator.clipboard?.writeText("@" + props.username); toast.success(ru ? "Скопировано" : "Username copied") }}>
              @{props.username}
            </Row>
          )}
          {props.kind === "user" && !props.isSelf && <TrustRow peerUid={props.peerUid} onClick={props.onOpenEncryption} />}
          {props.kind === "group" && (
            <Row icon={<ShieldCheck />} onClick={props.onOpenEncryption}
              label={props.keyVersion != null ? `${ru ? "Версия ключа" : "Key version"} ${props.keyVersion}` : (ru ? "Сквозное шифрование" : "End-to-end encrypted")}>
              {ru ? "Шифрование" : "Encryption"}
            </Row>
          )}
          <ToggleRow icon={<Bell />} checked={!props.muted} onChange={props.onToggleMute}
            label={props.muted ? (ru ? "Выключены" : "Off") : (ru ? "Включены" : "On")}>
            {ru ? "Уведомления" : "Notifications"}
          </ToggleRow>
        </Section>

        {/* ── Members ──────────────────────────────────────────────────── */}
        {props.kind === "group" && <MembersSection {...props} iAmAdmin={iAmAdmin} me={me} onAddMembers={props.onAddMembers} />}

        {/* ── Shared media ─────────────────────────────────────────────── */}
        <SharedMedia messages={props.messages} onJump={props.onJumpToMessage} />

        {/* ── Danger zone ──────────────────────────────────────────────── */}
        <Section>
          <Row icon={<Eraser />} onClick={props.onClearHistory}>{ru ? "Очистить историю" : "Clear history"}</Row>
          {!(props.kind === "user" && props.isSelf) && (
            <Row icon={<Flag />} onClick={props.onReport}>{ru ? "Пожаловаться" : "Report"}</Row>
          )}
          {props.kind === "user" ? (
            <>
              {!props.isSelf && (
                <Row icon={<Ban />} danger onClick={props.onBlock}>
                  {props.isBlocked ? (ru ? "Разблокировать" : "Unblock user") : (ru ? "Заблокировать" : "Block user")}
                </Row>
              )}
              <Row icon={<Trash2 />} danger onClick={props.onDeleteChat}>{ru ? "Удалить чат" : "Delete chat"}</Row>
            </>
          ) : (
            <>
              <Row icon={<LogOut />} danger onClick={props.onLeave}>{ru ? "Покинуть группу" : "Leave group"}</Row>
              {iAmAdmin && <Row icon={<Trash2 />} danger onClick={props.onDeleteGroup}>{ru ? "Удалить группу" : "Delete group"}</Row>}
            </>
          )}
        </Section>
      </div>
    </>
  )
}

function TrustRow({ peerUid, onClick }: { peerUid: string; onClick: () => void }) {
  const { lang } = useLanguage()
  const ru = lang === "RU"
  const trust = usePeerTrust(peerUid)
  const state = trust?.state
  const icon = state === "changed" ? <ShieldAlert className="!text-amber-500" />
    : state === "no-keys" ? <ShieldQuestion />
    : <ShieldCheck className={state === "verified" ? "!text-green-500" : undefined} />
  const label = !trust ? "…"
    : state === "verified" ? (ru ? "Проверено" : "Verified")
    : state === "changed" ? (ru ? "Код безопасности изменился" : "Security code changed")
    : state === "no-keys" ? (ru ? "Шифрование не настроено" : "Encryption not set up yet")
    : (ru ? "Не проверено · сравните код" : "Not verified · compare security code")
  return <Row icon={icon} label={label} onClick={onClick}>{ru ? "Шифрование" : "Encryption"}</Row>
}

// ── Members ─────────────────────────────────────────────────────────────────

function MembersSection(props: GroupProps & { iAmAdmin: boolean; me: string; onAddMembers: () => void }) {
  const { lang } = useLanguage()
  const ru = lang === "RU"
  const owner = props.admins[0]
  // Me first, then admins, then online people, then by name.
  const sorted = useMemo(() => [...props.members].sort((a, b) => {
    const rank = (m: InfoMember) => (m.uid === props.me ? 0 : props.admins.includes(m.uid) ? 1 : isOnline(m.lastSeenMs) ? 2 : 3)
    return rank(a) - rank(b) || a.name.localeCompare(b.name)
  }), [props.members, props.admins, props.me])

  return (
    <Section title={`${props.members.length} ${ru ? "участников" : props.members.length === 1 ? "member" : "members"}`}>
      {props.iAmAdmin && (
        <button onClick={props.onAddMembers} className="flex w-full items-center gap-4 px-4 py-2 text-left text-primary hover:bg-accent/60">
          <span className="flex size-[42px] items-center justify-center"><UserPlus className="size-[22px]" /></span>
          <span className="text-[15px] font-medium">{ru ? "Добавить участников" : "Add members"}</span>
        </button>
      )}
      {sorted.map(m => {
        const self = m.uid === props.me
        const admin = props.admins.includes(m.uid)
        const memberOnline = self || isOnline(m.lastSeenMs)
        return (
          <div key={m.uid} className="group/member flex items-center hover:bg-accent/60">
            <button disabled={self} onClick={() => props.onOpenMember(m)}
              className="flex min-w-0 flex-1 items-center gap-4 py-1.5 pl-4 text-left disabled:cursor-default">
              <UserAvatar id={m.uid} name={m.name} photoURL={m.photoURL} size={42} online={!self && memberOnline} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{m.name}{self && <span className="text-muted-foreground"> ({ru ? "вы" : "you"})</span>}</span>
                <span className={cn("block truncate text-[13px]", memberOnline ? "text-primary" : "text-muted-foreground")}>
                  {self ? (ru ? "в сети" : "online") : formatLastSeen(m.lastSeenMs, lang)}
                </span>
              </span>
              {admin && <span className="shrink-0 pr-1 text-[12px] text-muted-foreground">{m.uid === owner ? (ru ? "владелец" : "owner") : (ru ? "админ" : "admin")}</span>}
            </button>
            <div className="w-11 shrink-0 pr-1">
              {props.iAmAdmin && !self && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button aria-label="Member options"
                      className="flex size-9 items-center justify-center rounded-full text-muted-foreground opacity-100 hover:bg-accent md:opacity-0 md:group-hover/member:opacity-100 md:data-[state=open]:opacity-100">
                      <MoreVertical className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={() => props.onOpenMember(m)} className="gap-3"><MessageCircle />{ru ? "Написать" : "Send message"}</DropdownMenuItem>
                    {admin ? (
                      <DropdownMenuItem onClick={() => props.onRemoveAdmin(m.uid)} className="gap-3"><ShieldQuestion />{ru ? "Снять админа" : "Dismiss admin"}</DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onClick={() => props.onMakeAdmin(m.uid)} className="gap-3"><ShieldCheck />{ru ? "Сделать админом" : "Make admin"}</DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => props.onRemoveMember(m.uid)} className="gap-3"><Trash2 />{ru ? "Удалить из группы" : "Remove from group"}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        )
      })}
    </Section>
  )
}

function AddMembersView(props: GroupProps & { onBack: () => void }) {
  const { lang } = useLanguage()
  const ru = lang === "RU"
  const { currentUser } = useAuth() as any
  const [term, setTerm] = useState("")
  const [busy, setBusy] = useState<string | null>(null)
  const [added, setAdded] = useState<Set<string>>(new Set())
  const { results, loading } = useUserSearch(term, currentUser?.uid)
  const memberIds = new Set(props.members.map(m => m.uid))
  const q = term.trim().replace(/^@/, "").toLowerCase()
  const contacts = props.contacts.filter(c => !memberIds.has(c.uid) && (!q || c.name.toLowerCase().includes(q)))
  const contactIds = new Set(contacts.map(c => c.uid))
  const global: InfoMember[] = results
    .filter(r => !memberIds.has(r.uid) && !contactIds.has(r.uid))
    .map(r => ({ uid: r.uid, name: nameOf(r), photoURL: r.photoURL, username: r.username }))

  const add = async (m: InfoMember) => {
    setBusy(m.uid)
    try {
      await props.onAddMember(m)
      setAdded(s => new Set(s).add(m.uid))
      toast.success(`${m.name} ${ru ? "добавлен(а)" : "added"}`)
    } catch {
      toast.error(ru ? "Не удалось добавить" : "Failed to add member")
    } finally { setBusy(null) }
  }

  const row = (m: InfoMember) => (
    <div key={m.uid} className="flex items-center gap-4 px-4 py-1.5">
      <UserAvatar id={m.uid} name={m.name} photoURL={m.photoURL} size={42} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{m.name}</span>
        <span className="block truncate text-[13px] text-muted-foreground">{m.username ? `@${m.username}` : formatLastSeen(m.lastSeenMs, lang)}</span>
      </span>
      {added.has(m.uid) ? (
        <span className="flex h-8 items-center gap-1 px-3 text-[13px] font-medium text-muted-foreground"><Check className="size-4" />{ru ? "Добавлен" : "Added"}</span>
      ) : (
        <button onClick={() => add(m)} disabled={busy === m.uid}
          className="flex h-8 min-w-[64px] items-center justify-center rounded-full bg-primary px-3.5 text-[13px] font-semibold text-primary-foreground hover:brightness-110 disabled:opacity-60">
          {busy === m.uid ? <Loader2 className="size-4 animate-spin" /> : (ru ? "Добавить" : "Add")}
        </button>
      )}
    </div>
  )

  return (
    <>
      <PanelTopBar title={ru ? "Добавить участников" : "Add members"} onBack={props.onBack} />
      <div className="border-b border-border bg-card px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input autoFocus value={term} onChange={e => setTerm(e.target.value)} placeholder={ru ? "Поиск людей" : "Search people"}
            className="h-10 w-full rounded-full bg-secondary pl-9 pr-4 text-sm outline-none ring-primary/60 placeholder:text-muted-foreground focus:ring-2" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-6 pt-2">
        {contacts.length > 0 && <Section title={ru ? "Контакты" : "Contacts"}>{contacts.map(row)}</Section>}
        {q.length >= 2 && (global.length > 0 || loading) && (
          <Section title={ru ? "Глобальный поиск" : "Global search"}>
            {global.map(row)}
            {loading && global.length === 0 && <div className="flex justify-center py-3"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}
          </Section>
        )}
        {contacts.length === 0 && global.length === 0 && !loading && (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground">
            {q.length < 2 ? (ru ? "Введите имя или @username" : "Type a name or @username to search") : (ru ? "Никого не найдено" : "No one found")}
          </p>
        )}
      </div>
    </>
  )
}

// ── Shared media ────────────────────────────────────────────────────────────

type Tab = "media" | "files" | "voice" | "links"
const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi

function SharedMedia({ messages, onJump }: { messages: any[]; onJump: (id: string) => void }) {
  const { lang } = useLanguage()
  const ru = lang === "RU"
  const groups = useMemo(() => {
    const newest = [...messages].filter(m => !m.systemType).reverse()
    const media = newest.filter(m => m.fileUrl && /^(image|video)\//.test(m.fileType || ""))
    const voice = newest.filter(m => m.fileUrl && (m.fileType || "").startsWith("audio/"))
    const files = newest.filter(m => m.fileUrl && !/^(image|video|audio)\//.test(m.fileType || ""))
    const links: { url: string; m: any }[] = []
    for (const m of newest) {
      if (typeof m.text !== "string" || m.text.startsWith("🔒")) continue
      for (const url of m.text.match(URL_RE) || []) links.push({ url, m })
    }
    return { media, files, voice, links }
  }, [messages])

  const tabs = ([
    ["media", ru ? "Медиа" : "Media", groups.media.length],
    ["files", ru ? "Файлы" : "Files", groups.files.length],
    ["voice", ru ? "Голосовые" : "Voice", groups.voice.length],
    ["links", ru ? "Ссылки" : "Links", groups.links.length],
  ] as const).filter(t => t[2] > 0)
  const [tab, setTab] = useState<Tab | null>(null)
  const active: Tab | undefined = tabs.find(t => t[0] === tab)?.[0] ?? tabs[0]?.[0]

  if (!active) {
    return (
      <Section>
        <p className="px-4 py-4 text-center text-sm text-muted-foreground">{ru ? "Нет общих медиа" : "No shared media, files or links yet"}</p>
      </Section>
    )
  }

  return (
    <section className="bg-card">
      <div className="flex border-b border-border px-2">
        {tabs.map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
            className={cn("relative flex-1 px-2 py-3 text-[14px] font-medium transition-colors",
              active === key ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
            {label}
            {active === key && <span className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-primary" />}
          </button>
        ))}
      </div>
      {active === "media" && (
        <div className="grid grid-cols-3 gap-0.5 p-0.5">
          {groups.media.map(m => <MediaTile key={m.id} m={m} />)}
        </div>
      )}
      {active === "files" && <div className="py-1">{groups.files.map(m => <FileRow key={m.id} m={m} />)}</div>}
      {active === "voice" && (
        <div className="py-1">
          {groups.voice.map(m => (
            <button key={m.id} onClick={() => onJump(m.id)} className="flex w-full items-center gap-4 px-4 py-2 text-left hover:bg-accent/60">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"><Mic className="size-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{m.senderId === "me" ? (ru ? "Вы" : "You") : m.senderName || "User"}</span>
                <span className="block truncate text-[13px] text-muted-foreground">{fmtDate(m.rawDate, lang)}</span>
              </span>
              <Play className="size-4 text-muted-foreground" />
            </button>
          ))}
        </div>
      )}
      {active === "links" && (
        <div className="py-1">
          {groups.links.map(({ url, m }, i) => {
            let host = url
            try { host = new URL(url).hostname.replace(/^www\./, "") } catch { /* keep the raw text */ }
            return (
              <div key={m.id + i} className="flex items-center gap-4 px-4 py-2 hover:bg-accent/60">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-lg font-semibold uppercase text-primary">{host.charAt(0)}</span>
                <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium">{host}</span>
                  <span className="block truncate text-[13px] text-primary">{url}</span>
                </a>
                <button onClick={() => onJump(m.id)} aria-label={ru ? "Показать в чате" : "Show in chat"} title={ru ? "Показать в чате" : "Show in chat"}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent">
                  <Link2 className="size-4" />
                </button>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function fmtDate(d: Date | undefined, lang?: string) {
  if (!d) return ""
  return d.toLocaleDateString(lang === "RU" ? "ru-RU" : "en-US", { day: "numeric", month: "short", year: "numeric" })
    + ", " + d.toLocaleTimeString(lang === "RU" ? "ru-RU" : "en-US", { hour: "2-digit", minute: "2-digit" })
}

function fmtSize(bytes?: number) {
  if (!bytes) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Grid tile: decrypts the image/video and opens it full-size. */
function MediaTile({ m }: { m: any }) {
  const { src, failed } = useFileSrc(m)
  const [open, setOpen] = useState(false)
  const isVideo = (m.fileType || "").startsWith("video/")
  return (
    <>
      <button onClick={() => src && setOpen(true)} className="relative aspect-square overflow-hidden bg-secondary">
        {src ? (
          isVideo ? <video src={src} muted preload="metadata" className="size-full object-cover" /> : <img src={src} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          <span className="flex size-full items-center justify-center text-muted-foreground">
            {failed ? <span className="px-1 text-[10px]">🔒</span> : <Loader2 className="size-5 animate-spin" />}
          </span>
        )}
        {isVideo && src && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-9 items-center justify-center rounded-full bg-black/50 text-white"><Play className="size-4 fill-current" /></span>
          </span>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} className="flex max-w-5xl flex-col items-center border-none bg-transparent p-2 shadow-none">
          <DialogTitle className="sr-only">{m.fileName || "Media"}</DialogTitle>
          {isVideo
            ? <video src={src} controls autoPlay className="max-h-[85vh] max-w-full rounded-lg" />
            : <img src={src} alt={m.fileName || "Image"} className="max-h-[85vh] max-w-full rounded-lg object-contain" />}
          <a href={src} download={m.fileName || "media"}
            className="mt-3 flex items-center gap-2 rounded-full bg-background/80 px-4 py-2 text-sm font-medium backdrop-blur-sm hover:bg-background">
            <Download className="size-4" />Download
          </a>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Files are only downloaded and decrypted when clicked. */
function FileRow({ m }: { m: any }) {
  const { lang } = useLanguage()
  const [busy, setBusy] = useState(false)
  const ext = (m.fileName?.split(".").pop() || "file").slice(0, 4)
  const download = async () => {
    setBusy(true)
    try {
      const src = await loadFileSrc(m.fileEnc || { url: m.fileUrl, name: m.fileName, type: m.fileType })
      const a = document.createElement("a")
      a.href = src
      a.download = m.fileName || "file"
      a.rel = "noopener"
      a.click()
    } catch {
      toast.error("The file could not be decrypted")
    } finally { setBusy(false) }
  }
  return (
    <button onClick={download} className="flex w-full items-center gap-4 px-4 py-2 text-left hover:bg-accent/60">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-[11px] font-bold uppercase text-primary-foreground">
        {busy ? <Loader2 className="size-5 animate-spin" /> : ext === "file" ? <FileText className="size-5" /> : ext}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{m.fileName || "File"}</span>
        <span className="block truncate text-[13px] text-muted-foreground">
          {[fmtSize(m.fileEnc?.size || m.fileSize), fmtDate(m.rawDate, lang)].filter(Boolean).join(" · ")}
        </span>
      </span>
      <Download className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}


