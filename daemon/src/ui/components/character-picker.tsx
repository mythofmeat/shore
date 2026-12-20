import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { openCharacter } from "@/data/characters"
import { useCharacter, useLive } from "@/data/live"
import { perform } from "@/data/shore"

export function CharacterPicker() {
  const character = useCharacter()
  const names = useLive((live) => live.characters.map(({ name }) => name))
  if (names.length < 2) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="text-muted-foreground" aria-label="Choose a character" />}
      >
        {character}
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuRadioGroup value={character} onValueChange={(name: string) => perform(() => openCharacter(name))}>
          {names.toSorted().map((name) => (
            <DropdownMenuRadioItem key={name} value={name} closeOnClick>
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
