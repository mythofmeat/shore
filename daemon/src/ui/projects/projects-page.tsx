import { LinkRow } from "@/components/link-row"
import { Page } from "@/components/page"
import { useCharacter, useLive } from "@/data/live"
import { liveProjects, recency } from "@/data/threads"
import { shortDay } from "@/lib/dates"

export function ProjectsPage() {
  const character = useCharacter()
  const { projects, threads } = useLive((live) => ({ projects: live.projects, threads: live.threads }))
  const latest = (id: string) =>
    threads
      .filter(({ project }) => project === id)
      .map(recency)
      .toSorted()
      .at(-1)

  return (
    <Page title="Projects">
      <div>
        {liveProjects(projects).map(({ id, name }) => {
          const at = latest(id)
          return (
            <LinkRow
              key={id}
              to="/c/$character/projects/$project"
              params={{ character, project: id }}
              name={name}
              when={at ? shortDay(at) : null}
            />
          )
        })}
      </div>
    </Page>
  )
}
