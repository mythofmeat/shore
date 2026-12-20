import { beforeEach, describe, expect, spyOn, test } from "bun:test"
import type { ImageUpload } from "../../src/protocol/client.ts"
import { partPage, refusal, settled, useShore } from "./shore.ts"

const page = useShore()

const sending = () => import("../../src/ui/data/sending.ts")
const drafts = () => import("../../src/browser/drafts.ts")
const addresses = () => import("../../src/ui/data/addresses.ts")

const STORY = JSON.stringify(["ada", "story"])
const NEW = JSON.stringify(["ada", null, "new"])

const content = (text: string, images: ImageUpload[] = []) => ({ text, images })
const file = (name: string, size: number, type: string) => new File([new Uint8Array(size)], name, { type })
const upload = (name: string, mime_type = "text/plain"): ImageUpload => ({ filename: name, mime_type, data: "aGk=" })
const megabytes = (count: number) => count * 1024 * 1024

const draftOf = async (conversation: string) => (await drafts()).browserDraft(conversation)

async function waiting() {
  const database = Promise.withResolvers<IDBDatabase>()
  const request = indexedDB.open("shore-drafts")
  request.addEventListener("success", () => database.resolve(request.result))
  const db = await database.promise
  const rows = Promise.withResolvers<number>()
  const count = db.transaction("sending").objectStore("sending").count()
  count.addEventListener("success", () => rows.resolve(count.result))
  const left = await rows.promise
  db.close()
  return left
}

const ridOf = (type: string) => {
  const [frame] = page.sent(type)
  if (frame === undefined) throw new Error(`no ${type} was sent`)
  return frame["rid"]
}

const accept = (type = "message") => page.socket.receive({ type: "request_accepted", rid: ridOf(type) })

const finish = (outcome: string, type = "message", message?: string) =>
  page.socket.receive({
    type: "request_finished",
    rid: ridOf(type),
    outcome,
    ...(message === undefined ? {} : { error: { code: "internal_error", message } }),
  })

async function start(text: string, images: ImageUpload[] = []) {
  const { sendMessage } = await sending()
  const draft = await draftOf(STORY)
  await draft.save(content(text, images))
  const done = sendMessage("ada", "story", content(text, images))
  await settled()
  return { draft, done }
}

beforeEach(async () => {
  for (const conversation of [STORY, NEW]) await (await draftOf(conversation)).save(content(""))
})

describe("files", () => {
  test("pictures are told apart from other files", async () => {
    const { isPicture } = await sending()
    expect(["image/png", "image/jpeg", "image/webp", "image/gif"].map((type) => isPicture(upload("a", type)))).toEqual([
      true,
      true,
      true,
      true,
    ])
    expect(isPicture(upload("a", "image/svg+xml"))).toBe(false)
    expect(isPicture({ filename: "a", data: "" })).toBe(false)
  })

  test("what's in a file is read as it is", async () => {
    const { readFiles } = await sending()
    expect(await readFiles([new File(["hi"], "note.txt", { type: "text/plain" })])).toEqual([
      { filename: "note.txt", mime_type: "text/plain", data: "aGk=" },
    ])
  })

  test("a picture can be up to 5 MB, and another file up to 20", async () => {
    const { readFiles } = await sending()
    expect(await readFiles([file("ok.png", megabytes(5), "image/png")])).toHaveLength(1)
    expect(await refusal(readFiles([file("big.png", megabytes(5) + 1, "image/png")]))).toContain(
      "“big.png” is too big. Pictures can be up to 5 MB.",
    )
    expect(await readFiles([file("ok.zip", megabytes(5) + 1, "application/zip")])).toHaveLength(1)
    expect(await refusal(readFiles([file("big.zip", megabytes(20) + 1, "application/zip")]))).toContain(
      "“big.zip” is too big. Files can be up to 20 MB.",
    )
  })

  test("a file that can't be read says so", async () => {
    const { readFiles } = await sending()
    using _ = spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      this.dispatchEvent(new ProgressEvent("error"))
    })
    expect(await refusal(readFiles([file("gone.txt", 1, "text/plain")]))).toContain("Couldn’t read “gone.txt”.")
  })

  test("a reader that comes back without text says so too", async () => {
    const { readFiles } = await sending()
    using _ = spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      this.dispatchEvent(new ProgressEvent("load"))
    })
    expect(await refusal(readFiles([file("odd.txt", 1, "text/plain")]))).toContain("Couldn’t read “odd.txt”.")
  })

  test("a message carries up to 16, counting those it already has", async () => {
    const { attach, readFiles } = await sending()
    const many = (count: number) => Array.from({ length: count }, (_, index) => upload(`${index}.txt`))
    const files = (count: number) => Array.from({ length: count }, () => file("a.txt", 1, "text/plain"))
    expect(await readFiles(files(16))).toHaveLength(16)
    expect(await refusal(readFiles(files(17)))).toContain("A message can carry up to 16 files.")
    expect(attach([upload("new.txt")], content("", many(15))).images.map(({ filename }) => filename)).toEqual([
      ...many(15).map(({ filename }) => filename),
      "new.txt",
    ])
    expect(() => attach([upload("new.txt")], content("", many(16)))).toThrow("A message can carry up to 16 files.")
    expect(() => attach([upload("x".repeat(5000))], content(""))).toThrow("too long")
  })
})

