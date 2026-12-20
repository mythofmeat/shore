import { useEffect, useId } from "react"
import { LinkButton } from "@/components/link-button"
import { LinkRow } from "@/components/link-row"
import { Mark, type Marked } from "@/components/mark"
import { Nothing, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { useCharacter, useLooking, useReady } from "@/data/live"
import { recency, threadLabel } from "@/data/threads"
import type { ProjectView, ThreadView } from "@/data/types"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { asks } from "@/threads/asks"
import { useThreadMarks } from "@/threads/marks"
import { ThreadMenu } from "@/threads/menu"
import { leaveSelection, select, stopSelecting, stopSelectingIn, useSelected } from "./selection"

function TickRow({
  thread,
  mark,
  ticked,
  tick,
}: {
  thread: ThreadView
  mark: Marked | undefined
  ticked: boolean
  tick: (ticked: boolean) => void
}) {
  const id = useId()
  const character = useCharacter()
  const name = threadLabel(thread)
  return (
    <div className="-mx-2 flex min-h-11 items-center gap-3 rounded-md pr-1 pl-2 hover:bg-muted">
      <Checkbox id={id} data-row checked={ticked} onCheckedChange={tick} />
      <label htmlFor={id} className="flex min-w-0 flex-1 items-center self-stretch">
        <span className="truncate">{name}</span>
      </label>
      <Mark is={mark} />
      <LinkButton
        variant="ghost"
        size="sm"
        className="font-normal text-muted-foreground"
        aria-label={`Open ${name}`}
        to="/c/$character/t/$thread"
        params={{ character, thread: thread.id }}
      >
        Open
      </LinkButton>
    </div>
  )
}

function Ticking({ project, threads, ticked }: { project: string; threads: ThreadView[]; ticked: ThreadView[] }) {
  const id = useId()
  const ready = useReady()
  const { markOf } = useThreadMarks(useLooking())
  const every = ticked.length === threads.length
  const choose = (chosen: ThreadView[]) =>
    select(
      project,
      chosen.map((thread) => thread.id),
    )
  return (
    <div>
      <div className="-mx-2 flex min-h-11 items-center gap-3 border-b pr-1 pl-2">
        <Checkbox
          id={id}
          data-row
          checked={every}
          indeterminate={!every && ticked.length > 0}
          onCheckedChange={() => choose(every ? [] : threads)}
        />
        <label htmlFor={id} className="flex flex-1 items-center self-stretch text-muted-foreground">
          {ticked.length === 0 ? "Select all" : `${ticked.length} selected`}
        </label>
        <Button size="sm" disabled={!ready || ticked.length === 0} onClick={() => asks.archive.openWithPayload(ticked)}>
          {ticked.length === 0 ? "Archive…" : `Archive ${many(ticked.length, "thread")}…`}
        </Button>
      </div>
      {threads.map((thread) => (
        <TickRow
          key={thread.id}
          thread={thread}
          mark={markOf(thread)}
          ticked={ticked.includes(thread)}
          tick={(on) => choose(on ? [...ticked, thread] : ticked.filter((each) => each !== thread))}
        />
      ))}
    </div>
  )
}

function ThreadRows({ threads }: { threads: ThreadView[] }) {
  const character = useCharacter()
  const { shortDay } = useDates()
  const { markOf, isWaiting } = useThreadMarks(useLooking())
  return (
    <div>
      {threads.map((thread) => (
        <LinkRow
          key={thread.id}
          to="/c/$character/t/$thread"
          params={{ character, thread: thread.id }}
          name={threadLabel(thread)}
          facts={thread.hidden === undefined ? undefined : "Hidden"}
          title={many(thread.turns ?? 0, "turn")}
          when={thread.last_active === undefined ? "Empty" : shortDay(recency(thread))}
          mark={<Mark is={markOf(thread)} />}
          menu={<ThreadMenu thread={thread} waiting={isWaiting(thread)} />}
          thread={thread.id}
        />
      ))}
    </div>
  )
}

export function ProjectThreads({ project, threads }: { project: ProjectView; threads: ThreadView[] }) {
  const ready = useReady()
  const ticked = useSelected(project.id, threads)
  const selectable = project.archived === undefined && threads.length > 0
  const over = ticked === undefined || !selectable
  useEffect(() => leaveSelection, [project.id])
  useEffect(() => {
    if (over) stopSelectingIn(project.id)
  }, [over, project.id])

  const button = ticked ? (
    <Button variant="ghost" size="xs" className="-mr-2" onClick={stopSelecting}>
      Done
    </Button>
  ) : (
    <Button
      variant="ghost"
      size="xs"
      className="-mr-2 text-muted-foreground"
      disabled={!ready}
      aria-label="Select threads"
      onClick={() => select(project.id, [])}
    >
      Select
    </Button>
  )

  return (
    <Section title="Threads" actions={selectable ? button : undefined}>
      {threads.length === 0 ? <Nothing>None yet.</Nothing> : null}
      {ticked ? <Ticking project={project.id} threads={threads} ticked={ticked} /> : <ThreadRows threads={threads} />}
    </Section>
  )
}
