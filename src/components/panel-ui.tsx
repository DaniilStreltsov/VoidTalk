/**
 * Building blocks for Telegram-style side panels (contact/group info,
 * settings): a header bar, grouped "card" sections on a tinted background,
 * icon rows and a toggle switch.
 */
import { ArrowLeft, X } from "lucide-react"
import { cn } from "@/lib/utils"

export function PanelTopBar({ title, onBack, close = false, right }: {
  title: string
  onBack: () => void
  /** Show an × instead of a back arrow. */
  close?: boolean
  right?: React.ReactNode
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-card px-2">
      <button onClick={onBack} aria-label={close ? "Close" : "Back"}
        className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent">
        {close ? <X className="size-5" /> : <ArrowLeft className="size-5" />}
      </button>
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h2>
      {right}
    </header>
  )
}

/** A white (card) block; consecutive sections are separated by the panel background. */
export function Section({ title, children, className }: { title?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("bg-card py-1.5", className)}>
      {title && <h3 className="px-4 pb-1 pt-2 text-[13px] font-semibold text-primary">{title}</h3>}
      {children}
    </section>
  )
}

/** Icon · value · small label underneath. Clickable when onClick is given. */
export function Row({ icon, children, label, onClick, danger, right, className }: {
  icon?: React.ReactNode
  children: React.ReactNode
  label?: React.ReactNode
  onClick?: () => void
  danger?: boolean
  right?: React.ReactNode
  className?: string
}) {
  const Tag: any = onClick ? "button" : "div"
  return (
    <Tag onClick={onClick} type={onClick ? "button" : undefined}
      className={cn(
        "flex w-full items-center gap-5 px-4 py-2.5 text-left",
        onClick && "transition-colors hover:bg-accent/60 active:bg-accent",
        danger && "text-red-500",
        className,
      )}>
      {icon && <span className={cn("flex size-6 shrink-0 items-center justify-center [&_svg]:size-[22px]", danger ? "text-red-500" : "text-muted-foreground")}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[15px] leading-snug">{children}</span>
        {label && <span className="block text-[13px] leading-snug text-muted-foreground">{label}</span>}
      </span>
      {right}
    </Tag>
  )
}

export function Switch({ checked }: { checked: boolean }) {
  return (
    <span aria-hidden className={cn(
      "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-200",
      checked ? "bg-primary" : "bg-muted-foreground/35",
    )}>
      <span className={cn(
        "absolute left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
        checked ? "translate-x-4" : "translate-x-0",
      )} />
    </span>
  )
}

/** Row with an on/off switch; the whole row toggles. */
export function ToggleRow({ icon, children, label, checked, onChange }: {
  icon?: React.ReactNode
  children: React.ReactNode
  label?: React.ReactNode
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-5 px-4 py-2.5 text-left transition-colors hover:bg-accent/60 active:bg-accent">
      {icon && <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-[22px]">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] leading-snug">{children}</span>
        {label && <span className="block text-[13px] leading-snug text-muted-foreground">{label}</span>}
      </span>
      <Switch checked={checked} />
    </button>
  )
}

/** Round tile under the profile photo: Message · Mute · Call · Video · Search. */
export function ActionTile({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick}
      className={cn(
        "flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl bg-secondary px-1 py-2.5 text-[12px] font-medium transition-colors hover:bg-accent active:scale-[0.97] [&_svg]:size-[22px]",
        danger ? "text-red-500" : "text-primary",
      )}>
      {icon}
      <span className="w-full truncate text-center">{label}</span>
    </button>
  )
}
