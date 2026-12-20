import type { KeyboardEvent } from "react"
import { editMessage } from "@/data/editing"
import { answersOf, showAnswer } from "@/data/messages"
import { stop } from "@/data/sending"
import { perform, workspace } from "@/data/shore"
import { pressedInBox as boxAction } from "@/data/shortcuts"

const inThread = () => workspace.getSnapshot().messages

function editLast() {
  const own = inThread().findLast(({ role, origin }) => role === "user" && origin !== "autonomous")
  if (own !== undefined) editMessage(own.msg_id)
}

function stepAnswer(step: 1 | -1) {
  const latest = inThread().findLast(({ role }) => role === "assistant")
  if (latest === undefined) return
  const { position, count } = answersOf(latest)
  const next = position + step
  if (next >= 1 && next <= count) perform(() => showAnswer(latest, next))
}

export function pressedInBox(event: KeyboardEvent, empty: boolean, replying: boolean) {
  const action = boxAction(event)
  if (action === "stop") {
    if (replying) stop()
    return replying
  }
  if (action === undefined || !empty) return false
  if (action === "edit-last") editLast()
  else if (!replying) stepAnswer(action === "next-response" ? 1 : -1)
  return true
}
