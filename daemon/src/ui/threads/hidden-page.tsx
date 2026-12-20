import { LinkRow } from "@/components/link-row"
import { Nothing, Page } from "@/components/page"
import { RowButton } from "@/components/row-button"
import { useCharacter, useLive } from "@/data/live"
import { hiddenOf, recency, threadLabel } from "@/data/threads"
import { useDates } from "@/hooks/use-dates"
import { hideThread } from "./actions"
import { ThreadMenu } from "./menu"

export function HiddenPage() {
  const character = useCharacter()
  const { shortDay } = useDates()
  const { projects, threads } = useLive((live) => ({ projects: live.projects, threads: hiddenOf(live.threads) }))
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
            menu={<ThreadMenu thread={thread} waiting={false} />}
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