describe("sending a message", () => {
  test("it goes to the open thread at once, and leaves the box empty", async () => {
    const { draft, done } = await start("Hello", [upload("note.txt")])
    expect(page.sent("message")).toMatchObject([{ text: "Hello", stream: true, image_data: [upload("note.txt")] }])
    expect(draft.current).toEqual(content(""))
    expect(await waiting()).toBe(1)
    accept()
    await settled()
    expect(await waiting()).toBe(0)
    finish("completed")
    await done
    expect(page.error()).toBe("")
    expect(draft.current).toEqual(content(""))
  })

  test("one that finishes without being confirmed first isn't kept either", async () => {
    const { draft, done } = await start("Hello")
    finish("completed")
    await done
    expect(await waiting()).toBe(0)
    expect(draft.current).toEqual(content(""))
    expect(page.error()).toBe("")
  })

  test("one that Shore turns down comes back, with the reason", async () => {
    const { draft, done } = await start("Hello")
    finish("failed", "message", "The thread is full.")
    await done
    expect(draft.current).toEqual(content("Hello"))
    expect(page.error()).toBe("The thread is full. It’s back in the message box.")
    expect(await waiting()).toBe(0)
  })

  test("one that's turned down without a reason says that much", async () => {
    const { done } = await start("Hello")
    finish("failed")
    await done
    expect(page.error()).toBe("The message wasn’t sent. It’s back in the message box.")
  })

  test("one that's stopped before it's saved comes back quietly", async () => {
    const { draft, done } = await start("Hello")
    finish("cancelled")
    await done
    expect(draft.current).toEqual(content("Hello"))
    expect(page.error()).toBe("")
  })

  test("once it's saved it stays sent, whatever becomes of the reply", async () => {
    const { draft, done } = await start("Hello")
    accept()
    finish("failed", "message", "The model is down.")
    await done
    expect(draft.current).toEqual(content(""))
    expect(page.error()).toBe("The model is down.")
  })

  test("a reply that fails without a reason says that much", async () => {
    const { done } = await start("Hello")
    accept()
    finish("failed")
    await done
    expect(page.error()).toBe("The reply failed.")
  })

  test("a saved one whose reply is stopped says nothing", async () => {
    const { draft, done } = await start("Hello")
    accept()
    finish("cancelled")
    await done
    expect(draft.current).toEqual(content(""))
    expect(page.error()).toBe("")
  })

  test("without room to keep it, it's still sent, and still comes back if it fails", async () => {
    const draft = await draftOf(STORY)
    await draft.save(content("Hello"))
    using _ = spyOn(draft, "send").mockImplementation(async () => {
      await draft.save(content(""))
      throw new Error("Draft storage is full.")
    })
    const { sendMessage } = await sending()
    const done = sendMessage("ada", "story", content("Hello"))
    await settled()
    expect(page.error()).toBe("Draft storage is full.")
    expect(page.sent("message")).toHaveLength(1)
    finish("failed", "message", "No.")
    await done
    expect(draft.current).toEqual(content("Hello"))
  })

  test("it's not sent into another thread", async () => {
    const { sendMessage } = await sending()
    expect(await refusal(sendMessage("ada", "other", content("Hello")))).toContain(
      "Another thread opened before your message was sent. It’s still in its message box.",
    )
    expect(await refusal(sendMessage("bob", "story", content("Hello")))).toContain("Another thread opened")
    await settled()
    expect(page.sent("message")).toEqual([])
  })

  test("it's not sent if another thread opens while it's being kept", async () => {
    const { sendMessage } = await sending()
    const draft = await draftOf(STORY)
    await draft.save(content("Hello"))
    const done = sendMessage("ada", "story", content("Hello"))
    const opened = page.shore.workspace.openThread("other")
    await done
    await opened
    expect(page.sent("message")).toEqual([])
    expect(draft.current).toEqual(content("Hello"))
    expect(page.error()).toBe("Another thread opened before your message was sent. It’s back in the message box.")
  })

  test("sending from an earlier part goes back to now", async () => {
    const { workspace } = page.shore
    page.answer(({ name }) => (name === "history_page" ? partPage(0) : undefined))
    await workspace.openSegment(0)
    expect(workspace.getSnapshot().segmentView).not.toBeNull()
    const { done } = await start("Hello")
    expect(workspace.getSnapshot().segmentView).toBeNull()
    finish("completed")
    await done
  })

  test("one that another tab already put back isn't put back twice", async () => {
    const { draft, done } = await start("Hello")
    await (await drafts()).forgetSending(String(ridOf("message")))
    finish("failed", "message", "No.")
    await done
    expect(draft.current).toEqual(content(""))
  })

  const submitting = async (submit: typeof page.shore.requests.submit) => {
    using _ = spyOn(page.shore.requests, "submit").mockImplementation(submit)
    const { draft, done } = await start("Hello")
    await done
    return draft
  }

  test("one that can't go out comes back with the reason", async () => {
    const draft = await submitting(() => Promise.reject(new Error("Wait for Shore to reconnect before sending")))
    expect(draft.current).toEqual(content("Hello"))
    expect(page.error()).toBe("Wait for Shore to reconnect before sending. It’s back in the message box.")
  })

  test("a connection lost after it was saved leaves it sent", async () => {
    const draft = await submitting((_name, _values, { accepted } = {}) => {
      accepted?.()
      return Promise.reject(new Error("Connection interrupted."))
    })
    expect(draft.current).toEqual(content(""))
    expect(page.error()).toBe("")
  })

  test("a connection lost before that leaves it to be settled on reconnecting", async () => {
    const { InterruptedRequestError } = await import("../../src/browser/connection.ts")
    const { forgetSending, unclaimedSending } = await drafts()
    let sent = ""
    const draft = await submitting((_name, _values, { rid = "" } = {}) => {
      sent = rid
      return Promise.reject(new InterruptedRequestError(rid))
    })
    expect(draft.current).toEqual(content(""))
    expect(page.error()).toBe("")
    expect((await unclaimedSending()).map(({ rid }) => rid)).toEqual([sent])
    await forgetSending(sent)
  })

  test("too many files stop it before anything is cleared", async () => {
    const { sendMessage } = await sending()
    const images = Array.from({ length: 17 }, (_, index) => upload(`${index}.txt`))
    const draft = await draftOf(STORY)
    await draft.save(content("Hello"))
    expect(await refusal(sendMessage("ada", "story", content("Hello", images)))).toContain("16")
    expect(draft.current).toEqual(content("Hello"))
    expect(page.sent("message")).toEqual([])
  })
})

