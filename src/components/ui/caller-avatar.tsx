import { cn } from "@/lib/utils"

interface CallerAvatarProps {
  src: string
  alt: string
  size?: "sm" | "md" | "lg"
  pulse?: boolean
  className?: string
}

export function CallerAvatar({
  src,
  alt,
  size = "lg",
  pulse = false,
  className,
}: CallerAvatarProps) {
  const sizeMap = {
    sm: { container: "h-16 w-16", ring1: "h-24 w-24", ring2: "h-28 w-28" },
    md: { container: "h-24 w-24", ring1: "h-36 w-36", ring2: "h-42 w-42" },
    lg: { container: "h-32 w-32", ring1: "h-48 w-48", ring2: "h-56 w-56" },
  }

  const s = sizeMap[size]

  return (
    <div className={cn("relative flex items-center justify-center", className)}>
      {pulse && (
        <>
          <span
            className={cn(
              "absolute rounded-full bg-call-accept/20 animate-[pulse-ring-1_2s_cubic-bezier(0.4,0,0.6,1)_infinite]",
              s.ring1
            )}
          />
          <span
            className={cn(
              "absolute rounded-full bg-call-accept/10 animate-[pulse-ring-2_2s_cubic-bezier(0.4,0,0.6,1)_0.4s_infinite]",
              s.ring2
            )}
          />
        </>
      )}
      <div
        className={cn(
          "relative overflow-hidden rounded-full shadow-lg",
          "ring-2 ring-call-accept/20 ring-offset-2 ring-offset-background",
          s.container
        )}
      >
        {src ? (
          <img
            src={src}
            alt={alt}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-purple-600 to-blue-600 text-3xl font-bold text-white">
            {alt.substring(0, 2).toUpperCase()}
          </div>
        )}
      </div>
    </div>
  )
}
