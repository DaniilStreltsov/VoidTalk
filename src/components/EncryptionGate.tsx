import { useState } from "react"
import { ShieldCheck, Lock, KeyRound, Eye, EyeOff, Loader2, LogOut, AlertTriangle, RotateCcw } from "lucide-react"
import { useE2E } from "../contexts/CryptoContext"
import { useAuth } from "../contexts/AuthContext"
import { MIN_PASSPHRASE } from "../lib/e2e"
import { cn } from "@/lib/utils"

/**
 * Full-screen step shown until the encryption vault is open:
 *   setup  → choose a passphrase (existing keys are moved into the vault)
 *   locked → enter the passphrase on this device
 *   reset  → forgot it: start over with new keys (old messages are lost)
 */
export function EncryptionGate() {
  const e2e = useE2E()
  const { logout } = useAuth() as any
  const [mode, setMode] = useState<"normal" | "reset">("normal")

  if (e2e.status !== "setup" && e2e.status !== "locked" && e2e.status !== "error") return null

  const view = e2e.status === "error" ? "error" : mode === "reset" ? "reset" : e2e.status

  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center overflow-y-auto bg-background/95 p-4 backdrop-blur-md">
      <div className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-2xl sm:p-8">
        {view === "setup" && <SetupView hasLegacy={e2e.hasLegacyKeys} onSubmit={e2e.setupPassphrase} />}
        {view === "locked" && <UnlockView onSubmit={e2e.unlock} onForgot={() => setMode("reset")} />}
        {view === "reset" && <ResetView onSubmit={async p => { await e2e.resetEncryption(p); setMode("normal") }} onBack={() => setMode("normal")} />}
        {view === "error" && (
          <div className="text-center">
            <Header icon={<AlertTriangle className="size-7" />} title="Encryption couldn't start" tone="danger" />
            <p className="mt-3 text-sm text-muted-foreground">{e2e.error || "Something went wrong while loading your keys."}</p>
            <button onClick={() => window.location.reload()} className="mt-6 h-11 w-full rounded-xl bg-primary font-semibold text-primary-foreground hover:opacity-90">
              Try again
            </button>
          </div>
        )}
        <button onClick={() => logout()} className="mx-auto mt-5 flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <LogOut className="size-4" /> Sign out
        </button>
      </div>
    </div>
  )
}

function Header({ icon, title, tone = "primary" }: { icon: React.ReactNode; title: string; tone?: "primary" | "danger" }) {
  return (
    <div className="flex flex-col items-center text-center">
      <div className={cn("mb-4 flex size-14 items-center justify-center rounded-2xl",
        tone === "danger" ? "bg-red-500/10 text-red-500" : "bg-primary/10 text-primary")}>
        {icon}
      </div>
      <h1 className="text-xl font-bold text-card-foreground">{title}</h1>
    </div>
  )
}

