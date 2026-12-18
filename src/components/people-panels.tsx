import { useMemo, useRef, useState } from "react"
import { addDoc, collection, serverTimestamp, updateDoc, doc } from "firebase/firestore"
import { ref, uploadBytes, getDownloadURL } from "firebase/storage"
import { ArrowLeft, ArrowRight, Camera, Check, Loader2, Search, Users, X } from "lucide-react"
import toast from "react-hot-toast"
import { db, storage } from "../firebase"
import { cn } from "@/lib/utils"
import { formatLastSeen } from "@/lib/chat-ui"
import { UserAvatar } from "./UserAvatar"
import { useAuth } from "../contexts/AuthContext"
import { useLanguage } from "../contexts/LanguageContext"
import { useUserSearch, nameOf, type FoundUser } from "../hooks/useUserSearch"

export interface Contact {
  uid: string
  name: string
  photoURL?: string
  username?: string
  lastSeenMs?: number
}

const toContact = (u: FoundUser): Contact => ({
  uid: u.uid, name: nameOf(u), photoURL: u.photoURL, username: u.username,
  lastSeenMs: u.lastSeen ? new Date(u.lastSeen).getTime() : undefined,
})

// ── Shared pieces ────────────────────────────────────────────────────────────

export function PanelHeader({ title, subtitle, onBack }: { title: string; subtitle?: string; onBack: () => void }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 px-2">
      <button onClick={onBack} className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label="Back">
        <ArrowLeft className="size-5" />
      </button>
      <div className="min-w-0">
        <h2 className="truncate text-base font-semibold leading-tight">{title}</h2>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </div>
    </header>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="bg-secondary/40 px-4 py-1.5 text-[13px] font-medium text-muted-foreground">{children}</div>
}