describe("starting a thread", () => {
  const startNew = async (text: string, project?: string) => {
    const { startThread } = await sending()
    await (await draftOf(NEW)).save(content(text))
    const done = startThread("ada", project, content(text))
    await settled(24)
    return done
  }

  test("it's made, opened and sent the message, and the box for new threads is emptied", async () => {
    const { history } = await addresses()
    void startNew("Plan the garden").catch(() => undefined)
    await settled(24)
    expect(page.asked("create_thread")).toEqual([{ name: "plan-the-garden", auto_label: true }])
    expect(page.asked("thread_effort")).toEqual([])
    expect(page.sent("message")).toMatchObject([{ text: "Plan the garden" }])
    expect(history.location.pathname).toBe("/v4/c/ada/t/plan-the-garden")
    expect((await draftOf(NEW)).current).toEqual(content(""))
    expect((await draftOf(JSON.stringify(["ada", "plan-the-garden"]))).current).toEqual(content(""))
  })

  test("it gets the project, model and effort that were chosen, and the next one starts afresh", async () => {
    const { useNewThreadChoices } = await sending()
    useNewThreadChoices.setState({ ada: { model: "anthropic:claude", effort: "low" } })
    void startNew("Prune the roses", "garden").catch(() => undefined)
    await settled(24)
    expect(page.asked("create_thread")).toEqual([
      { name: "prune-the-roses", auto_label: true, project: "garden", model: "anthropic:claude" },
    ])
    expect(page.asked("thread_effort")).toEqual([{ name: "prune-the-roses", effort: "low" }])
    expect(useNewThreadChoices.getState()["ada"]).toEqual({})
  })

  test("going elsewhere meanwhile leaves the message in the new thread's box", async () => {
    const { history } = await addresses()
    const { startThread } = await sending()
    const before = history.location.pathname
    const left = await draftOf(JSON.stringify(["ada", "water-the-ferns"]))
    const { workspace } = page.shore
    const open = workspace.openThread.bind(workspace)
    using _ = spyOn(workspace, "openThread").mockImplementation(() => open("other"))
    expect(await refusal(startThread("ada", undefined, content("Water the ferns")))).toContain("Another thread opened")
    await settled()
    expect(left.current).toEqual(content("Water the ferns"))
    expect(page.sent("message")).toEqual([])
    expect(history.location.pathname).toBe(before)
  })

  test("files it can't carry stop it before a thread is made", async () => {
    const { startThread } = await sending()
    const images = Array.from({ length: 17 }, (_, index) => upload(`${index}.txt`))
    expect(await refusal(startThread("ada", undefined, content("Hello", images)))).toContain("16")
    await settled()
    expect(page.asked("create_thread")).toEqual([])
  })
})

