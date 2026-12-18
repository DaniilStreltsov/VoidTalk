import { useEffect, useState } from "react"
import { Bookmark, Users } from "lucide-react"
import { cn } from "@/lib/utils"
import { avatarColor, initialsOf } from "@/lib/chat-ui"

interface UserAvatarProps {
  /** Stable id used to pick the colour (uid or chat id). */
  id?: string
  name?: string
  photoURL?: string | null
  /** Pixel size of the circle. */
  size?: number
  online?: boolean
  /** Saved Messages (chat with yourself). */
  saved?: boolean
  group?: boolean
  className?: string
}

/** Round avatar: photo, or Telegram-style coloured circle with initials. */
export function UserAvatar({ id, name, photoURL, size = 48, online, saved, group, className }: UserAvatarProps) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [photoURL])
  const showPhoto = !!photoURL && !broken && !saved

  return (
    <div className={cn("relative shrink-0", className)} style={{ width: size, height: size }}>
      <div
        className="flex size-full items-center justify-center overflow-hidden rounded-full font-semibold text-white select-none"
        style={{
          background: showPhoto ? undefined : saved ? "var(--primary)" : avatarColor(id || name),
          fontSize: Math.max(10, Math.round(size * 0.38)),
        }}
      >
        {showPhoto ? (
          <img src={photoURL!} alt="" className="size-full object-cover" onError={() => setBroken(true)} draggable={false} />
        ) : saved ? (
          <Bookmark className="fill-current" style={{ width: size * 0.45, height: size * 0.45 }} />
        ) : group && !name ? (
          <Users style={{ width: size * 0.45, height: size * 0.45 }} />
        ) : (
          initialsOf(name)
        )}
      </div>
      {online && (
        <span
          className="absolute rounded-full border-2 border-card bg-online"
          style={{ width: Math.max(10, size * 0.27), height: Math.max(10, size * 0.27), right: 0, bottom: 0 }}
        />
      )}
    </div>
  )
}
