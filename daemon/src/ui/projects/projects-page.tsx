import { Link } from "@tanstack/react-router"
import { FolderMinusIcon, PencilIcon, PlusIcon } from "lucide-react"
import { LinkRow } from "@/components/link-row"
import { Mark } from "@/components/mark"
import { Options } from "@/components/options"
import { Nothing, Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useCharacter, useLive, useLooking, useReady } from "@/data/live"
import { projectLines, type ProjectLine } from "@/data/projects"
import { folderNames, waitingOf } from "@/data/threads"
import type { ProjectView } from "@/data/types"
import { everyWords, listed, many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import type { Dates } from "@/lib/dates"
import { useThreadMarks } from "@/threads/marks"
import { removeFolder } from "./actions"
import { asks } from "./asks"
import { ProjectMenu } from "./menu"

const KINDS = 2

function wakes({ reminders }: ProjectLine, onDay: Dates["onDay"]) {
  const kinds = [
    ...new Set(reminders.map(({ every, at }) => (every === undefined ? `once ${onDay(at)}` : everyWords(every)))),
  ]
  if (kinds.length === 0) return []
  return [kinds.length > KINDS ? many(reminders.length, "reminder") : `wakes ${listed(kinds)}`]
}

function Lines({ lines }: { lines: ProjectLine[] }) {
  const character = useCharacter()
  const looking = useLooking()
  const { foremost } = useThreadMarks(looking)
  const { onDay, shortDay } = useDates()
  return (
    <div>
      {lines.map((line) => {
        const { project, threads, last } = line
        const waiting = waitingOf(threads, looking.open, looking.focused).length
        const facts = [
          threads.length === 0 ? "No threads yet" : many(threads.length, "thread"),
          ...(waiting === 0 ? [] : [`${waiting} waiting for you`]),
          ...wakes(line, onDay),
        ]
        return (
          <LinkRow
            key={project.id}
            to="/c/$character/projects/$project"
            params={{ character, project: project.id }}
            name={project.name}
            facts={facts.join(" · ")}
            when={last === undefined ? "" : shortDay(last)}
            mark={<Mark is={foremost(threads)} />}
            menu={<ProjectMenu project={project} />}
          />
        )
      })}
    </div>
  )
}

function FolderMenu({ folder, projects }: { folder: string; projects: ProjectView[] }) {
  const ready = useReady()
  return (
    <>
      <DropdownMenuItem disabled={!ready} onClick={() => asks.create.openWithPayload({ folder })}>
        <PlusIcon />
        New project here…
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!ready} onClick={() => asks.renameFolder.openWithPayload(folder)}>
        <PencilIcon />
        Rename folder…
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!ready} onClick={() => removeFolder(folder, projects)}>
        <FolderMinusIcon />
        Remove folder
      </DropdownMenuItem>
    </>
  )
}

export function ProjectsPage() {
  const character = useCharacter()
  const ready = useReady()
  const live = useLive(({ projects, threads, reminders }) => ({ projects, threads, reminders }))
  const lines = projectLines(live)
  const loose = lines.filter(({ project }) => project.folder === undefined)
  const archived = live.projects.length - lines.length

  return (
    <Page
      title="Projects"
      actions={
        <Button size="sm" disabled={!ready} onClick={() => asks.create.openWithPayload({})}>
          <PlusIcon />
          New project
        </Button>
      }
    >
      {lines.length === 0 ? (
        <Nothing>Threads in a project share its instructions, its files and its model.</Nothing>
      ) : null}
      {loose.length > 0 ? <Lines lines={loose} /> : null}
      {folderNames(lines.map(({ project }) => project)).map((folder) => {
        const inside = lines.filter(({ project }) => project.folder?.toLowerCase() === folder.toLowerCase())
        return (
          <Section
            key={folder}
            title={folder}
            actions={
              <Options
                name={folder}
                size="icon-xs"
                menu={<FolderMenu folder={folder} projects={inside.map(({ project }) => project)} />}
              />
            }
          >
            <Lines lines={inside} />
          </Section>
        )
      })}
      {archived > 0 ? (
        <Link
          to="/c/$character/archived"
          params={{ character }}
          className="self-start text-sm text-muted-foreground hover:text-foreground"
        >
          {many(archived, "archived project")}
        </Link>
      ) : null}
    </Page>
  )
}
