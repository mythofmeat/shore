import { Link, useNavigate } from "@tanstack/react-router"
import { ChevronDownIcon, UsersIcon } from "lucide-react"
import { Mark } from "@/components/mark"
import { Portrait } from "@/components/portrait"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useSidebar } from "@/components/ui/sidebar"
import { useLive } from "@/data/live"
import { useMenu } from "@/data/open"
import { usePreferences } from "@/data/preferences"
import { pinnedAmong, sidebarCharacters, threadsByCharacter, totalUnread } from "@/data/threads"
import type { CharacterInfo } from "@/data/types"

export function CharacterMenu() {
  const navigate = useNavigate()
  const { open, setOpen } = useMenu("characters")
  const { setOpenMobile } = useSidebar()
  const live = useLive(({ characters, character, threads, allThreads, running, opening }) => ({
    characters,
    character,
    threads,
    allThreads,
    running,
    opening,
  }))
  const pinnedNames = usePreferences((preferences) => preferences.pinnedCharacters)
  const { pinned, others } = sidebarCharacters(live.characters, pinnedAmong(live.characters, pinnedNames))
  const shown = live.opening?.character ?? live.character
  const current = live.characters.find(({ name }) => name === shown)
  const unread = new Map(threadsByCharacter(live).map(({ character, threads }) => [character, totalUnread(threads)]))

  const markOf = (name: string) => {
    if (name !== live.character && live.running.some(({ character }) => character === name)) return "working"
    return name !== live.character && (unread.get(name) ?? 0) > 0 ? "unread" : undefined
  }
  const elsewhere = live.characters.some(({ name }) => markOf(name) === "unread") ? "unread" : undefined

  const items = (characters: CharacterInfo[]) =>
    characters.map((character) => (
      <DropdownMenuItem
        key={character.name}
        onClick={() => void navigate({ to: "/c/$character", params: { character: character.name } })}
      >
        <Portrait character={character} />
        <span className="flex-1 truncate">{character.name}</span>
        <Mark is={markOf(character.name)} />
      </DropdownMenuItem>
    ))

  if (current === undefined) return <span />
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<Button variant="ghost" className="min-w-0 shrink gap-2 px-1.5 text-base" />}>
        <Portrait character={current} />
        <span className="truncate">{current.name}</span>
        <ChevronDownIcon className="text-muted-foreground" />
        <Mark is={elsewhere} />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        {pinned.length > 0 ? (
          <>
            <DropdownMenuGroup>{items(pinned)}</DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup>{items(others)}</DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => setOpenMobile(false)}
          render={<Link to="/settings/$page" params={{ page: "characters" }} />}
        >
          <UsersIcon />
          Manage characters
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
