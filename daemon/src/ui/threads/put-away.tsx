import type { ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { Page, Rows } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useCharacter, useLive, useReady } from "@/data/live"
import { archivedAlone, archivedOf, hiddenOf, recency, threadLabel } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { shortDay } from "@/lib/dates"
import { hideThread, unarchiveThread } from "./actions"

function Row({ thread, children }: { thread: ThreadView; children: ReactNode }) {
  const character = useCharacter()
  const project = useLive((live) => live.projects.find(({ id }) => id === thread.project)?.name)
  return (
    <div className="flex min-h-12 items-center gap-3">
      <Link
        to="/c/$character/t/$thread"
        params={{ character, thread: thread.id }}
        className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{threadLabel(thread)}</span>
        {project ? <span className="shrink-0 text-sm text-muted-foreground">{project}</span> : null}
      </Link>
      <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{shortDay(recency(thread))}</span>
      {children}
    </div>
  )
}

export function HiddenPage() {
  const threads = hiddenOf(useLive((live) => live.threads))
  const ready = useReady()
  return (
    <Page title="Hidden">
      {threads.length === 0 ? <p className="text-muted-foreground">No thread is hidden.</p> : null}
      <Rows>
        {threads.map((thread) => (
          <Row key={thread.id} thread={thread}>
            <Button variant="outline" size="sm" disabled={!ready} onClick={() => hideThread(thread, false)}>
              Show again
            </Button>
          </Row>
        ))}
      </Rows>
    </Page>
  )
}

export function ArchivedPage() {
  const live = useLive(({ threads, projects }) => ({ threads, projects }))
  const threads = archivedAlone(archivedOf(live.threads), live.projects)
  const ready = useReady()
  return (
    <Page title="Archived">
      {threads.length === 0 ? <p className="text-muted-foreground">Nothing is archived.</p> : null}
      <Rows>
        {threads.map((thread) => (
          <Row key={thread.id} thread={thread}>
            <Button variant="outline" size="sm" disabled={!ready} onClick={() => unarchiveThread(thread)}>
              Bring back
            </Button>
          </Row>
        ))}
      </Rows>
    </Page>
  )
}
