import { create } from "zustand"
import type { ThreadView } from "@/data/types"

interface Selection {
  project: string | undefined
  ticked: string[]
}

const useSelection = create<Selection>()(() => ({ project: undefined, ticked: [] }))

export const select = (project: string, ticked: string[]) => useSelection.setState({ project, ticked })

export const stopSelecting = () => useSelection.setState({ project: undefined, ticked: [] })

export function stopSelectingIn(project: string) {
  if (useSelection.getState().project === project) stopSelecting()
}

export function leaveSelection() {
  if (useSelection.getState().ticked.length === 0) stopSelecting()
}

function among({ project, ticked }: Selection, id: string | undefined, threads: ThreadView[]) {
  if (id === undefined || project !== id) return undefined
  const here = threads.filter((thread) => thread.project === id && ticked.includes(thread.id))
  return here.length === 0 && ticked.length > 0 ? undefined : here
}

export const selectedIn = (project: string | undefined, threads: ThreadView[]) =>
  among(useSelection.getState(), project, threads)

export const useSelected = (project: string, threads: ThreadView[]) => among(useSelection(), project, threads)
