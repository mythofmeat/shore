import type { CSSProperties } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import type { CharacterInfo } from "@/data/types"
import { cn } from "@/lib/utils"

const hues = [75, 160, 250, 20, 310, 200]

function hueFor(name: string) {
  const sum = Array.from(name).reduce((total, letter) => total + letter.charCodeAt(0), 0)
  return hues[sum % hues.length]
}

export function Portrait({
  character: { name, avatar },
  className,
}: {
  character: Pick<CharacterInfo, "name" | "avatar">
  className?: string
}) {
  return (
    <Avatar className={cn("size-6", className)}>
      {avatar ? <AvatarImage src={`data:${avatar.mime_type};base64,${avatar.data}`} alt="" /> : null}
      <AvatarFallback
        className="bg-tone font-medium text-tone-foreground"
        style={{ "--hue": hueFor(name) } as CSSProperties}
        aria-hidden
      >
        {Array.from(name)[0]?.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  )
}
