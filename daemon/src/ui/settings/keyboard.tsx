import { useState, type KeyboardEvent } from "react"
import { RotateCcwIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Page, Rows, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import { toast } from "@/components/ui/toast"
import { setPreference, usePreferences } from "@/data/preferences"
import {
  bindKeys,
  chordOf,
  chordWords,
  isChanged,
  refusalOf,
  resetKeys,
  resetShortcuts,
  SEND_WITHOUT_ENTER,
  shortcutName,
  shortcutPlaces,
  useBindings,
  type Shortcut,
  type ShortcutId,
} from "@/data/shortcuts"
import { listed } from "@/data/words"
import { SwitchSetting } from "./setting"

function Keys({ chords }: { chords: readonly string[] }) {
  if (chords.length === 0) return <span className="text-sm text-muted-foreground">None</span>
  return (
    <KbdGroup className="flex-wrap justify-end gap-2">
      {chords.map((chord) => (
        <Kbd key={chord}>{chordWords(chord)}</Kbd>
      ))}
    </KbdGroup>
  )
}

function sayTaken(keys: readonly string[], from: ShortcutId[]) {
  if (from.length === 0) return
  const which = listed(keys.map(chordWords))
  toast.add({ title: `${which} ${keys.length === 1 ? "was" : "were"} taken from ${listed(from.map(shortcutName))}.` })
}

function backToUsual(id: ShortcutId) {
  const { keys, from } = resetKeys(id)
  sayTaken(keys, from)
}

function Recorder({ id, stop }: { id: ShortcutId; stop: () => void }) {
  const [problem, setProblem] = useState<string>()
  const set = (chord?: string) => {
    const keys = chord === undefined ? [] : [chord]
    sayTaken(keys, bindKeys(id, keys))
    stop()
  }
  const record = (event: KeyboardEvent) => {
    const chord = chordOf(event)
    if (chord === undefined) return
    event.preventDefault()
    const refused = refusalOf(id, chord)
    if (refused === undefined) set(chord)
    else setProblem(refused)
  }
  return (
    <>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" onClick={stop}>
          Cancel
        </Button>
        <Button variant="ghost" size="sm" onClick={() => set()}>
          None
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Press new keys for ${shortcutName(id)}`}
          onKeyDown={record}
          autoFocus
        >
          Press keys
        </Button>
      </div>
      {problem === undefined ? null : (
        <p role="alert" className="basis-full pb-2 text-right text-sm text-destructive">
          {problem}
        </p>
      )}
    </>
  )
}

function Changeable({
  id,
  name,
  keys,
  recorded,
  record,
}: {
  id: ShortcutId
  name: string
  keys: readonly string[]
  recorded: boolean
  record: () => void
}) {
  return (
    <div className="flex items-center gap-1">
      {isChanged(id, keys) ? (
        <IconButton
          label="Back to the usual keys"
          aria-label={`Back to the usual keys for ${name}`}
          onClick={() => backToUsual(id)}
        >
          <RotateCcwIcon />
        </IconButton>
      ) : null}
      <Button variant="ghost" size="sm" className="-mr-2 px-2" onClick={record} autoFocus={recorded}>
        <span className="sr-only">Change the keys for {name}:</span>
        <Keys chords={keys} />
      </Button>
    </div>
  )
}

function ShortcutRow({ shortcut: { id, name, keys } }: { shortcut: Shortcut }) {
  const [state, setState] = useState<"still" | "recording" | "recorded">("still")
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-1">
      {name}
      {id === undefined ? (
        <Keys chords={keys} />
      ) : state === "recording" ? (
        <Recorder id={id} stop={() => setState("recorded")} />
      ) : (
        <Changeable
          id={id}
          name={name}
          keys={keys}
          recorded={state === "recorded"}
          record={() => setState("recording")}
        />
      )}
    </div>
  )
}

export function KeyboardPage() {
  const { enterSends, vim, shortcuts } = usePreferences()
  const bindings = useBindings()
  return (
    <Page
      title="Keyboard"
      actions={
        shortcuts === "" ? null : (
          <Button variant="outline" size="sm" onClick={resetShortcuts}>
            Reset every shortcut
          </Button>
        )
      }
    >
      <Section title="Writing">
        <Rows>
          <SwitchSetting
            name="Enter sends"
            note={`When it’s off, ${SEND_WITHOUT_ENTER} sends. On a phone, Enter always starts a new line.`}
            on={enterSends}
            change={(on) => setPreference("enterSends", on)}
          />
          <SwitchSetting
            name="Vim keys"
            note="Edit in the message box the way Vim does. Not on a phone."
            on={vim}
            change={(on) => setPreference("vim", on)}
          />
        </Rows>
      </Section>
      {shortcutPlaces(bindings, enterSends, vim).map(({ place, note, shortcuts: listedHere }) => (
        <Section key={place} title={place}>
          {note === undefined ? null : <p className="text-sm text-pretty text-muted-foreground">{note}</p>}
          <Rows>
            {listedHere.map((shortcut) => (
              <ShortcutRow key={shortcut.name} shortcut={shortcut} />
            ))}
          </Rows>
        </Section>
      ))}
    </Page>
  )
}
