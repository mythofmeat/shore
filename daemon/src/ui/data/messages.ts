import { workspaceNote } from "../../browser/chat/workspace_note.ts"
import { report, run } from "./shore"
import { swipeState } from "./transcript"
import type { Message } from "./types"

export interface Changed {
  note: string | undefined
}

export async function showAnswer({ msg_id }: Message, position: number): Promise<Changed> {
  const { workspace } = await run("alt", { ref: msg_id, position })
  return { note: workspaceNote(workspace) }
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
  const { workspace } = await run("delete", { refs: msg_id })
  return { note: workspaceNote(workspace) }
}
