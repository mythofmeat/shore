import { useId, useState } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { LinkRow } from "@/components/link-row"
import { Mark } from "@/components/mark"
import { Nothing, Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useCharacter, useLive, useProject, useReady } from "@/data/live"
import { NO_PROJECT, threadLabel } from "@/data/threads"
import { bySoonest, wakesOf, type Wake } from "@/data/wakes"
import { firstLine, many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { time } from "@/lib/dates"
import { liveProject } from "@/reminders/actions"
import { asks } from "@/reminders/asks"
import { ReminderRow } from "@/reminders/reminder-row"

const SHOWN = 30
const FEW = 3
const EVERYWHERE = "everywhere"

function WakeRow({ wake: { thread, wake, ended }, inProject }: { wake: Wake; inProject: boolean }) {
  const character = useCharacter()
  const project = useProject(inProject ? undefined : thread.project)
  const note = firstLine(wake.note)
  const titled = (thread.label ?? "") !== ""
  const facts = [project?.name, thread.archived === undefined ? undefined : "Archived", titled ? note : undefined]
  return (
    <LinkRow
      to="/c/$character/t/$thread"
      params={{ character, thread: thread.id }}
      name={titled ? threadLabel(thread) : note}
      facts={facts.filter((fact) => fact !== undefined).join(" · ")}
      when={time(wake.at)}
      quiet={ended === "quiet"}
      mark={<Mark is={ended === "running" ? "working" : (thread.unread ?? 0) > 0 ? "unread" : undefined} />}
      thread={thread.id}
    />
  )
}

function Day({ wakes, open, inProject }: { wakes: Wake[]; open: boolean; inProject: boolean }) {
  const quiet = wakes.filter(({ ended }) => ended === "quiet")
  const rows = (some: Wake[]) => some.map((wake) => <WakeRow key={wake.thread.id} wake={wake} inProject={inProject} />)
  return (
    <>
      {rows(quiet.length > FEW ? wakes.filter(({ ended }) => ended !== "quiet") : wakes)}
      {quiet.length > FEW ? (
        <Collapsible defaultOpen={open}>
          <CollapsibleTrigger
            data-row
            className="group -mx-2 flex min-h-11 items-center gap-1.5 rounded-md px-2 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {many(quiet.length, "quiet wake")}
            <ChevronRightIcon className="size-4 transition-transform group-data-panel-open:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent>{rows(quiet)}</CollapsibleContent>
        </Collapsible>
      ) : null}
    </>
  )
}

function wholeDays(days: Map<string, Wake[]>, atLeast: number) {
  let count = 0
  return [...days].filter(([, wakes]) => {
    const before = count
    count += wakes.length
    return before < atLeast
  })
}

function ProjectFilter({ places, project }: { places: Set<string>; project: string | undefined }) {
  const id = useId()
  const navigate = useNavigate()
  const character = useCharacter()
  const projects = useLive((live) => live.projects)
  const options = [
    { value: EVERYWHERE, label: "All projects" },
    ...projects
      .filter(({ id: each }) => places.has(each) || each === project)
      .map(({ id: value, name: label }) => ({ value, label }))
      .toSorted((a, b) => a.label.localeCompare(b.label)),
    ...(places.has(NO_PROJECT) || project === NO_PROJECT ? [{ value: NO_PROJECT, label: "No project" }] : []),
  ]
  if (project === undefined && options.length < 3) return null
  return (
    <Select
      items={options}
      value={project ?? EVERYWHERE}
      onValueChange={(chosen) =>
        void navigate({
          to: "/c/$character/activity",
          params: { character },
          search: chosen === null || chosen === EVERYWHERE ? {} : { project: chosen },
          replace: true,
        })
      }
    >
      <SelectTrigger id={id} size="sm" aria-label="Project" className="max-w-40 text-muted-foreground">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ActivityPage() {
  const character = useCharacter()
  const ready = useReady()
  const { project, quiet = false } = useSearch({ from: "/c/$character/activity" })
  const [shown, setShown] = useState(SHOWN)
  const { dayName } = useDates()
  const live = useLive(({ threads, reminders, running, character: name }) => ({
    threads,
    reminders,
    running,
    character: name,
  }))
  const every = wakesOf(live)
  const inside = (id: string | undefined) => project === undefined || (id ?? NO_PROJECT) === project
  const wakes = every.filter(({ thread }) => inside(thread.project))
  const reminders = bySoonest(live.reminders.filter((reminder) => inside(reminder.project)))
  const places = new Set(
    [...live.reminders.map((reminder) => reminder.project), ...every.map(({ thread }) => thread.project)].map(
      (id) => id ?? NO_PROJECT,
    ),
  )
  const days = Map.groupBy(wakes, ({ wake }) => dayName(wake.at))
  const recent = wholeDays(days, shown)

  return (
    <Page
      title="Activity"
      note={`${character} wakes when a reminder is due. A wake without a message for you is quiet.`}
      actions={
        <>
          <ProjectFilter places={places} project={project} />
          <Button
            size="sm"
            disabled={!ready}
            onClick={() => asks.create.openWithPayload({ project: liveProject(project) })}
          >
            <PlusIcon />
            New reminder
          </Button>
        </>
      }
    >
      <Section title="Coming up">
        {reminders.length === 0 ? <Nothing>No reminders are set.</Nothing> : null}
        <ul>
          {reminders.map((reminder) => (
            <ReminderRow key={reminder.id} reminder={reminder} inProject={project !== undefined} />
          ))}
        </ul>
      </Section>
      {recent.map(([day, some]) => (
        <Section key={day} title={day}>
          <Day key={project} wakes={some} open={quiet} inProject={project !== undefined} />
        </Section>
      ))}
      {days.size > recent.length ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => setShown(recent.flatMap(([, some]) => some).length + SHOWN)}
        >
          Show older
        </Button>
      ) : null}
    </Page>
  )
}
