import { Link, useParams } from "@tanstack/react-router"
import { PlusIcon } from "lucide-react"
import { LinkRow } from "@/components/link-row"
import { Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useCharacter, useLive, useProject } from "@/data/live"
import { recency, threadLabel, threadsInProject } from "@/data/threads"
import { shortDay } from "@/lib/dates"

export function ProjectPage() {
  const character = useCharacter()
  const { project: id } = useParams({ from: "/c/$character/projects/$project" })
  const project = useProject(id)
  const threads = threadsInProject(
    useLive((live) => live.threads),
    { id },
  )
  if (!project) return null
  return (
    <Page
      title={project.name}
      parent={
        <Link
          to="/c/$character/projects"
          params={{ character }}
          className="text-muted-foreground hover:text-foreground"
        >
          Projects
        </Link>
      }
      actions={
        <Button
          size="sm"
          nativeButton={false}
          render={<Link to="/c/$character/new" params={{ character }} search={{ project: id }} />}
        >
          <PlusIcon />
          New thread
        </Button>
      }
    >
      <Section title="Threads">
        {threads.heard.map((thread) => (
          <LinkRow
            key={thread.id}
            to="/c/$character/t/$thread"
            params={{ character, thread: thread.id }}
            name={threadLabel(thread)}
            when={shortDay(recency(thread))}
          />
        ))}
      </Section>
    </Page>
  )
}
