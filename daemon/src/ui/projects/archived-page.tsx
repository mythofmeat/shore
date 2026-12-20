import { useState } from "react"
import { Filter } from "@/components/filter"
import { LinkRow } from "@/components/link-row"
import { Nothing, Page, Section } from "@/components/page"
import { RowButton } from "@/components/row-button"
import { useCharacter, useLive } from "@/data/live"
import { archivedAlone, archivedOf, threadLabel, threadsInProject } from "@/data/threads"
import { many, matching } from "@/data/words"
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
  const matches = matching(query)

  const every = archivedOf(threads)
  const away = projects
    .filter(({ archived }) => archived !== undefined)
    .toSorted((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""))
  const foundProjects = away.filter(({ name }) => matches(name))
  const foundThreads =
    query.trim() === ""
      ? archivedAlone(threads, projects)
      : every.filter((thread) => matches(threadLabel(thread), projectName(thread.project)))

  return (
    <Page title="Archived" note="Nothing here is lost. Search still finds it, and you can bring it back.">
      {query !== "" || every.length + away.length > ENOUGH_TO_FILTER ? (
        <Filter label="Filter what’s archived" value={query} change={setQuery} />
      ) : null}
      {foundProjects.length + foundThreads.length === 0 ? (
        <Nothing>{query.trim() === "" ? "Nothing is archived." : "Nothing matches that."}</Nothing>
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
