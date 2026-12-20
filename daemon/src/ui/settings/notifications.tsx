import type { Option } from "@/components/choice"
import { LinkRow } from "@/components/link-row"
import { Page, Rows, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useNotifications, type Notified } from "@/data/notifications"
import { ChoiceSetting, Setting } from "./setting"

const problemOf = ({ unavailable, blocked, pushes, cannotPush }: ReturnType<typeof useNotifications>) => {
  if (unavailable)
    return "Browsers only show them over HTTPS or on localhost, and on an iPhone or iPad only from the Home Screen."
  if (blocked) return "They’re blocked in this browser’s settings, so nothing is shown."
  return pushes && cannotPush ? "This browser can only show them while Shore is open in it." : undefined
}

export function NotificationsPage() {
  const notifications = useNotifications()
  const { when, change, disabled, unanswered, pushes, cannotPush } = notifications
  const options: Option<Notified>[] = [
    { value: "never", label: "Never" },
    { value: "open", label: "While Shore is open" },
    ...(pushes ? [{ value: "always" as const, label: "Always", disabled: cannotPush }] : []),
  ]
  return (
    <Page title="Notifications" note="About replies, reminders and errors, while you’re looking at something else.">
      <Section title={pushes ? "In this browser" : "In this app"}>
        <Rows>
          <ChoiceSetting
            name="Show them"
            note={problemOf(notifications)}
            value={when}
            change={change}
            options={options}
            disabled={disabled}
          />
          {unanswered ? (
            <Setting name="Not allowed yet" note="The browser asks once whether Shore may show notifications.">
              <Button variant="outline" onClick={() => change("open")}>
                Ask me
              </Button>
            </Setting>
          ) : null}
        </Rows>
      </Section>
      <Section title="From Shore itself">
        <div>
          <LinkRow
            to="/settings/configuration/$group"
            params={{ group: "notifications" }}
            name="Through ntfy or a command"
            facts="For when no browser is open"
          />
        </div>
      </Section>
    </Page>
  )
}
