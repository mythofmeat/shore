import type { KeyboardEvent } from "react"
import { toast } from "@/components/ui/toast"
import { editMessage } from "@/data/editing"
import { rate, shownPosition } from "@/data/marks"
import { quote } from "@/data/message-box"
import { answersOf, showAnswer } from "@/data/messages"
import { stop } from "@/data/sending"
import { copyText, perform, replyMarks, workspace } from "@/data/shore"
import { pressedInBox as boxAction, pressedOnMessage, type KeyInput, type MessageAction } from "@/data/shortcuts"
import type { MarkKind, Message } from "@/data/types"
import { asks } from "./asks"
import { selectLatest } from "./selection"

const inThread = () => workspace.getSnapshot().messages

const isOwn = ({ role, origin }: Message) => role === "user" && origin !== "autonomous"

function editLast() {
  const own = inThread().findLast(isOwn)
  if (own !== undefined) editMessage(own.msg_id)
}

function stepAnswer(message: Message | undefined, step: 1 | -1) {
  if (message === undefined) return
  const { position, count } = answersOf(message)
  const next = position + step
  if (next >= 1 && next <= count) perform(() => showAnswer(message, next))
}

export function pressedInBox(event: KeyInput, empty: boolean, replying: boolean) {
  const action = boxAction(event)
  if (action === "stop") {
    if (replying) stop()
    else selectLatest()
    return true
  }
  if (action === undefined || !empty) return false
  if (action === "edit-last") editLast()
  else if (!replying) {
    const latest = inThread().findLast(({ role }) => role === "assistant")
    stepAnswer(latest, action === "next-response" ? 1 : -1)
  }
  return true
}

function like(message: Message, kind: MarkKind) {
  const attempt = replyMarks.attempts(message)?.find(({ shown }) => shown)
  perform(() => rate({ message, position: shownPosition(message, attempt), place: "row" }, kind))
}

function act(action: MessageAction, message: Message, { readOnly, busy }: { readOnly: boolean; busy: boolean }) {
  const theirs = message.role === "assistant"
  const changeable = !readOnly && (theirs || isOwn(message))
  switch (action) {
    case "copy-message":
      return perform(async () => {
        await copyText(message.content)
        toast.add({ title: "Copied" })
      })
    case "quote-message":
      return readOnly ? undefined : quote(message.content)
    case "edit-message":
      return changeable ? editMessage(message.msg_id) : undefined
    case "delete-message":
      return changeable ? asks.remove.openWithPayload(message) : undefined
    case "like-message":
      return theirs ? like(message, "like") : undefined
    case "dislike-message":
      return theirs ? like(message, "dislike") : undefined
    case "message-previous-response":
      return theirs && !readOnly && !busy ? stepAnswer(message, -1) : undefined
    case "message-next-response":
      return theirs && !readOnly && !busy ? stepAnswer(message, 1) : undefined
    case "message-steps":
      return undefined
  }
}

export function pressedOnRow(
  event: KeyboardEvent<HTMLElement>,
  message: Message,
  state: { readOnly: boolean; busy: boolean },
) {
  if (event.target !== event.currentTarget) return
  const action = pressedOnMessage(event)
  if (action === undefined || action === "previous-message" || action === "next-message") return
  event.preventDefault()
  if (action === "message-steps") event.currentTarget.querySelector<HTMLElement>("button[aria-expanded]")?.click()
  else act(action, message, state)
}
