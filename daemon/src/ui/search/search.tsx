import { useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import {
  ActivityIcon,
  ArchiveIcon,
  EyeOffIcon,
  FolderIcon,
  MessageSquareIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  UserIcon,
} from "lucide-react"
import type { Command as Doable } from "@/components/commands"
import { Mark, type Marked } from "@/components/mark"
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
import { Kbd } from "@/components/ui/kbd"
import { useConfigKeys } from "@/data/configuration"
import { useLive } from "@/data/live"
import { useMenu } from "@/data/open"
import { found } from "@/data/search"
import { settingsPageIds, settingsPages } from "@/data/settings-pages"
import { useKeys } from "@/data/shortcuts"
import {
  previousVisit,
  readOnlyThread,
  recency,
  recentThreads,
  runningIn,
  switcherThreads,
  threadLabel,
  threadsByCharacter,
} from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { useDates } from "@/hooks/use-dates"

const RECENT = 6
const MOST = 60

export interface Doings {
  thread: string | undefined
  about: Doable[]
  moves: Doable[]
  searched: Doable[]
}

interface Entry extends Doable {
  aside?: string
  mark?: Marked | undefined
  yields?: boolean
}

const possible = ({ disabled }: Doable) => disabled !== true

function noteOf(thread: ThreadView, open: boolean) {
  if (open) return "open now"
  if (readOnlyThread(thread)) return "archived"
  if (thread.quiet === true) return "quiet wake"
  return thread.hidden === undefined ? undefined : "hidden"
}

function useThreadEntries(open: string | undefined) {
  const navigate = useNavigate()
  const { shortDay } = useDates()
  const live = useLive(({ characters, character, threads, allThreads, running }) => ({
    characters,
    character,
    threads,
    allThreads,
    running,
  }))
  const everyone = threadsByCharacter(live)
  const here = { character: live.character, thread: open ?? null }
  const previous = previousVisit(here.character, here.thread)
  const others = switcherThreads(everyone, here, previous)
  const recent = recentThreads(others, previous, RECENT)
  const listed = new Set(others.map(({ thread }) => thread))

  const entryOf = ({ character, thread }: (typeof others)[number]): Entry => {
    const note = noteOf(thread, character === here.character && thread.id === open)
    return {
      id: `thread ${character}/${thread.id}`,
      name: threadLabel(thread),
      words: `${character} ${thread.id} thread`,
      yields: true,
      icon: MessageSquareIcon,
      aside: `${character}, ${note ?? shortDay(recency(thread))}`,
      mark: runningIn(live.running, character).has(thread.id)
        ? "working"
        : (thread.unread ?? 0) > 0
          ? "unread"
          : undefined,
      run: () => navigate({ to: "/c/$character/t/$thread", params: { character, thread: thread.id } }),
    }
  }

  const rest = everyone.flatMap(({ character, threads }) =>
    threads.filter((thread) => !listed.has(thread)).map((thread) => ({ character, thread })),
  )
  return { recent: recent.map(entryOf), every: [...others, ...rest].map(entryOf) }
}

function usePlaces() {
  const navigate = useNavigate()
  const { character, characters, projects } = useLive((live) => ({
    character: live.character ?? "",
    characters: live.characters,
    projects: live.projects,
  }))
  const to = (place: "new" | "projects" | "activity" | "archived" | "hidden") => () =>
    navigate({ to: `/c/$character/${place}`, params: { character } })

  const pages: Entry[] = [
    {
      id: "new-thread",
      name: "New thread",
      words: "start chat",
      icon: SquarePenIcon,
      keys: "new-thread",
      run: to("new"),
    },
    { id: "projects", name: "Projects", words: "folders", icon: FolderIcon, run: to("projects") },
    { id: "activity", name: "Activity", words: "reminders wakes quiet", icon: ActivityIcon, run: to("activity") },
    { id: "archived", name: "Archived", words: "threads projects", icon: ArchiveIcon, run: to("archived") },
    { id: "hidden", name: "Hidden", words: "threads", icon: EyeOffIcon, run: to("hidden") },
  ]
  const people: Entry[] = characters.map(({ name }) => ({
    id: `character ${name}`,
    name,
    words: "character",
    icon: UserIcon,
    aside: "Character",
    run: () => navigate({ to: "/c/$character", params: { character: name } }),
  }))
  const shownProjects: Entry[] = projects.map(({ id, name, folder, archived }) => ({
    id: `project ${id}`,
    name,
    words: `project ${folder ?? ""}`,
    icon: FolderIcon,
    aside: archived === undefined ? "Project" : "Archived project",
    run: () => navigate({ to: "/c/$character/projects/$project", params: { character, project: id } }),
  }))
  const settings: Entry[] = settingsPageIds.map((page) => ({
    id: `settings ${page}`,
    name: settingsPages[page].name,
    words: ["settings", ...settingsPages[page].keywords].join(" "),
    icon: SettingsIcon,
    aside: "Settings",
    run: () => navigate({ to: "/settings/$page", params: { page } }),
  }))
  return { pages: character === "" ? [] : pages, people, projects: shownProjects, settings }
}

function useConfigEntries(searching: boolean): Entry[] | undefined {
  const navigate = useNavigate()
  return useConfigKeys(searching)?.map((key) => ({
    id: `config ${key}`,
    name: key,
    icon: SlidersHorizontalIcon,
    aside: "Configuration",
    run: () => navigate({ to: "/settings/$page", params: { page: "configuration" }, search: { find: key } }),
  }))
}

function Item({ entry, close }: { entry: Entry; close: () => void }) {
  const { id, name, icon: Icon, keys, aside, mark, run } = entry
  const chord = useKeys(keys)
  const choose = () => {
    close()
    void run()
  }
  return (
    <CommandItem value={id} onSelect={choose}>
      <Icon className="text-muted-foreground" />
      <span className="truncate">{name}</span>
      <Mark is={mark} />
      <CommandShortcut className="flex shrink-0 items-center gap-3 tracking-normal">
        {aside}
        {chord ? <Kbd className="pointer-coarse:hidden">{chord}</Kbd> : null}
      </CommandShortcut>
    </CommandItem>
  )
}

function Found({ thread, about, moves, searched, close }: Doings & { close: () => void }) {
  const [query, setQuery] = useState("")
  const searching = query.trim() !== ""
  const threads = useThreadEntries(thread)
  const { pages, people, projects, settings } = usePlaces()
  const config = useConfigEntries(searching)
  const aboutThread = [...about, ...moves].map((each) => ({ ...each, aside: "This thread" }))
  const everything = [...aboutThread, ...pages, ...people, ...projects, ...settings, ...searched, ...threads.every]

  const results = [...found(everything.filter(possible), query), ...found(config ?? [], query)].slice(0, MOST)
  const groups = [
    { heading: "Threads", entries: threads.recent },
    { heading: "Go to", entries: [...pages, ...people] },
    { heading: "This thread", entries: about.filter(possible) },
  ]
  const items = (entries: Entry[]) => entries.map((entry) => <Item key={entry.id} entry={entry} close={close} />)

  return (
    <Command loop shouldFilter={false}>
      <CommandInput placeholder="Search threads, settings, actions" value={query} onValueChange={setQuery} />
      <CommandList className="max-h-96 max-sm:max-h-64">
        {searching ? (
          <>
            <CommandEmpty>{config === undefined ? "Looking…" : "Nothing matches that."}</CommandEmpty>
            <CommandGroup aria-label="Found">{items(results)}</CommandGroup>
          </>
        ) : (
          groups
            .filter(({ entries }) => entries.length > 0)
            .map(({ heading, entries }) => (
              <CommandGroup key={heading} heading={heading}>
                {items(entries)}
              </CommandGroup>
            ))
        )}
      </CommandList>
    </Command>
  )
}

export function Search(doings: Doings) {
  const { open, setOpen } = useMenu("search")
  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Search"
      description="Find a thread, a project or a setting, or do something"
      className="top-24 max-sm:top-4 sm:max-w-xl"
    >
      <Found {...doings} close={() => setOpen(false)} />
    </CommandDialog>
  )
}
