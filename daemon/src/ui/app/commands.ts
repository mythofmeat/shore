import { useMatchRoute, useParams } from "@tanstack/react-router"
import {
  BellDotIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CpuIcon,
  FolderPlusIcon,
  GaugeIcon,
  PaletteIcon,
  PanelLeftIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  ShuffleIcon,
  UserPlusIcon,
  type LucideIcon,
} from "lucide-react"
import { useChatCommands } from "@/chat/commands"
import type { Command } from "@/components/commands"
import { useLive, useThread } from "@/data/live"
import { usePause } from "@/data/pause"
import { setPreference } from "@/data/preferences"
import { shortcutName, type GlobalAction } from "@/data/shortcuts"
import { readOnlyThread, waitingOf } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { asks as projectAsks } from "@/projects/asks"
import type { Doings } from "@/search/search"
import { asks as characterAsks } from "@/settings/characters/asks"
import { moveCommands, threadCommands } from "@/threads/commands"

const themes = [
  { theme: "default", name: "Dark theme" },
  { theme: "light", name: "Light theme" },
  { theme: "fog", name: "Fog theme" },
] as const

export function useCommands(act: (action: GlobalAction) => unknown): Doings {
  const { thread: addressed } = useParams({ strict: false })
  const starting = useMatchRoute()({ to: "/c/$character/new" }) !== false
  const thread = useThread(addressed)
  const projects = useLive((live) => live.projects)
  const chatCommands = useChatCommands()
  const { paused, disabled, pause, resume } = usePause()

  const pressed = (id: GlobalAction, icon: LucideIcon, words: string): Command => ({
    id,
    name: shortcutName(id),
    words,
    icon,
    keys: id,
    run: () => act(id),
  })
  const choosing = [
    pressed("model", CpuIcon, "change switch"),
    pressed("effort", GaugeIcon, "change reasoning thinking"),
  ]

  const aboutThread = (open: ThreadView) => {
    const { first, last } = threadCommands(open, waitingOf([open], open.id, true).length > 0)
    const { look, change } = chatCommands(open)
    const own = [...first, ...last, ...look, ...change]
    if (readOnlyThread(open)) return own
    const answers = [
      pressed("regenerate", RefreshCwIcon, "regenerate retry redo reroll"),
      pressed("take", ShuffleIcon, "regenerate retry redo reroll"),
    ]
    return [...answers, ...choosing, ...own]
  }

  return {
    thread: addressed,
    about: thread === undefined ? (starting ? choosing : []) : aboutThread(thread),
    moves: thread === undefined ? [] : moveCommands(thread, projects),
    searched: [
      pressed("next-unread-thread", BellDotIcon, "unread replies"),
      pressed("previous-thread", ChevronUpIcon, "back up"),
      pressed("next-thread", ChevronDownIcon, "forward down"),
      pressed("sidebar", PanelLeftIcon, "toggle collapse"),
      {
        id: "new project",
        name: "New project…",
        words: "create",
        icon: FolderPlusIcon,
        run: () => projectAsks.create.openWithPayload({}),
      },
      {
        id: "new character",
        name: "New character…",
        words: "create",
        icon: UserPlusIcon,
        run: () => characterAsks.create.openWithPayload({}),
      },
      paused
        ? { id: "pause", name: "Resume Shore", words: "start continue", icon: PlayIcon, disabled, run: resume }
        : { id: "pause", name: "Pause Shore", words: "stop halt wakes", icon: PauseIcon, disabled, run: pause },
      ...themes.map(({ theme, name }) => ({
        id: name,
        name,
        words: "look colours appearance",
        icon: PaletteIcon,
        run: () => setPreference("theme", theme),
      })),
    ],
  }
}
