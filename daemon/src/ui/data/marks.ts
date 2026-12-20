import { useEffect, useSyncExternalStore } from "react"
import { shownAttempt, wholeMark, type Editing } from "../../browser/chat/reply_marks.ts"
import { plainOf } from "../../util/phrase.ts"
import { useLive } from "./live"
import { replyMarks, workspace } from "./shore"
import type { AttemptMarks, MarkKind, Message } from "./types"

export { plainOf, wholeMark }

export interface Rated {
  message: Message
  position: number
  place: Editing["place"]
}

export interface Reasons {
  kind: MarkKind
  tags: string[]
  reason: string
}

const scope = () => {
  const { character, thread } = workspace.getSnapshot()
  return `${character ?? ""}/${thread ?? "main"}`
}

export function useWantedMarks(messages: Message[]) {
  const settled = useLive((live) => live.status === "ready" && live.opening === null)
  useEffect(() => {
    if (!settled) return
    replyMarks.want(
      scope(),
      messages.filter(({ role }) => role === "assistant"),
    )
  }, [settled, messages])
}

function attemptOf(message: Message, position: number | undefined): AttemptMarks | undefined {
  const attempts = replyMarks.attempts(message)
  return position === undefined ? shownAttempt(attempts) : attempts?.find((attempt) => attempt.position === position)
}

export const useMarks = (message: Message, position?: number) =>
  useSyncExternalStore(replyMarks.subscribe, () => attemptOf(message, position))

export const shownPosition = (message: Message, attempt: AttemptMarks | undefined) =>
  attempt?.position ?? (message.alt_index ?? 0) + 1

export function useExplaining({ message, position, place }: Rated) {
  const editing = useSyncExternalStore(replyMarks.subscribe, () => replyMarks.editing())
  return editing?.ref === message.msg_id && editing.position === position && editing.place === place
    ? editing
    : undefined
}

export const explain = ({ message, position, place }: Rated, phrase: string | null) =>
  replyMarks.edit({ ref: message.msg_id, position, phrase, place })

export const stopExplaining = () => replyMarks.edit(null)

export async function rate(rated: Rated, kind: MarkKind) {
  const { message, position } = rated
  if (wholeMark(attemptOf(message, position))?.kind !== kind)
    await replyMarks.mark(scope(), message, position, { kind })
  explain(rated, null)
}

export async function ratePhrase(message: Message, kind: MarkKind, phrase: string) {
  const attempt = attemptOf(message, undefined)
  const position = shownPosition(message, attempt)
  const same = (held: string | null) => held !== null && plainOf(held).text === plainOf(phrase).text
  const marked =
    attempt?.marks.find((mark) => mark.kind === kind && same(mark.phrase)) ??
    (await replyMarks.mark(scope(), message, position, { kind, phrase }))
  explain({ message, position, place: "row" }, marked.phrase)
}

export async function giveReasons({ message, position }: Rated, phrase: string | null, { kind, ...why }: Reasons) {
  await replyMarks.mark(scope(), message, position, { kind, ...(phrase === null ? {} : { phrase }), ...why })
  stopExplaining()
}

export async function unrate({ message, position }: Rated, phrase: string | null) {
  await replyMarks.unmark(scope(), message, position, phrase)
}

export function useReasons(kind: MarkKind) {
  useSyncExternalStore(replyMarks.subscribe, replyMarks.getSnapshot)
  return replyMarks.tags(kind)
}
