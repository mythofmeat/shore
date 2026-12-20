import { LinkRow } from "@/components/link-row"
import { Mark } from "@/components/mark"
import { Nothing, Page } from "@/components/page"
import { RowButton } from "@/components/row-button"
import { useCharacter, useLive, useLooking } from "@/data/live"
import { hiddenOf, recency, threadLabel } from "@/data/threads"
import { useDates } from "@/hooks/use-dates"
import { hideThread } from "./actions"
import { useThreadMarks } from "./marks"
import { ThreadMenu } from "./menu"

export function HiddenPage() {
  const character = useCharacter()
  const { shortDay } = useDates()
  const projects = useLive((live) => live.projects)
  const threads = useLive((live) => hiddenOf(live.threads))
  const { markOf, isWaiting } = useThreadMarks(useLooking())
  return (
    <Page title="Hidden" note="These threads are left out of the sidebar. They’re still found by search.">
      {threads.length === 0 ? <Nothing>No thread is hidden.</Nothing> : null}
      <div>
        {threads.map((thread) => (
          <LinkRow
            key={thread.id}
            to="/c/$character/t/$thread"
            params={{ character, thread: thread.id }}
            name={threadLabel(thread)}
            facts={projects.find(({ id }) => id === thread.project)?.name}
            when={shortDay(recency(thread))}
            mark={<Mark is={markOf(thread)} />}
            menu={<ThreadMenu thread={thread} waiting={isWaiting(thread)} />}
            action={
              <RowButton label={`Show ${threadLabel(thread)} again`} onClick={() => hideThread(thread, false)}>
                Show again
              </RowButton>
            }
            thread={thread.id}
          />
        ))}
      </div>
    </Page>
  )
}
