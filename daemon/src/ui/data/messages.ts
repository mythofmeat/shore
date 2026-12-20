import { workspaceNote } from "../../browser/chat/workspace_note.ts"
import { metadataLabel } from "../../browser/metadata.ts"
import { pushUndo } from "../../commands/purge_undo.ts"
import { useLive } from "./live"
import { readAgain, report, run, workspace } from "./shore"
import { swipeState } from "./transcript"
import type { Message, Purged } from "./types"

export { pushUndo }

export interface Changed {
  note: string | undefined
}

export type Purging = { refs: string[] } | { segment: number; thread: string } | { since: string }

export const isOwn = ({ role, origin }: Message) => role === "user" && origin !== "autonomous"

export function speakerOf(message: Message, character: string) {
  if (message.role === "assistant") return character
  if (message.role === "system") return "Note"
  return isOwn(message) ? "You" : "Reminder"
}

export async function showAnswer({ msg_id }: Message, position: number): Promise<Changed> {
  const { workspace: files } = await run("alt", { ref: msg_id, position })
  return { note: workspaceNote(files) }
}

export const answersOf = (message: Message) => swipeState(message)

export async function storedText({ msg_id, content }: Message) {
  const stored = await run("get", { ref: msg_id }).catch((error: unknown) => {
    report(error)
    return { content }
  })
  return stored.content
}

export async function changeText({ msg_id }: Message, content: string) {
  await run("edit", { ref: msg_id, content })
}

export async function deleteMessage({ msg_id }: Message): Promise<Changed> {
  const { workspace: files } = await run("delete", { refs: msg_id })
  return { note: workspaceNote(files) }
}

export async function purge(what: Purging): Promise<{ purged: Purged; notes: string[] }> {
  const { character, thread } = workspace.getSnapshot()
  const purged = await run("purge", what)
  await workspace.refreshThreads()
  if (!("refs" in what)) {
    workspace.closeSegment()
    await readAgain(character, thread)
  }
  return { purged, notes: purged.threads.flatMap(({ workspace: files }) => workspaceNote(files) ?? []) }
}

export async function addSystemMessage(text: string) {
  await run("inject_system", { text })
}

export function useWrittenWith({ msg_id: id, model }: Message) {
  const metadata = useLive((live) => live.metadata[id])
  return metadata === undefined ? model : metadataLabel(metadata)
}
