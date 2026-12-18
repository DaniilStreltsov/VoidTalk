import { useMemo, useState } from "react"
import { Copy, Forward, Search, Trash2, X, Users } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { UserAvatar } from "./UserAvatar"
import { useLanguage } from "../contexts/LanguageContext"
import type { Chat } from "./chat-sidebar"

/** Replaces the composer while messages are selected (Telegram-style). */
export function SelectionBar({ count, canDelete, onCancel, onCopy, onForward, onDelete }: {
  count: number
  canDelete: boolean
  onCancel: () => void
  onCopy: () => void
  onForward: () => void
  onDelete: () => void
}) {
  const { t } = useLanguage()
  return (
    <footer className="flex h-[60px] shrink-0 items-center gap-1 border-t border-border bg-card px-2 pb-[env(safe-area-inset-bottom)] animate-in slide-in-from-bottom-2 fade-in duration-150 md:px-4">
      <button onClick={onCancel} className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label={t('cancel')}>
        <X className="size-5" />
      </button>
      <span className="flex-1 pl-1 text-[15px] font-semibold">{count} {t('selected')}</span>
      <BarButton onClick={onCopy} label={t('copy')}><Copy className="size-5" /></BarButton>
      <BarButton onClick={onForward} label={t('forward')}><Forward className="size-5" /></BarButton>
      <BarButton onClick={onDelete} label={t('delete')} danger disabled={!canDelete}><Trash2 className="size-5" /></BarButton>
    </footer>
  )
}

function BarButton({ children, label, onClick, danger, disabled }: { children: React.ReactNode; label: string; onClick: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} title={label}
      className={cn("flex h-10 items-center gap-2 rounded-full px-3 text-sm font-medium transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40",
        danger ? "text-red-500" : "text-primary")}>
      {children}<span className="hidden sm:inline">{label}</span>
    </button>
  )
}

/** "Forward to…" chat picker. */
export function ForwardDialog({ open, chats, count, onClose, onPick }: {
  open: boolean
  chats: Chat[]
  count: number
  onClose: () => void
  onPick: (chatId: string) => void
}) {
  const { t, lang } = useLanguage()
  const [q, setQ] = useState("")
  const list = useMemo(() => chats.filter(c => c.user.name.toLowerCase().includes(q.trim().toLowerCase())), [chats, q])

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) { setQ(""); onClose() } }}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[80vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <div className="px-5 pb-2 pt-5">
          <DialogTitle className="text-lg">{t('forwardTo')}</DialogTitle>
          <p className="text-sm text-muted-foreground">{count} message{count === 1 ? "" : "s"}</p>
        </div>
        <div className="relative mx-4 mb-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={t('search')}
            className="h-10 w-full rounded-full bg-secondary pl-9 pr-4 text-sm outline-none ring-primary/60 focus:ring-2" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {list.map(c => (
            <button key={c.id} onClick={() => { setQ(""); onPick(c.id) }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-accent/60">
              <UserAvatar id={c.type === "group" ? c.id : c.user.id} name={c.user.name} photoURL={c.user.photoURL} size={44} group={c.type === "group"} />
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 truncate text-[15px] font-medium">
                  {c.type === "group" && <Users className="size-4 text-muted-foreground" />}{c.user.name}
                </p>
                <p className="truncate text-[13px] text-muted-foreground">{c.type === "group" ? (lang === "RU" ? "группа" : "group") : c.user.status}</p>
              </div>
            </button>
          ))}
          {list.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t('noResults')}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
