import { useLive } from "./live"
import { run, workspace } from "./shore"
import type { SegmentSummary } from "./types"

export async function saveHandover(text: string) {
  await run("segments", { action: "handover", value: text === "" ? null : text })
}

export const openPart = ({ index }: SegmentSummary) => workspace.openSegment(index)

export const backToNow = () => workspace.closeSegment()

export const loadEarlier = () => workspace.loadEarlierInSegment()

export function usePart() {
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