function PersonRow({ person, subtitle, checked, onClick }: { person: Contact; subtitle?: string; checked?: boolean; onClick: () => void }) {
  const { lang } = useLanguage()
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent/60 active:bg-accent">
      <div className="relative">
        <UserAvatar id={person.uid} name={person.name} photoURL={person.photoURL} size={44} />
        {checked !== undefined && (
          <span className={cn(
            "absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full border-2 border-card transition-all",
            checked ? "scale-100 bg-primary" : "scale-0",
          )}>
            <Check className="size-3 text-primary-foreground" strokeWidth={3} />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium">{person.name}</p>
        <p className="truncate text-[13px] text-muted-foreground">
          {subtitle ?? (person.username ? `@${person.username}` : formatLastSeen(person.lastSeenMs, lang))}
        </p>
      </div>
    </button>
  )
}

function SearchField({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <div className="relative mx-3 mb-2">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10 w-full rounded-full bg-secondary pl-9 pr-9 text-sm outline-none ring-primary/60 placeholder:text-muted-foreground focus:ring-2"
      />
      {value && (
        <button onClick={() => onChange("")} className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label="Clear">
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}

/** Contacts filtered locally + global results from Firestore. */
function usePeople(term: string, contacts: Contact[]) {
  const { currentUser } = useAuth() as any
  const { results, loading, error } = useUserSearch(term, currentUser?.uid)
  const q = term.trim().replace(/^@/, "").toLowerCase()
  const localMatches = useMemo(
    () => contacts.filter(c => !q || c.name.toLowerCase().includes(q) || c.username?.toLowerCase().includes(q)),
    [contacts, q],
  )
  const contactIds = useMemo(() => new Set(contacts.map(c => c.uid)), [contacts])
  const global = results.filter(r => !contactIds.has(r.uid)).map(toContact)
  return { localMatches, global, loading, error, q }
}

function PeopleList({ term, contacts, onPick, isChecked }: {
  term: string; contacts: Contact[]; onPick: (c: Contact) => void; isChecked?: (uid: string) => boolean
}) {
  const { t } = useLanguage()
  const { localMatches, global, loading, error, q } = usePeople(term, contacts)
  const nothing = !loading && localMatches.length === 0 && global.length === 0

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-24">
      {localMatches.length > 0 && (
        <>
          <SectionTitle>{t('contacts')}</SectionTitle>
          {localMatches.map(c => <PersonRow key={c.uid} person={c} checked={isChecked?.(c.uid)} onClick={() => onPick(c)} />)}
        </>
      )}
      {q.length >= 2 && (global.length > 0 || loading) && (
        <>
          <SectionTitle>{t('globalSearch')}</SectionTitle>
          {global.map(c => <PersonRow key={c.uid} person={c} checked={isChecked?.(c.uid)} onClick={() => onPick(c)} />)}
          {loading && global.length === 0 && (
            <div className="flex justify-center py-4"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
          )}
        </>
      )}
      {nothing && (
        <p className="px-6 py-10 text-center text-sm text-muted-foreground">
          {error ? t('searchFailed') : q.length < 2 ? t('typeToSearch') : t('noResults')}
        </p>
      )}
    </div>
  )
}

function Fab({ onClick, disabled, busy, children, label }: { onClick: () => void; disabled?: boolean; busy?: boolean; children: React.ReactNode; label: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      aria-label={label}
      className={cn(
        "absolute bottom-5 right-5 z-10 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all",
        disabled ? "pointer-events-none scale-0 opacity-0" : "scale-100 opacity-100 hover:brightness-110 active:scale-95",
      )}
    >
      {busy ? <Loader2 className="size-6 animate-spin" /> : children}
    </button>
  )
}

// ── New Message ──────────────────────────────────────────────────────────────

export function NewChatPanel({ contacts, onClose, onPick, onNewGroup }: {
  contacts: Contact[]
  onClose: () => void
  onPick: (user: Contact) => void
  onNewGroup: () => void
}) {
  const { t } = useLanguage()
  const [term, setTerm] = useState("")
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-card animate-in slide-in-from-left-4 fade-in duration-200">
      <PanelHeader title={t('newMessage')} onBack={onClose} />
      <SearchField value={term} onChange={setTerm} placeholder={t('searchPeople')} autoFocus />
      {!term && (
        <button onClick={onNewGroup} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/60">
          <span className="flex size-11 items-center justify-center rounded-full bg-primary/15 text-primary"><Users className="size-5" /></span>
          <span className="text-[15px] font-medium text-primary">{t('newGroup')}</span>
        </button>
      )}
      <PeopleList term={term} contacts={contacts} onPick={onPick} />
    </div>
  )
}

// ── New Group (2 steps, like Telegram) ───────────────────────────────────────

export function CreateGroupPanel({ contacts, onClose, onCreated }: {
  contacts: Contact[]
  onClose: () => void
  onCreated: (chatId: string) => void
}) {
  const { currentUser } = useAuth() as any
  const { t } = useLanguage()
  const [step, setStep] = useState<1 | 2>(1)
  const [term, setTerm] = useState("")
  const [selected, setSelected] = useState<Contact[]>([])
  const [name, setName] = useState("")
  const [photo, setPhoto] = useState<File | null>(null)
  const [creating, setCreating] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const photoPreview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo])

  const toggle = (c: Contact) => {
    setSelected(prev => prev.some(p => p.uid === c.uid) ? prev.filter(p => p.uid !== c.uid) : [...prev, c])
    setTerm("")
    if (!window.matchMedia("(pointer: coarse)").matches) searchRef.current?.focus()
  }

  const create = async () => {
    const groupName = name.trim()
    if (!groupName || selected.length === 0 || creating) return
    setCreating(true)
    try {
      const me = currentUser.uid
      const myName = currentUser.displayName || currentUser.username || "User"
      const participantNames: Record<string, string> = { [me]: myName }
      const participantPhotos: Record<string, string> = { [me]: currentUser.photoURL || "" }
      selected.forEach(u => { participantNames[u.uid] = u.name; participantPhotos[u.uid] = u.photoURL || "" })
      const chatRef = await addDoc(collection(db, "chats"), {
        type: "group",
        name: groupName.slice(0, 64),
        participants: [me, ...selected.map(u => u.uid)],
        participantNames,
        participantPhotos,
        admins: [me],
        mutedBy: [],
        lastMessage: "Group created",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
      if (photo) {
        try {
          const up = await uploadBytes(ref(storage, `groupAvatars/${chatRef.id}`), photo)
          await updateDoc(doc(db, "chats", chatRef.id), { photoURL: await getDownloadURL(up.ref) })
        } catch (err) {
          console.error(err)
          toast.error("Group created, but the photo could not be uploaded")
        }
      }
      onCreated(chatRef.id)
    } catch (err) {
      console.error(err)
      toast.error("Failed to create group")
      setCreating(false)
    }
  }

  if (step === 2) {
    return (
      <div className="absolute inset-0 z-30 flex flex-col bg-card animate-in slide-in-from-right-4 fade-in duration-200">
        <PanelHeader title={t('newGroup')} onBack={() => setStep(1)} />
        <div className="flex items-center gap-4 px-4 pb-4 pt-2">
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={e => {
            const f = e.target.files?.[0]
            if (f && f.type.startsWith("image/") && f.size <= 5 * 1024 * 1024) setPhoto(f)
            else if (f) toast.error("Choose an image under 5 MB")
          }} />
          <button onClick={() => fileRef.current?.click()} aria-label={t('groupPhoto')}
            className="group relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-primary-foreground">
            {photoPreview ? <img src={photoPreview} alt="" className="size-full object-cover" /> : <Camera className="size-7" />}
            {photoPreview && <span className="absolute inset-0 hidden items-center justify-center bg-black/40 group-hover:flex"><Camera className="size-6" /></span>}
          </button>
          <input
            autoFocus
            value={name}
            maxLength={64}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") create() }}
            placeholder={t('groupNameHint')}
            className="h-11 min-w-0 flex-1 border-b-2 border-border bg-transparent text-base outline-none transition-colors focus:border-primary"
          />
        </div>
        <SectionTitle>{selected.length} {t('members')}</SectionTitle>
        <div className="min-h-0 flex-1 overflow-y-auto pb-24">
          {selected.map(c => <PersonRow key={c.uid} person={c} onClick={() => {}} />)}
        </div>
        <Fab onClick={create} disabled={!name.trim()} busy={creating} label={t('create')}>
          <Check className="size-6" strokeWidth={2.5} />
        </Fab>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-card animate-in slide-in-from-left-4 fade-in duration-200">
      <PanelHeader title={t('addMembers')} subtitle={selected.length ? `${selected.length} ${t('selected')}` : undefined} onBack={onClose} />
      {/* Selected people as chips + search field, like Telegram */}
      <div className="mx-3 mb-2 flex max-h-32 flex-wrap items-center gap-1.5 overflow-y-auto rounded-2xl bg-secondary px-2 py-1.5">
        {selected.map(c => (
          <button key={c.uid} onClick={() => toggle(c)}
            className="group flex h-8 items-center gap-1.5 rounded-full bg-primary/15 pr-2.5 text-sm text-foreground hover:bg-destructive/20">
            <span className="relative">
              <UserAvatar id={c.uid} name={c.name} photoURL={c.photoURL} size={32} />
              <span className="absolute inset-0 hidden items-center justify-center rounded-full bg-destructive group-hover:flex"><X className="size-4 text-white" /></span>
            </span>
            <span className="max-w-[120px] truncate">{c.name.split(" ")[0]}</span>
          </button>
        ))}
        <input
          ref={searchRef}
          autoFocus
          value={term}
          onChange={e => setTerm(e.target.value)}
          onKeyDown={e => { if (e.key === "Backspace" && !term && selected.length) setSelected(s => s.slice(0, -1)) }}
          placeholder={selected.length ? "" : t('searchPeople')}
          className="h-8 min-w-[120px] flex-1 bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      <PeopleList term={term} contacts={contacts} onPick={toggle} isChecked={uid => selected.some(s => s.uid === uid)} />
      <Fab onClick={() => setStep(2)} disabled={selected.length === 0} label={t('next')}>
        <ArrowRight className="size-6" strokeWidth={2.5} />
      </Fab>
    </div>
  )
}
