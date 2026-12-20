import { useLive } from "./live"
import { useOperation } from "./operations"
import { run, workspace } from "./shore"
import type { SegmentSummary } from "./types"

export async function saveHandover(text: string) {
  await run("segments", { action: "handover", value: text === "" ? null : text })
}

export const openPart = ({ index }: SegmentSummary) => workspace.openSegment(index)

export const backToNow = () => workspace.closeSegment()

export const loadEarlier = () => workspace.loadEarlierInSegment()

const isEmptied = (part: SegmentSummary | null | undefined) => part?.first_message_at === null

export function usePart() {
  const shown = useShownPart()
  const { part, before, after } = shown
  const here = part?.index ?? Infinity
  const { data } = useOperation("segments", {}, { enabled: isEmptied(before) || isEmptied(after) })
  const parts = data !== undefined && "segments" in data ? data.segments.filter((each) => !isEmptied(each)) : []
  return {
    ...shown,
    before: isEmptied(before) ? parts.findLast(({ index }) => index < here) : before,
    after: isEmptied(after) ? parts.find(({ index }) => index > here) : after,
  }
}

function useShownPart() {
  return useLive((live) => {
    const view = live.segmentView
    return {
      part: view?.segment,
      before: view === null ? live.previousSegment : view.previous,
      after: view?.next,
      more: view?.hasEarlier === true,
      opening: view === null ? live.handover : view.handover,
      closing: view?.segment.handover ?? null,
      news:
        view !== null &&
        ((live.messages.at(-1)?.msg_id ?? null) !== view.seenLive || live.streams.some((stream) => !stream.final)),
    }
  })
}
