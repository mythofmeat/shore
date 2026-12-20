import { PlusIcon } from "lucide-react"
import { LinkRow } from "@/components/link-row"
import { Nothing, Page } from "@/components/page"
import { Portrait } from "@/components/portrait"
import { Button } from "@/components/ui/button"
import { useLive, useReady } from "@/data/live"
import { usePreferences } from "@/data/preferences"
import { pinnedAmong, recency, sidebarCharacters, threadsByCharacter } from "@/data/threads"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { asks } from "./asks"
import { CharacterMenu } from "./menu"

export function CharactersPage() {
  const ready = useReady()
  const { shortDay } = useDates()
  const pinnedNames = usePreferences((preferences) => preferences.pinnedCharacters)
  const live = useLive(({ characters, character, threads, allThreads }) => ({
    characters,
    character,
    threads,
    allThreads,
  }))
  const { pinned, others } = sidebarCharacters(live.characters, pinnedAmong(live.characters, pinnedNames))
  const threads = new Map(threadsByCharacter(live).map((each) => [each.character, each.threads]))

  return (
    <Page
      title="Characters"
      actions={
        <Button size="sm" disabled={!ready} onClick={() => asks.create.openWithPayload({})}>
          <PlusIcon />
          New character
        </Button>
      }
    >
      {live.characters.length === 0 ? <Nothing>Nobody is here yet.</Nothing> : null}
      <div>
        {[...pinned, ...others].map((character) => {
          const own = threads.get(character.name) ?? []
          const last = own.map(recency).toSorted().at(-1)
          return (
            <LinkRow
              key={character.name}
              to="/settings/characters/$character"
              params={{ character: character.name }}
              icon={<Portrait character={character} className="size-11" />}
              name={character.name}
              facts={many(own.length, "thread")}
              when={last === undefined ? "" : shortDay(last)}
              menu={<CharacterMenu name={character.name} />}
            />
          )
        })}
      </div>
    </Page>
  )
}
