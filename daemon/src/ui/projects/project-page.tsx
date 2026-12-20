import { Link, useParams } from "@tanstack/react-router"
import { FileIcon, LinkIcon, PlusIcon, TerminalIcon } from "lucide-react"
import { Clamped } from "@/components/clamped"
import { IconButton } from "@/components/icon-button"
import { Loading } from "@/components/loading"
import { Options } from "@/components/options"
import { Nothing, Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useCharacter, useLive, useProject, useReady } from "@/data/live"
import { effortName, shortModel } from "@/data/models"
import { useOperation } from "@/data/operations"
import { changeWords } from "@/data/projects"
import { threadsInProject } from "@/data/threads"
import type { ProjectView } from "@/data/types"
import { many } from "@/data/words"
import { bySoonest, quietIn, wakesOf } from "@/data/wakes"
import { useDates } from "@/hooks/use-dates"
import type { Dates } from "@/lib/dates"
import { asks as reminderAsks } from "@/reminders/asks"
import { ReminderRow } from "@/reminders/reminder-row"
import { bringBackProject } from "./actions"
import { ProjectMenu } from "./menu"
import { ProjectThreads } from "./thread-list"

const CHANGES = 6

function Parent({ project }: { project: ProjectView | undefined }) {
  const character = useCharacter()
  const archived = project?.archived !== undefined
  return (
    <Link
      to={archived ? "/c/$character/archived" : "/c/$character/projects"}
      params={{ character }}
      className="text-muted-foreground hover:text-foreground"
    >
      {archived ? "Archived" : "Projects"}
    </Link>
  )
}

function Actions({ project }: { project: ProjectView }) {
  const character = useCharacter()
  const ready = useReady()
  if (project.archived !== undefined) {
    return (
      <Button size="sm" disabled={!ready} onClick={() => bringBackProject(project)}>
        Bring back
      </Button>
    )
  }
  return (
    <>
      <Button
        size="sm"
        nativeButton={false}
        render={<Link to="/c/$character/new" params={{ character }} search={{ project: project.id }} />}
      >
        <PlusIcon />
        New thread
      </Button>
      <Options name={project.name} menu={<ProjectMenu project={project} on="page" />} />
    </>
  )
}

function Reminders({ project }: { project: ProjectView }) {
  const character = useCharacter()
  const ready = useReady()
  const live = useLive(({ threads, reminders, running, character: name }) => ({
    threads,
    reminders,
    running,
    character: name,
  }))
  const reminders = bySoonest(live.reminders.filter((reminder) => reminder.project === project.id))
  const quiet = quietIn(wakesOf(live), project.id)
  return (
    <Section
      title="Reminders"
      actions={
        project.archived === undefined ? (
          <IconButton
            label="New reminder"
            size="icon-xs"
            className="-mr-1 text-muted-foreground"
            disabled={!ready}
            onClick={() => reminderAsks.create.openWithPayload({ project: project.id })}
          >
            <PlusIcon />
          </IconButton>
        ) : undefined
      }
    >
      {reminders.length === 0 ? <Nothing>None set.</Nothing> : null}
      <ul>
        {reminders.map((reminder) => (
          <ReminderRow key={reminder.id} reminder={reminder} inProject />
        ))}
      </ul>
      {quiet === 0 ? null : (
        <Link
          to="/c/$character/activity"
          params={{ character }}
          search={{ project: project.id, quiet: true }}
          className="self-start pt-1 text-sm text-muted-foreground hover:text-foreground"
        >
          {many(quiet, "quiet wake")}
        </Link>
      )}
    </Section>
  )
}

const iconFor = (file: string) => (file.startsWith("!") ? TerminalIcon : file.startsWith("[[") ? LinkIcon : FileIcon)

function Files({ files }: { files: string[] }) {
  if (files.length === 0) return null
  return (
    <Section title="Files">
      <ul>
        {files.map((file) => {
          const Icon = iconFor(file)
          return (
            <li key={file} className="flex items-center gap-2 py-1">
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <code className="min-w-0 font-mono text-sm wrap-anywhere">{file}</code>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

function History({ project }: { project: ProjectView }) {
  const character = useCharacter()
  const { shortDay } = useDates()
  return (
    <Section title="History">
      <ul className="flex flex-col gap-1 text-sm">
        {project.history
          .toReversed()
          .slice(0, CHANGES)
          .map((change) => (
            <li key={`${change.at} ${changeWords(change, character)}`} className="flex justify-between gap-4">
              <span className="min-w-0 wrap-anywhere">{changeWords(change, character)}</span>
              <time className="shrink-0 text-muted-foreground tabular-nums">{shortDay(change.at)}</time>
            </li>
          ))}
      </ul>
    </Section>
  )
}

function about({ folder, chat_model: model, reasoning_effort: effort, archived }: ProjectView, onDay: Dates["onDay"]) {
  const facts = [
    archived === undefined ? undefined : `Archived ${onDay(archived)}`,
    folder,
    model === undefined ? undefined : shortModel(model),
    effort === undefined ? undefined : `${effortName(effort)} effort`,
  ]
  return facts.filter((fact) => fact !== undefined).join(" · ")
}

function Missing() {
  const { isPending } = useOperation("list_projects", {})
  if (isPending) return <Loading />
  return (
    <Page title="Project not found" parent={<Parent project={undefined} />}>
      <Nothing>It may have been made for another character.</Nothing>
    </Page>
  )
}

export function ProjectPage() {
  const { project: id } = useParams({ from: "/c/$character/projects/$project" })
  const project = useProject(id)
  const threads = useLive((live) => live.threads)
  const { onDay } = useDates()
  if (project === undefined) return <Missing />
  return (
    <Page
      title={project.name}
      note={about(project, onDay)}
      parent={<Parent project={project} />}
      actions={<Actions project={project} />}
    >
      {project.instructions === undefined ? null : (
        <Clamped key={project.instructions} className="wrap-anywhere whitespace-pre-wrap">
          {project.instructions}
        </Clamped>
      )}
      <ProjectThreads project={project} threads={threadsInProject(threads, project).heard} />
      <Reminders project={project} />
      <Files files={project.files} />
      <History project={project} />
    </Page>
  )
}
