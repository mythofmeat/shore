import { useCompacting, whileCompacting } from "../../browser/chat/compacting.ts"
import { useLive, useThread } from "./live"
import { useOperation } from "./operations"
import { run, workspace } from "./shore"
import { useReplying } from "./transcript"
import type { ThreadContextUse } from "./types"
import { many } from "./words"

export function percentFull({ message_tokens: used, message_budget: room }: ThreadContextUse) {
  return room === 0 ? 100 : Math.min(100, Math.floor((used / room) * 100))
}

export function useContextUse() {
  const live = useLive((at) => ({ thread: at.thread, handover: at.handover, part: at.previousSegment?.index }))
  const replying = useReplying()
  const thread = useThread(live.thread ?? undefined)
  const { data } = useOperation(
    "context_use",
    {},
    { enabled: !replying, after: [thread?.last_active, live.handover, live.part] },
  )
  return data?.thread === live.thread ? data : undefined
}

export const useSummingUp = () =>
  useCompacting(useLive(({ character, thread, running }) => ({ character, thread, running })))

export async function sumUp(focus: string, keep: number | undefined) {
  const { character, thread } = workspace.getSnapshot()
  return whileCompacting({ character, thread }, async () => {
    const { compacted_turns: summed, retained_turns: kept } = await run("compact", {
      ...(keep === undefined ? {} : { keep_turns: keep }),
      ...(focus === "" ? {} : { focus }),
    })
    const now = workspace.getSnapshot()
    await workspace.refreshThreads()
    if (thread !== null && now.character === character && now.thread === thread) {
      await run("switch_thread", { name: thread, resync: true })
    }
    return `Summed up ${many(summed, "turn")}${kept === 0 ? "" : ` and kept the last ${kept} as ${kept === 1 ? "it was" : "they were"}`}.`
  })
}
