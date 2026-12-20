import { Page, Rows, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { setPreference, usePreferences } from "@/data/preferences"
import { switchToV3 } from "@/data/version"
import { ChoiceSetting, Setting, SwitchSetting } from "./setting"

export function AppearancePage() {
  const preferences = usePreferences()
  return (
    <Page title="Appearance">
      <Section title="Look">
        <Rows>
          <ChoiceSetting
            name="Theme"
            value={preferences.theme}
            change={(theme) => setPreference("theme", theme)}
            options={[
              { value: "default", label: "Dark" },
              { value: "light", label: "Light" },
              { value: "fog", label: "Fog" },
            ]}
          />
          <ChoiceSetting
            name="Message font"
            value={preferences.messageFont}
            change={(font) => setPreference("messageFont", font)}
            options={[
              { value: "serif", label: "Serif" },
              { value: "sans", label: "Sans" },
            ]}
          />
          <ChoiceSetting
            name="Text size"
            value={preferences.textSize}
            change={(size) => setPreference("textSize", size)}
            options={[
              { value: "small", label: "Small" },
              { value: "default", label: "Normal" },
              { value: "large", label: "Large" },
              { value: "larger", label: "Larger" },
            ]}
          />
        </Rows>
      </Section>
      <Section title="Sidebar">
        <Rows>
          <SwitchSetting
            name="Group threads by project"
            on={preferences.byProject}
            change={(on) => setPreference("byProject", on)}
          />
        </Rows>
      </Section>
      <Section title="In messages">
        <Rows>
          <SwitchSetting
            name="Replies while they’re written"
            note="When this is off, a reply appears once it’s finished."
            on={preferences.streams}
            change={(on) => setPreference("streams", on)}
          />
          <SwitchSetting name="Times" on={preferences.showTimes} change={(on) => setPreference("showTimes", on)} />
          <SwitchSetting
            name="Thoughts"
            on={preferences.showThinking}
            change={(on) => setPreference("showThinking", on)}
          />
          <SwitchSetting name="Tools" on={preferences.showTools} change={(on) => setPreference("showTools", on)} />
          <SwitchSetting
            name="Pictures"
            on={preferences.showPictures}
            change={(on) => setPreference("showPictures", on)}
          />
          <SwitchSetting
            name="Model and cost"
            on={preferences.showModel}
            change={(on) => setPreference("showModel", on)}
          />
          <SwitchSetting
            name="Notes for the model"
            note="What Shore adds to a message before the model reads it."
            on={preferences.showNotes}
            change={(on) => setPreference("showNotes", on)}
          />
        </Rows>
      </Section>
      <Section title="Version">
        <Setting name="You’re using v4" note="v3 is still here, and both show the same threads.">
          <Button variant="outline" onClick={switchToV3}>
            Go back to v3
          </Button>
        </Setting>
      </Section>
    </Page>
  )
}
