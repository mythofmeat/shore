import { FileTextIcon, GitForkIcon, ImagesIcon, MessageSquarePlusIcon, ScissorsIcon } from "lucide-react"
import type { Command } from "@/components/commands"
import { useReady } from "@/data/live"
import { readOnlyThread } from "@/data/threads"
import { useReplying } from "@/data/transcript"
import type { ThreadView } from "@/data/types"
import { asks as threadAsks } from "@/threads/asks"
import { asks } from "./asks"

export function useChatCommands(): (thread: ThreadView) => { look: Command[]; change: Command[] } {
  const ready = useReady()
  const busy = useReplying()
  return (thread) => {
    const look: Command[] = [
      {
        id: "pictures",
        name: "Pictures…",
        words: "images photos videos gallery",
        icon: ImagesIcon,
        run: () => asks.pictures.openWithPayload({}),
      },
      {
        id: "prompt",
        name: "System prompt…",
        words: "instructions",
        icon: FileTextIcon,
        disabled: !ready,
        run: () => asks.prompt.openWithPayload(thread),
      },
    ]
    const fork: Command = {
      id: "fork",
      name: "Fork…",
      words: "branch copy duplicate",
      icon: GitForkIcon,
      disabled: !ready,
      run: () => threadAsks.fork.openWithPayload(thread),
    }
    if (readOnlyThread(thread)) return { look, change: [fork] }
    const sumUp: Command = {
      id: "sum up",
      name: "Sum up…",
      words: "compact context handover summarize shorten full",
      icon: ScissorsIcon,
      disabled: !ready || busy,
      run: () => asks.sumUp.openWithPayload({}),
    }
    const system: Command = {
      id: "system",
      name: "Add a system message…",
      words: "note instruction",
      icon: MessageSquarePlusIcon,
      disabled: !ready || busy,
      run: () => asks.system.openWithPayload({}),
    }
    return { look, change: [fork, sumUp, system] }
  }
}
