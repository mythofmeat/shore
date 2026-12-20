import { useState } from "react"
import { SearchIcon } from "lucide-react"
import { LinkRow } from "@/components/link-row"
import { Nothing, Page, Section } from "@/components/page"
import { RowButton } from "@/components/row-button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { useCharacter, useLive } from "@/data/live"
import { archivedAlone, archivedOf, threadLabel, threadsInProject } from "@/data/threads"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { unarchiveThread } from "@/threads/actions"
import { ThreadMenu } from "@/threads/menu"
import { bringBackProject } from "./actions"
import { ProjectMenu } from "./menu"

const ENOUGH_TO_FILTER = 10

export function ArchivedPage() {
  const character = useCharacter()
  const { shortDay } = useDates()
  const [query, setQuery] = useState("")
  const { projects, threads } = useLive((live) => ({ projects: live.projects, threads: live.threads }))
  const projectName = (id: string | undefined) => projects.find((project) => project.id === id)?.name
  const wanted = query.trim().toLowerCase()
  const matches = (...names: (string | undefined)[]) => names.some((name) => name?.toLowerCase().includes(wanted))

  const every = archivedOf(threads)
  const away = projects
    .filter(({ archived }) => archived !== undefined)
    .toSorted((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""))
  const foundProjects = away.filter(({ name }) => matches(name))
  const foundThreads =
    wanted === ""
      ? archivedAlone(threads, projects)
      : every.filter((thread) => matches(threadLabel(thread), projectName(thread.project)))

  return (
    <Page title="Archived" note="Nothing here is lost. Search still finds it, and you can bring it back.">
      {every.length + away.length > ENOUGH_TO_FILTER ? (
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label="Filter what’s archived"
            placeholder="Filter"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
      ) : null}
      {foundProjects.length + foundThreads.length === 0 ? (
        <Nothing>{wanted === "" ? "Nothing is archived." : "Nothing matches that."}</Nothing>
      ) : null}
      {foundProjects.length === 0 ? null : (
        <Section title="Projects">
          <div>
            {foundProjects.map((project) => (
              <LinkRow
                key={project.id}
                to="/c/$character/projects/$project"
                params={{ character, project: project.id }}
                name={project.name}
                facts={many(threadsInProject(threads, project).heard.length, "thread")}
                when={project.archived === undefined ? "" : shortDay(project.archived)}
                menu={<ProjectMenu project={project} />}
                action={
                  <RowButton label={`Bring back ${project.name}`} onClick={() => bringBackProject(project)}>
                    Bring back
                  </RowButton>
                }
              />
            ))}
          </div>
        </Section>
      )}
      {foundThreads.length === 0 ? null : (
        <Section title="Threads">
          <div>
            {foundThreads.map((thread) => (
              <LinkRow
                key={thread.id}
                to="/c/$character/t/$thread"
                params={{ character, thread: thread.id }}
                name={threadLabel(thread)}
                facts={projectName(thread.project)}
                when={thread.archived === undefined ? "" : shortDay(thread.archived)}
                menu={<ThreadMenu thread={thread} waiting={false} />}
                action={
                  <RowButton label={`Bring back ${threadLabel(thread)}`} onClick={() => unarchiveThread(thread)}>
                    Bring back
                  </RowButton>
                }
                thread={thread.id}
              />
            ))}
          </div>
        </Section>
      )}
    </Page>
  )
}
