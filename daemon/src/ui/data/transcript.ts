import { useSyncExternalStore } from "react"
import { regenReplaces, replyBlocks, savedPart, visibleStreams } from "../../browser/chat/transcript.ts"
import { mediaSource, type LiveImage } from "../../browser/media.ts"
import { liveTurn } from "../../browser/workspace.ts"
import type { ContentBlock } from "../../protocol/types.ts"
import { useLive } from "./live"
import { requests } from "./shore"
import type { Message } from "./types"

export {
  blockViews,
  bodyItems,
  chatLogMessageId,
  formatToolInput,
  isChatLogTool,
  lastTurnIndex,
  messageCopyLabel,
  swipeState,
  toolSummary,
  type BlockView,
  type StepView,
} from "../../browser/chat/transcript.ts"
export { INTERRUPTED_REPLY_NOTE } from "../../engine/interrupted_note.ts"

export interface Reply {
  id: string
  blocks: ContentBlock[]
  images: LiveImage[]
  done: boolean
  cut: boolean
}

export function useReplying() {
  const { character, thread, streaming } = useLive((live) => ({
    character: live.character,
    thread: live.thread,
    streaming: live.streams.some((stream) => !stream.final),
  }))
  useSyncExternalStore(requests.subscribe, requests.getSnapshot)
  return streaming || requests.activeIn({ character, thread })
}

export function useTranscript(): { messages: Message[]; replies: Reply[] } {
  const { messages, streams, media, character, thread, past } = useLive((live) => ({
    messages: live.messages,
    streams: live.streams,
    media: live.media,
    character: live.character,
    thread: live.thread,
    past: live.segmentView?.messages,
  }))
  const active = useSyncExternalStore(requests.subscribe, requests.getSnapshot)
  if (past !== undefined) return { messages: past, replies: [] }

  const scope = { character, thread }
  const shown = visibleStreams(streams, messages, active)
  const awaited = shown.length === 0 ? requests.awaitingStream(scope) : undefined
  const replaced = new Set(regenReplaces(messages, shown, requests.pendingRegens(scope).length > 0))
  const kept = messages.filter(({ msg_id }) => !replaced.has(msg_id))
  const merged = new Set<string>()
  const replies = (awaited === undefined ? shown : [liveTurn(awaited, awaited)]).map((stream) => {
    const saved = savedPart(kept, stream)
    if (saved !== undefined) merged.add(saved.msg_id)
    return {
      id: stream.key,
      blocks: replyBlocks(stream, saved),
      images: media.filter(({ rid }) => rid === stream.rid),
      done: stream.final,
      cut: stream.previewLimited === true,
    }
  })
  return { messages: kept.filter(({ msg_id }) => !merged.has(msg_id)), replies }
}

export { mediaSource }
