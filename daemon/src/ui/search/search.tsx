import type { ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import { Mark } from "@/components/mark"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command"
import { useLive } from "@/data/live"
import { useMenu } from "@/data/open"
import { setPreference } from "@/data/preferences"
import { settingsPageIds, settingsPages } from "@/data/settings-pages"
import { liveProjects, recency, threadLabel, threadsByCharacter } from "@/data/threads"
import { useDates } from "@/hooks/use-dates"

const SHOWN = 60

const pages = [
  { to: "/c/$character/projects", name: "Projects" },
  { to: "/c/$character/activity", name: "Activity", keywords: ["reminders", "wakes", "quiet"] },
  { to: "/c/$character/archived", name: "Archived" },
  { to: "/c/$character/hidden", name: "Hidden" },
] as const

const themes = [
  { theme: "default", name: "Dark theme" },
  { theme: "light", name: "Light theme" },
  { theme: "fog", name: "Fog theme" },
] as const

function Item({
  id,
  keywords = [],
  aside,
  choose,
  children,
}: {
  id: string
  keywords?: readonly string[]
  aside?: ReactNode
  choose: () => void
  children: ReactNode
}) {
  return (
    <CommandItem value={id} keywords={[...keywords]} onSelect={choose}>
      {children}
      {aside ? <CommandShortcut className="shrink-0 tracking-normal">{aside}</CommandShortcut> : null}
    </CommandItem>
  )
}

function Found({ close }: { close: () => void }) {
  const navigate = useNavigate()
  const { shortDay } = useDates()
  const live = useLive(({ characters, character, threads, allThreads, projects }) => ({
    characters,
    character,
    threads,
    allThreads,
    projects,
  }))
  const character = live.character ?? ""
  const threads = threadsByCharacter(live)
    .flatMap((each) => each.threads.map((thread) => ({ character: each.character, thread })))
    .filter(({ thread }) => thread.archived === undefined)
    .toSorted((a, b) => recency(b.thread).localeCompare(recency(a.thread)))
    .slice(0, SHOWN)

  const go = (move: () => unknown) => () => {
    close()
    move()
  }

  return (
    <Command loop>
      <CommandInput placeholder="Search threads, projects and settings" />
      <CommandList className="max-h-96">
        <CommandEmpty>Nothing matches that.</CommandEmpty>
        <CommandGroup heading="Threads">
          {threads.map(({ character: name, thread }) => (
            <Item
              key={`${name}/${thread.id}`}
              id={`thread ${name}/${thread.id}`}
              keywords={[threadLabel(thread), name]}
              aside={`${name}, ${shortDay(recency(thread))}`}
              choose={go(() =>
                navigate({ to: "/c/$character/t/$thread", params: { character: name, thread: thread.id } }),
              )}
            >
              <span className="truncate">{threadLabel(thread)}</span>
              <Mark is={(thread.unread ?? 0) > 0 ? "unread" : undefined} />
            </Item>
          ))}
        </CommandGroup>
        <CommandGroup heading="Projects">
          {liveProjects(live.projects).map(({ id, name }) => (
            <Item
              key={id}
              id={`project ${id}`}
              keywords={[name]}
              choose={go(() => navigate({ to: "/c/$character/projects/$project", params: { character, project: id } }))}
            >
              {name}
            </Item>
          ))}
        </CommandGroup>
        <CommandGroup heading="Go to">
          <Item id="new thread" choose={go(() => navigate({ to: "/c/$character/new", params: { character } }))}>
            New thread
          </Item>
          {pages.map(({ to, name, ...page }) => (
            <Item
              key={to}
              id={name}
              {...("keywords" in page ? { keywords: page.keywords } : {})}
              choose={go(() => navigate({ to, params: { character } }))}
            >
              {name}
            </Item>
          ))}
          {live.characters.map(({ name }) => (
            <Item
              key={name}
              id={`character ${name}`}
              keywords={[name]}
              aside="Character"
              choose={go(() => navigate({ to: "/c/$character", params: { character: name } }))}
            >
              {name}
            </Item>
          ))}
          {settingsPageIds.map((page) => (
            <Item
              key={page}
              id={`settings ${page}`}
              keywords={[settingsPages[page].name, ...settingsPages[page].keywords]}
              aside="Settings"
              choose={go(() => navigate({ to: "/settings/$page", params: { page } }))}
            >
              {settingsPages[page].name}
            </Item>
          ))}
        </CommandGroup>
        <CommandGroup heading="Look">
          {themes.map(({ theme, name }) => (
            <Item key={theme} id={name} choose={go(() => setPreference("theme", theme))}>
              {name}
            </Item>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

export function Search() {
  const { open, setOpen } = useMenu("search")
  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Search"
      description="Find a thread, a project or a setting"
      className="sm:max-w-xl"
    >
      <Found close={() => setOpen(false)} />
    </CommandDialog>
  )
}
