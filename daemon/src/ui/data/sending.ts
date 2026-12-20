import { create } from "zustand"
import { droppedNotice } from "../../browser/chat/sending.ts"
import { InterruptedRequestError } from "../../browser/connection.ts"
import { browserDraft, forgetSending, handOverSending, type DraftContent } from "../../browser/drafts.ts"
import { randomUUID } from "../../browser/platform.ts"
import { checkAttachments, imageUpload } from "../../browser/request_forms.ts"
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_PICTURE_BYTES } from "../../swp/limits.ts"
import { history, threadAddress } from "./addresses"
import { newThreadDraft, threadDraft } from "./drafts"
import { usePreferences } from "./preferences"
import { connection, perform, report, requests, run, workspace } from "./shore"
import { threadIdFromText } from "./threads"
import type { ImageUpload } from "./types"
import { ended, messageOf } from "./words"

const MOVED = "Another thread opened before your message was sent."
const TOO_MANY = `A message can carry up to ${MAX_ATTACHMENTS} files.`

const pictures = ["image/png", "image/jpeg", "image/webp", "image/gif"]

export const isPicture = ({ mime_type: type }: ImageUpload) => pictures.includes(type ?? "")

const streams = () => usePreferences.getState().streams

function isOpen(character: string, thread: string) {
  const { status, opening, ...open } = workspace.getSnapshot()
  const { selection } = connection
  return (
    status === "ready" &&
    opening === null &&
    [open, selection].every((at) => at.character === character && at.thread === thread)
  )
}

const asDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const fail = () => reject(new Error(`Couldn’t read “${file.name}”.`))
    reader.addEventListener("load", () => (typeof reader.result === "string" ? resolve(reader.result) : fail()))
    reader.addEventListener("error", fail)
    reader.readAsDataURL(file)
  })

async function readFile(file: File) {
  const picture = pictures.includes(file.type)
  const limit = picture ? MAX_PICTURE_BYTES : MAX_ATTACHMENT_BYTES
  if (file.size > limit) {
    throw new Error(
      `“${file.name}” is too big. ${picture ? "Pictures" : "Files"} can be up to ${limit / 1024 / 1024} MB.`,
    )
  }
  const url = await asDataUrl(file)
  return imageUpload(file, url.slice(url.indexOf(",") + 1))
}

export async function readFiles(files: File[]) {
  if (files.length > MAX_ATTACHMENTS) throw new Error(TOO_MANY)
  return Promise.all(files.map(readFile))
}

export function attach(files: ImageUpload[], draft: DraftContent) {
  const images = [...draft.images, ...files]
  if (images.length > MAX_ATTACHMENTS) throw new Error(TOO_MANY)
  checkAttachments(images)
  return { images }
}

export async function sendMessage(character: string, thread: string, content: DraftContent) {
  checkAttachments(content.images)
  if (!isOpen(character, thread)) throw new Error(`${MOVED} It’s still in its message box.`)
  workspace.closeSegment()

  const draft = browserDraft(threadDraft(character, thread))
  const rid = randomUUID()
  let stored = true
  let accepted = false

  const giveBack = async (reason: string | undefined) => {
    const { dropped } = await draft.restore(rid, stored ? undefined : content)
    if (reason !== undefined) report(`${ended(reason)} It’s back in the message box.${droppedNotice(dropped)}`)
  }

  await draft.send(rid, content).catch((error: unknown) => {
    stored = false
    report(error)
  })
  if (!isOpen(character, thread)) return giveBack(MOVED)

  try {
    const { outcome, error } = await requests.submit(
      "message",
      { stream: streams(), text: content.text, image_data: content.images },
      {
        rid,
        accepted: () => {
          accepted = true
          void forgetSending(rid).catch(() => undefined)
        },
      },
    )
    if (outcome !== "completed" && !accepted) {
      return await giveBack(outcome === "cancelled" ? undefined : (error?.message ?? "The message wasn’t sent."))
    }
    await forgetSending(rid).catch(() => undefined)
    if (outcome === "failed") report(error?.message ?? "The reply failed.")
  } catch (error) {
    if (accepted) return
    if (error instanceof InterruptedRequestError) handOverSending(rid)
    else await giveBack(messageOf(error))
  }
}

type Choice = { model?: string; effort?: string }

export const useNewThreadChoices = create<Record<string, Choice>>()(() => ({}))

export async function startThread(character: string, project: string | undefined, content: DraftContent) {
  checkAttachments(content.images)
  const taken = workspace.getSnapshot().threads.map(({ id }) => id)
  const name = threadIdFromText(content.text, taken)
  const { model, effort } = useNewThreadChoices.getState()[character] ?? {}
  await run("create_thread", {
    name,
    auto_label: true,
    ...(project === undefined ? {} : { project }),
    ...(model === undefined ? {} : { model }),
  })
  if (effort !== undefined) await run("thread_effort", { name, effort })
  await browserDraft(threadDraft(character, name)).save(content)
  await workspace.openThread(name)
  useNewThreadChoices.setState({ [character]: {} })
  if (isOpen(character, name)) history.replace(threadAddress(character, name))
  await browserDraft(newThreadDraft(character, project)).save({ text: "", images: [] })
  await sendMessage(character, name, content)
}

async function ask(kind: "message" | "regen", values: Record<string, unknown>) {
  const { outcome, error } = await requests.submit(kind, { stream: streams(), ...values })
  if (outcome === "failed") throw new Error(error?.message ?? "The reply failed.")
}

export const answerAgain = () => perform(() => ask("regen", {}))

export const anotherTake = (reason: string, tags: string[]) =>
  ask("regen", {
    another_take: true,
    ...(reason === "" ? {} : { reason }),
    ...(tags.length === 0 ? {} : { tags }),
  })

export const carryOn = () => perform(() => ask("message", { text: "", images: [] }))

export function stop() {
  try {
    connection.cancel()
  } catch {
    report("Shore is reconnecting. Try to stop it again in a moment.")
  }
}
