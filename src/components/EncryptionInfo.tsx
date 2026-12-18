import { useEffect, useState } from "react"
import { ShieldCheck, ShieldAlert, ShieldQuestion, Loader2, Users } from "lucide-react"
import toast from "react-hot-toast"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useE2E, type PeerTrust } from "../contexts/CryptoContext"
import { cn } from "@/lib/utils"

export function usePeerTrust(peerUid?: string) {
  const e2e = useE2E()
  const [trust, setTrust] = useState<PeerTrust | null>(null)
  useEffect(() => {
    if (!peerUid || !e2e.ready) { setTrust(null); return }
    let alive = true
    e2e.peerTrust(peerUid).then(t => { if (alive) setTrust(t) }).catch(() => { if (alive) setTrust(null) })
    return () => { alive = false }
  }, [peerUid, e2e.ready, e2e.peerTrust])
  return trust
}

/** Warning strip under the chat header when a contact's key changed or is missing. */
export function TrustBanner({ peerUid, onReview }: { peerUid: string; onReview: () => void }) {
  const trust = usePeerTrust(peerUid)
  if (!trust || (trust.state !== "changed" && trust.state !== "no-keys")) return null
  const changed = trust.state === "changed"
  return (
    <button onClick={onReview}
      className={cn("flex w-full shrink-0 items-center gap-2.5 border-b px-4 py-2 text-left text-[13px]",
        changed ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200" : "border-border bg-accent/50 text-muted-foreground")}>
      {changed ? <ShieldAlert className="size-4 shrink-0" /> : <ShieldQuestion className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1">
        {changed
          ? <><b>{trust.name}'s security code changed.</b> This happens when they reset their encryption, or if someone is intercepting. Tap to review.</>
          : <>{trust.name} hasn't set up end-to-end encryption yet. You can send messages once they open the updated app.</>}
      </span>
    </button>
  )
}

export function EncryptionInfoDialog({ open, onOpenChange, isGroup, peerUid, name, keyVersion }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  isGroup: boolean
  peerUid?: string
  name: string
  keyVersion?: number
}) {
  const e2e = useE2E()
  const trust = usePeerTrust(open ? peerUid : undefined)
  const [busy, setBusy] = useState(false)

  const act = async (fn: () => Promise<void>, msg: string) => {
    if (!peerUid) return
    setBusy(true)
    try { await fn(); toast.success(msg) } catch (err: any) { toast.error(err?.message || "Failed") } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary" /> Encryption</DialogTitle>
          <DialogDescription>
            Messages, photos, files and voice messages in this chat are end-to-end encrypted.
          </DialogDescription>
        </DialogHeader>

        {isGroup ? (
          <div className="space-y-3 text-sm text-muted-foreground">
            <div className="flex items-center gap-3 rounded-2xl bg-accent/50 p-3.5">
              <Users className="size-5 shrink-0 text-primary" />
              <span>Group key version <b className="text-foreground">{keyVersion ?? "not created yet"}</b></span>
            </div>
            <p>
              Each member receives the group key encrypted to their own key and signed by the sender. A new key is created
              automatically when someone joins, leaves or is removed. People who leave can't read new messages, and new
              members can't read older ones.
            </p>
            <p>To check a member's identity, open your direct chat with them and compare security codes.</p>
          </div>
        ) : !trust ? (
          <div className="flex justify-center py-8"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
        ) : trust.state === "self" ? (
          <p className="text-sm text-muted-foreground">Saved Messages are encrypted with your own keys. Only your devices can read them.</p>
        ) : trust.state === "no-keys" ? (
          <p className="text-sm text-muted-foreground">
            {name} hasn't set up end-to-end encryption yet. Messages can be sent once they open the updated VoidTalk app.
          </p>
        ) : (
          <div className="space-y-4">
            <StatusPill state={trust.state} />
            <div>
              <p className="mb-2 text-sm text-muted-foreground">
                Compare this security code with {name}, in person or over a call. If both of you see the same numbers, nobody
                is intercepting your messages.
              </p>
              <div className="grid grid-cols-4 gap-x-3 gap-y-2 rounded-2xl bg-accent/50 p-4 text-center text-[16px] font-semibold tabular-nums tracking-wide text-foreground">
                {trust.safetyNumber?.split(" ").map((g, i) => <span key={i}>{g}</span>)}
              </div>
            </div>
            {trust.state === "changed" ? (
              <button disabled={busy} onClick={() => act(() => e2e.acceptIdentity(peerUid!), "New security code accepted")}
                className="h-11 w-full rounded-xl bg-amber-500 font-semibold text-white hover:opacity-90 disabled:opacity-60">
                I've checked the code with {name}. Accept it
              </button>
            ) : trust.state === "verified" ? (
              <button disabled={busy} onClick={() => act(() => e2e.setVerified(peerUid!, false), "Verification removed")}
                className="h-11 w-full rounded-xl border border-border font-medium hover:bg-accent disabled:opacity-60">
                Clear verified status
              </button>
            ) : (
              <button disabled={busy} onClick={() => act(() => e2e.setVerified(peerUid!, true), `${name} marked as verified`)}
                className="h-11 w-full rounded-xl bg-primary font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60">
                Mark as verified
              </button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function StatusPill({ state }: { state: PeerTrust["state"] }) {
  const map = {
    verified: { icon: <ShieldCheck className="size-4" />, text: "Verified", cls: "bg-green-500/10 text-green-600 dark:text-green-400" },
    unverified: { icon: <ShieldQuestion className="size-4" />, text: "Not verified yet", cls: "bg-accent text-muted-foreground" },
    changed: { icon: <ShieldAlert className="size-4" />, text: "Security code changed", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  } as const
  const s = map[state as keyof typeof map]
  if (!s) return null
  return <span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium", s.cls)}>{s.icon}{s.text}</span>
}