function PassField({ value, onChange, placeholder, autoFocus, autoComplete }: {
  value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean; autoComplete: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        className="h-12 w-full rounded-xl border border-border bg-background pl-10 pr-11 text-[15px] outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 [&::-ms-clear]:hidden [&::-ms-reveal]:hidden"
      />
      <button type="button" onClick={() => setShow(s => !s)} tabIndex={-1}
        className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent"
        aria-label={show ? "Hide passphrase" : "Show passphrase"}>
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

function strength(p: string): { label: string; score: number } {
  let score = 0
  if (p.length >= MIN_PASSPHRASE) score++
  if (p.length >= 12) score++
  if (p.length >= 16) score++
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++
  if (/\d/.test(p) && /[^A-Za-z0-9]/.test(p)) score++
  if (/\s/.test(p.trim()) && p.length >= 14) score++
  score = Math.min(4, score)
  return { score, label: ["Too short", "Weak", "Fair", "Good", "Strong"][score] }
}

function NewPassphraseForm({ submitLabel, onSubmit }: { submitLabel: string; onSubmit: (p: string) => Promise<void> }) {
  const [pass, setPass] = useState("")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const s = strength(pass)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    if (pass.length < MIN_PASSPHRASE) return setError(`Use at least ${MIN_PASSPHRASE} characters.`)
    if (pass !== confirm) return setError("The two passphrases don't match.")
    setBusy(true)
    try { await onSubmit(pass) } catch (err: any) { setError(err?.message || "Something went wrong.") } finally { setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-3">
      <PassField value={pass} onChange={setPass} placeholder="Encryption passphrase" autoFocus autoComplete="new-password" />
      {pass && (
        <div className="flex items-center gap-2 px-1">
          <div className="flex flex-1 gap-1">
            {[1, 2, 3, 4].map(i => (
              <span key={i} className={cn("h-1.5 flex-1 rounded-full",
                i <= s.score ? (s.score <= 1 ? "bg-red-500" : s.score === 2 ? "bg-amber-500" : "bg-green-500") : "bg-border")} />
            ))}
          </div>
          <span className="w-14 text-right text-xs text-muted-foreground">{s.label}</span>
        </div>
      )}
      <PassField value={confirm} onChange={setConfirm} placeholder="Repeat passphrase" autoComplete="new-password" />
      {error && <p className="px-1 text-sm text-red-500">{error}</p>}
      <button type="submit" disabled={busy}
        className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-60">
        {busy && <Loader2 className="size-4 animate-spin" />}{busy ? "Securing your keys…" : submitLabel}
      </button>
    </form>
  )
}

function SetupView({ hasLegacy, onSubmit }: { hasLegacy: boolean; onSubmit: (p: string) => Promise<void> }) {
  return (
    <>
      <Header icon={<ShieldCheck className="size-7" />} title="Protect your messages" />
      <p className="mt-3 text-center text-sm leading-relaxed text-muted-foreground">
        Choose an <b className="text-foreground">encryption passphrase</b>. Your keys are locked with it before they're
        backed up, so only you can read your chats. Not VoidTalk, and not our cloud provider.
      </p>
      <ul className="mt-4 space-y-1.5 rounded-2xl bg-accent/50 p-3.5 text-[13px] text-muted-foreground">
        <li>• You'll need it when you sign in on a new device or after signing out.</li>
        <li>• It's different from your login password. Use a long phrase you'll remember.</li>
        <li>• <b className="text-foreground">If you forget it, your message history can't be recovered.</b></li>
        {hasLegacy && <li>• Your existing messages stay readable.</li>}
      </ul>
      <NewPassphraseForm submitLabel="Turn on encryption" onSubmit={onSubmit} />
    </>
  )
}

function UnlockView({ onSubmit, onForgot }: { onSubmit: (p: string) => Promise<void>; onForgot: () => void }) {
  const [pass, setPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pass) return
    setBusy(true); setError("")
    try { await onSubmit(pass) } catch (err: any) { setError(err?.message || "Couldn't unlock.") } finally { setBusy(false) }
  }
  return (
    <>
      <Header icon={<Lock className="size-7" />} title="Unlock your messages" />
      <p className="mt-3 text-center text-sm text-muted-foreground">
        Enter your encryption passphrase to decrypt your chats on this device.
      </p>
      <form onSubmit={submit} className="mt-6 space-y-3">
        <PassField value={pass} onChange={setPass} placeholder="Encryption passphrase" autoFocus autoComplete="current-password" />
        {error && <p className="px-1 text-sm text-red-500">{error}</p>}
        <button type="submit" disabled={busy || !pass}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-60">
          {busy && <Loader2 className="size-4 animate-spin" />}{busy ? "Unlocking…" : "Unlock"}
        </button>
      </form>
      <button onClick={onForgot} className="mx-auto mt-4 block text-sm font-medium text-primary hover:underline">
        Forgot passphrase?
      </button>
    </>
  )
}

function ResetView({ onSubmit, onBack }: { onSubmit: (p: string) => Promise<void>; onBack: () => void }) {
  const [agreed, setAgreed] = useState(false)
  return (
    <>
      <Header icon={<RotateCcw className="size-7" />} title="Start over with new keys" tone="danger" />
      <p className="mt-3 text-center text-sm leading-relaxed text-muted-foreground">
        Nobody, including VoidTalk, can recover a forgotten passphrase. You can create new keys, but
        <b className="text-foreground"> messages sent before now will stay unreadable</b>, and your contacts will see
        that your security code changed.
      </p>
      <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-2xl bg-red-500/5 p-3.5 text-sm">
        <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="mt-0.5 size-4 accent-red-500" />
        <span>I understand my old messages will be lost.</span>
      </label>
      {agreed && <NewPassphraseForm submitLabel="Create new keys" onSubmit={onSubmit} />}
      <button onClick={onBack} className="mx-auto mt-4 block text-sm font-medium text-primary hover:underline">
        Back to unlock
      </button>
    </>
  )
}

/** Change the passphrase while unlocked (Settings). */
export function ChangePassphraseForm({ onDone }: { onDone: () => void }) {
  const e2e = useE2E()
  return <NewPassphraseForm submitLabel="Change passphrase" onSubmit={async p => { await e2e.changePassphrase(p); onDone() }} />
}
