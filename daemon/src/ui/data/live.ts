import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import { runningIn, type Doing, type Looking } from "../../browser/sidebar/order.ts"
import type { WorkspaceSnapshot } from "../../browser/workspace.ts"
import { requests, workspace } from "./shore"
import type { ThreadView } from "./types"

const useSnapshot = create<WorkspaceSnapshot>()(() => workspace.getSnapshot())

workspace.subscribe(() => useSnapshot.setState(workspace.getSnapshot(), true))

export const useLive = <Part>(select: (live: WorkspaceSnapshot) => Part) => useSnapshot(useShallow(select))

export const useReady = () => useLive((live) => live.status === "ready")

export const useCharacter = () => useLive((live) => live.character ?? "")

export const useProject = (id: string | undefined) =>
  useLive((live) => live.projects.find((project) => project.id === id))

export const useThread = (id: string | undefined) => useLive((live) => live.threads.find((thread) => thread.id === id))

export function useDoing(): (thread: Pick<ThreadView, "id">) => Doing | undefined {
  const [character, running] = useLive((live) => [live.character, live.running] as const)
  useSyncExternalStore(requests.subscribe, requests.getSnapshot)
  return ({ id }) => (requests.activeIn({ character, thread: id }) ? "replying" : runningIn(running, character).get(id))
}

const watchFocus = (notify: () => void) => {
  const events = ["focus", "blur"]
  for (const event of events) addEventListener(event, notify)
  return () => {
    for (const event of events) removeEventListener(event, notify)
  }
}

export const useWindowFocused = () => useSyncExternalStore(watchFocus, () => document.hasFocus())

export function useLooking(shown?: string): Looking {
  const open = useLive((live) => live.thread)
  return { open, shown: shown ?? open, focused: useWindowFocused() }
}
