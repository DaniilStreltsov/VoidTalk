// @ts-nocheck
import { Pin, X, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"

interface PinnedMessage {
    id: string
    messageId: string
    text: string
    senderName: string
    onlyForMe: false | string // false = everyone, string = uid
}

interface PinBannerProps {
    pinnedMessages: PinnedMessage[]
    currentUserId: string
    activePinIndex: number
    onClickBanner: () => void // navigate to pinned message + cycle
    onUnpin: (pinId: string) => void
    className?: string
}

export function PinBanner({ pinnedMessages, currentUserId, activePinIndex, onClickBanner, onUnpin, className }: PinBannerProps) {
    // Filter: show global pins + pins that are "only for me" where me === currentUserId
    const visible = pinnedMessages.filter(p => p.onlyForMe === false || p.onlyForMe === currentUserId)

    if (visible.length === 0) return null

    const currentPin = visible[activePinIndex % visible.length]

    return (
        <div
            className={cn(
                "flex items-center gap-2 px-3 py-2 bg-card border-b border-border cursor-pointer transition-colors hover:bg-accent/30 group",
                className
            )}
            onClick={onClickBanner}
        >
            {/* Pin icon + counter */}
            <div className="flex shrink-0 flex-col items-center gap-0.5">
                <Pin className="size-3.5 text-primary" />
                {visible.length > 1 && (
                    <span className="text-[9px] font-medium text-primary leading-none">{activePinIndex % visible.length + 1}/{visible.length}</span>
                )}
            </div>

            {/* Pin content */}
            <div className="flex-1 min-w-0">
                <p className="text-[10px] font-semibold text-primary leading-none mb-0.5">
                    📌 Pinned Message{visible.length > 1 ? " (click to cycle)" : ""}
                </p>
                <p className="text-xs text-secondary-foreground/80 truncate leading-snug">
                    {currentPin.text || "📎 Attachment"}
                </p>
            </div>

            {/* Navigate arrow */}
            <ChevronRight className="size-3.5 text-muted-foreground shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />

            {/* Unpin button */}
            <button
                onClick={(e) => { e.stopPropagation(); onUnpin(currentPin.id) }}
                className="shrink-0 size-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                title="Unpin"
            >
                <X className="size-3" />
            </button>
        </div>
    )
}