describe("replies", () => {
  test("answering again asks for nothing special", async () => {
    const { answerAgain } = await sending()
    answerAgain()
    const [{ type, rid, ...asked } = {}] = page.sent("regen")
    expect({ type, rid: typeof rid }).toEqual({ type: "regen", rid: "string" })
    expect(asked).toEqual({ stream: true })
    finish("failed", "regen", "The model is down.")
    await settled()
    expect(page.error()).toBe("The model is down.")
  })

  test("a reply that fails without a reason says so", async () => {
    const { answerAgain } = await sending()
    answerAgain()
    finish("failed", "regen")
    await settled()
    expect(page.error()).toBe("The reply failed.")
  })

  test("another take carries the reason and the tags, if there are any", async () => {
    const { anotherTake } = await sending()
    const taking = anotherTake("Shorter", ["too long"])
    expect(page.sent("regen")).toMatchObject([{ another_take: true, reason: "Shorter", tags: ["too long"] }])
    finish("completed", "regen")
    await taking
    const plain = anotherTake("", [])
    const [, frame] = page.sent("regen")
    expect(Object.keys(frame ?? {}).toSorted()).toEqual(["another_take", "rid", "stream", "type"])
    page.socket.receive({ type: "request_finished", rid: frame?.["rid"], outcome: "completed" })
    await plain
    expect(page.error()).toBe("")
  })

  test("carrying on sends an empty message", async () => {
    const { carryOn } = await sending()
    carryOn()
    expect(page.sent("message")).toMatchObject([{ text: "" }])
    finish("completed")
  })

  test("stopping asks Shore to, and says when it can't", async () => {
    const { stop } = await sending()
    stop()
    expect(page.sent("cancel")).toHaveLength(1)
    using _ = spyOn(page.shore.connection, "cancel").mockImplementation(() => {
      throw new Error("offline")
    })
    stop()
    expect(page.error()).toBe("Shore is reconnecting. Try to stop it again in a moment.")
  })
})
