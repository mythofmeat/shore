import { run, workspace } from "./shore"
import type { Message } from "./types"

export interface Place {
  message?: string
  wake?: string
  asked?: string
}

const isOwn = ({ role, origin }: Message) => role === "user" && origin !== "autonomous"

export function messageAt({ message, wake, asked }: Place, messages: Message[]) {
  if (message !== undefined) return messages.find(({ msg_id: id }) => id === message)
  if (wake !== undefined) return messages.find((each) => each.wake?.at === wake)
  const before = Date.parse(asked ?? "")
  return messages.findLast((each) => isOwn(each) && Date.parse(each.timestamp) <= before)
}

async function partWith({ message, wake, asked }: Place, thread: string) {
  if (message !== undefined) {
    const result = await run("segments", { action: "find", msg_ids: [message] })
    const copies = "found" in result ? result.found.flatMap((found) => found.copies) : []
    return copies.find((copy) => copy.thread === thread && copy.segment !== null)?.segment ?? undefined
  }
  const at = Date.parse(wake ?? asked ?? "")
  const result = await run("segments", { thread })
  const parts = "segments" in result ? result.segments : []
  return parts.filter((part) => Date.parse(part.first_message_at ?? "") <= at).toSorted((a, b) => b.index - a.index)[0]
    ?.index
}

export async function lookEarlier(place: Place): Promise<boolean> {
  const { thread, segmentView: part } = workspace.getSnapshot()
  if (part !== null) {
    if (part.hasEarlier) await workspace.loadEarlierInSegment()
    return part.hasEarlier
  }
  const index = thread === null ? undefined : await partWith(place, thread)
  if (index === undefined) return false
  await workspace.openSegment(index)
  return true
}
