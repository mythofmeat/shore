import { Page, Rows, Section } from "@/components/page"
import { Kbd } from "@/components/ui/kbd"
import { setPreference, usePreferences } from "@/data/preferences"
import { chordParts, PLACE_NOTES, SHORTCUT_PLACES, shortcutRows, useBindings } from "@/data/shortcuts"
import { SwitchSetting } from "./setting"

export function KeyboardPage() {
  const { enterSends, vim } = usePreferences()
  const rows = shortcutRows(useBindings(), enterSends, vim)
  return (
    <Page title="Keyboard">
      <Section title="Writing">
        <Rows>
          <SwitchSetting
            name="Enter sends"
            note="When this is off, Ctrl Enter sends."
            on={enterSends}
            change={(on) => setPreference("enterSends", on)}
          />
        </Rows>
      </Section>
      {SHORTCUT_PLACES.map((place) => (
        <Section key={place} title={place}>
          {PLACE_NOTES[place] ? <p className="text-sm text-muted-foreground">{PLACE_NOTES[place]}</p> : null}
          <Rows>
            {rows
              .filter(({ where }) => where === place)
              .map(({ description, keys }) => (
                <div key={description} className="flex min-h-11 items-center justify-between gap-4">
                  {description}
                  <span className="flex flex-wrap justify-end gap-2">
                    {keys.map((chord) => (
                      <Kbd key={chord}>{chordParts(chord).join(" ")}</Kbd>
                    ))}
                  </span>
                </div>
              ))}
          </Rows>
        </Section>
      ))}
    </Page>
  )
}
