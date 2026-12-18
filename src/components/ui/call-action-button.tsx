import { cn } from "@/lib/utils"
import type { ReactNode } from "react"

interface CallActionButtonProps {
  icon: ReactNode
  label?: string
  variant?: "accept" | "decline" | "surface" | "active" | "ghost"
  size?: "sm" | "md" | "lg"
  onClick?: (e?: React.MouseEvent) => void
  disabled?: boolean
  className?: string
}

export function CallActionButton({
  icon,
  label,
  variant = "surface",
  size = "md",
  onClick,
  disabled = false,
  className,
}: CallActionButtonProps) {
  const variantClasses: Record<string, string> = {
    accept:
      "bg-call-accept text-white shadow-lg shadow-call-accept/25 hover:shadow-call-accept/40 active:scale-95",
    decline:
      "bg-call-decline text-white shadow-lg shadow-call-decline/25 hover:shadow-call-decline/40 active:scale-95",
    surface:
      "bg-call-surface text-foreground hover:bg-call-surface-hover active:scale-95",
    active:
      "bg-call-accept/15 text-call-accept ring-1 ring-call-accept/30 hover:bg-call-accept/20 active:scale-95",
    ghost:
      "bg-transparent text-muted-foreground hover:bg-call-surface active:scale-95",
  }

  const sizeClasses: Record<string, string> = {
    sm: "h-12 w-12",
    md: "h-14 w-14",
    lg: "h-16 w-16",
  }

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex flex-col items-center gap-2 outline-none disabled:opacity-50 disabled:pointer-events-none",
        className
      )}
      aria-label={label}
    >
      <div
        className={cn(
          "flex items-center justify-center rounded-full transition-all duration-200 pointer-events-none",
          variantClasses[variant],
          sizeClasses[size]
        )}
      >
        {icon}
      </div>
      {label && (
        <span className="text-[11px] font-medium text-muted-foreground pointer-events-none">
          {label}
        </span>
      )}
    </button>
  )
}
