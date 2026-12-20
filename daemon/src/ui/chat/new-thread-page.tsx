import { useNavigate, useSearch } from "@tanstack/react-router"
import { FolderIcon } from "lucide-react"
import { PageHeader } from "@/components/page"
import { Portrait } from "@/components/portrait"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { moveDraft, newThreadDraft } from "@/data/drafts"
import { useCharacter, useLive } from "@/data/live"
import { useNewThreadModel } from "@/data/models"
import { startThread } from "@/data/sending"
import { perform } from "@/data/shore"
import { liveProjects, NO_PROJECT } from "@/data/threads"
import { useTitle } from "@/data/title"
import { Composer } from "./composer"

function ProjectMenu({ character, project }: { character: string; project: string | undefined }) {
  const navigate = useNavigate()
  const all = useLive((live) => live.projects)
  const projects = liveProjects(all)
  const chosen = all.find(({ id }) => id === project)?.name ?? "No project"
  if (projects.length === 0) return null

  function choose(id: string) {
    const to = id === NO_PROJECT ? undefined : id
    if (to === project) return
    perform(async () => {
      await moveDraft(newThreadDraft(character, project), newThreadDraft(character, to))
      await navigate({
        to: "/c/$character/new",
        params: { character },
        search: to === undefined ? {} : { project: to },
        replace: true,
      })
    })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 shrink font-normal text-muted-foreground"
            aria-label={`Project: ${chosen}`}
          />
        }
      >
        <FolderIcon />
        <span className="truncate">{chosen}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="w-52">
        <DropdownMenuRadioGroup value={project ?? NO_PROJECT} onValueChange={choose}>
          <DropdownMenuRadioItem value={NO_PROJECT}>No project</DropdownMenuRadioItem>
          {projects.map(({ id, name }) => (
            <DropdownMenuRadioItem key={id} value={id}>
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function NewThreadPage() {
  const character = useCharacter()
  const { project } = useSearch({ from: "/c/$character/new" })
  const info = useLive((live) => live.characters.find(({ name }) => name === character))
  const choice = useNewThreadModel(character, project)
  const conversation = newThreadDraft(character, project)
  useTitle("New thread", character)

  return (
    <>
      <PageHeader>
        <h1 className="font-medium">New thread</h1>
      </PageHeader>
      <div className="flex flex-1 flex-col items-center justify-center gap-3">
        <Portrait character={info ?? { name: character }} className="size-14 text-xl" />
        <p className="text-lg">{character}</p>
      </div>
      <Composer
        key={conversation}
        name={character}
        conversation={conversation}
        choice={choice}
        send={(content) => startThread(character, project, content)}
      >
        <ProjectMenu character={character} project={project} />
      </Composer>
    </>
  )
}
