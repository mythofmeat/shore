import { Link } from "@tanstack/react-router"
import { HistoryIcon, MessageCircleIcon, PinIcon, PinOffIcon, Trash2Icon } from "lucide-react"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { useReady } from "@/data/live"
import { togglePinnedCharacter, usePreferences } from "@/data/preferences"
import { asks as threadAsks } from "@/threads/asks"
import { asks } from "./asks"

export function CharacterMenu({ name, on = "row" }: { name: string; on?: "row" | "page" }) {
  const ready = useReady()
  const pinned = usePreferences((preferences) => preferences.pinnedCharacters.includes(name))
  return (
    <>
      {on === "row" ? (
        <DropdownMenuItem render={<Link to="/c/$character" params={{ character: name }} />}>
          <MessageCircleIcon />
          Open threads
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onClick={() => togglePinnedCharacter(name)}>
        {pinned ? <PinOffIcon /> : <PinIcon />}
        {pinned ? "Unpin" : "Pin to the top"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!ready} onClick={() => threadAsks.rollBack.openWithPayload(name)}>
        <HistoryIcon />
        Roll back…
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" disabled={!ready} onClick={() => asks.remove.openWithPayload(name)}>
        <Trash2Icon />
        Delete…
      </DropdownMenuItem>
    </>
  )
}
