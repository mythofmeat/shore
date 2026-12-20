import { ReadMarks } from "../../browser/chat/read_marks.ts"
import { ReplyMarkStore } from "../../browser/chat/reply_marks.ts"
import { ConversationRequests } from "../../browser/chat/requests.ts"
import { conversationCharacter, droppedNotice } from "../../browser/chat/sending.ts"
import { UnsentMessages } from "../../browser/chat/unsent.ts"
import { BrowserConnection } from "../../browser/connection.ts"
import { listRequests } from "../../browser/request_history.ts"
import { Workspace } from "../../browser/workspace.ts"
import { placeIn } from "./addresses"

export { copyText } from "../../browser/clipboard.ts"

declare const SHORE_WEB_CONTRACT: string
declare const SHORE_WEB_PROTOCOL: number

export const connection = new BrowserConnection({
  origin: location.origin,
  contract: SHORE_WEB_CONTRACT,
  protocol: SHORE_WEB_PROTOCOL,
  ...placeIn(location.pathname),
})

export const requests = new ConversationRequests(connection)

export const workspace: Workspace = new Workspace(
  connection,
  listRequests,
  (draw) => void requestAnimationFrame(draw),
  (rid) => requests.getSnapshot().has(rid) || workspace.actions.pendingOperation(rid) !== undefined,
)

export const readMarks = new ReadMarks(workspace, () => document.hasFocus())

export const replyMarks = new ReplyMarkStore((name, input) => workspace.actions.run(name, input))

export const unsentMessages = new UnsentMessages(connection, listRequests, ({ conversation }, dropped) => {
  const to = conversationCharacter(conversation)
  const message = to === undefined ? "Your last message" : `Your last message to ${to}`
  workspace.report(`${message} wasn't sent. It's back in the message box.${droppedNotice(dropped)}`)
})

export const run: typeof workspace.actions.run = (name, input, options) => workspace.actions.run(name, input, options)

export async function readAgain(character: string | null, thread: string | null) {
  const { opening, ...open } = workspace.getSnapshot()
  if (thread === null || opening !== null || open.character !== character || open.thread !== thread) return
  await run("switch_thread", { name: thread, resync: true })
}

export function report(error: unknown) {
  workspace.report(error)
}

export function perform(work: () => Promise<unknown>) {
  work().catch(report)
}
