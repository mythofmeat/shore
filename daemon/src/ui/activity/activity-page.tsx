import { Page, Section } from "@/components/page"
import { useLive } from "@/data/live"
import { dayName, time } from "@/lib/dates"

export function ActivityPage() {
  const reminders = useLive((live) => live.reminders)
  return (
    <Page title="Activity">
      <Section title="Coming up">
        {reminders.map((reminder) => (
          <div key={reminder.id} className="flex min-h-11 items-center justify-between gap-4">
            <span className="min-w-0">{reminder.note}</span>
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {dayName(reminder.at)}, {time(reminder.at)}
            </span>
          </div>
        ))}
      </Section>
    </Page>
  )
}
