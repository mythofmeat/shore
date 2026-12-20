import { describe, expect, mock, spyOn, test } from "bun:test"
import { IDBObjectStore } from "fake-indexeddb"
import { createRef } from "react"
import type { MessageBox } from "../../src/ui/data/message-box.ts"
import { HOLD, refusal, settled, useShore } from "./shore.ts"

const page = useShore()

const ui = () => import("../../src/ui/data/drafts.ts")
const store = () => import("../../src/browser/drafts.ts")

const picture = { filename: "a.png", mime_type: "image/png", data: "aGk=" }

let count = 0
const somewhere = () => JSON.stringify(["ada", `thread-${(count += 1)}`])

describe("a draft", () => {
  test("threads, new threads and new threads in a project each have their own", async () => {
    const { newThreadDraft, threadDraft } = await ui()
    expect([threadDraft("ada", "story"), newThreadDraft("ada", undefined), newThreadDraft("ada", "garden")]).toEqual([
      '["ada","story"]',
      '["ada",null,"new"]',
      '["ada",null,"new","garden"]',
    ])
  })

  test("what was kept is there once it's loaded, and what's typed is kept", async () => {
    const { useDraft } = await ui()
    const { browserDraft } = await store()
    const conversation = somewhere()
    await browserDraft(conversation).save({ text: "Kept", images: [picture] })
    const { result } = await page.hook(() => useDraft(conversation))
    expect(result.current).toMatchObject({ draft: { text: "Kept", images: [picture] }, loaded: true, unsaved: false })
    await page.acting(() => result.current.edit(() => ({ text: "Typed" })))
    expect(result.current.draft).toEqual({ text: "Typed", images: [picture] })
    expect(browserDraft(conversation).current).toEqual({ text: "Typed", images: [picture] })
  })

  test("two quick changes build on each other", async () => {
    const { useDraft } = await ui()
    const { result } = await page.hook(() => useDraft(somewhere()))
    expect(result.current.draft).toEqual({ text: "", images: [] })
    const { edit } = result.current
    await page.acting(() => {
      edit(({ images }) => ({ images: [...images, picture] }))
      edit(({ images }) => ({ images: [...images, { ...picture, filename: "b.png" }] }))
    })
    expect(result.current.draft.images.map(({ filename }) => filename)).toEqual(["a.png", "b.png"])
  })

  test("until it's loaded the box waits", async () => {
    const { useDraft } = await ui()
    const { browserDraft } = await store()
    const conversation = somewhere()
    const draft = browserDraft(conversation)
    const loading = Promise.withResolvers<{ text: string; images: [] }>()
    draft.load = () => loading.promise
    const { result } = await page.hook(() => useDraft(conversation))
    expect(result.current).toMatchObject({ draft: { text: "", images: [] }, loaded: false })
    await page.acting(() => loading.resolve({ text: "Late", images: [] }))
    expect(result.current).toMatchObject({ draft: { text: "Late" }, loaded: true, unsaved: false })
  })

  test("one that can't be loaded still lets you write, and says it isn't kept", async () => {
    const { useDraft } = await ui()
    const { browserDraft } = await store()
    const conversation = somewhere()
    browserDraft(conversation).load = () => Promise.reject(new Error("blocked"))
    const { result } = await page.hook(() => useDraft(conversation))
    expect(result.current).toMatchObject({ draft: { text: "", images: [] }, loaded: true, unsaved: true })
  })

  test("a box that has gone takes no more notice", async () => {
    const { useDraft } = await ui()
    const { browserDraft } = await store()
    const conversation = somewhere()
    const unsubscribe = mock()
    browserDraft(conversation).subscribe = () => unsubscribe
    const { unmount } = await page.hook(() => useDraft(conversation))
    expect(unsubscribe).not.toHaveBeenCalled()
    unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  test("saving that fails is reported, and marked until it works again", async () => {
    const { useDraft } = await ui()
    const { browserDraft } = await store()
    const conversation = somewhere()
    const draft = browserDraft(conversation)
    const { result } = await page.hook(() => useDraft(conversation))
    const blocked = spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new Error("The disk is full.")
    })
    try {
      await page.acting(() => result.current.edit(() => ({ text: "Too much" })))
    } finally {
      blocked.mockRestore()
    }
    expect([page.error(), draft.unsaved, result.current.unsaved]).toEqual(["The disk is full.", true, true])
    expect(result.current.draft.text).toBe("Too much")
    await page.acting(() => result.current.edit(() => ({ text: "Fits" })))
    expect(result.current.unsaved).toBe(false)
  })
})

describe("threads with something unsent", () => {
  test("they're known, and change as drafts do", async () => {
    const { useUnsentDrafts } = await ui()
    const { browserDraft } = await store()
    const [conversation, already] = [somewhere(), somewhere()]
    await browserDraft(already).save({ text: "From before", images: [] })
    const { result, unmount } = await page.hook(() => useUnsentDrafts())
    expect([result.current.has(conversation), result.current.has(already)]).toEqual([false, true])
    await page.acting(() => browserDraft(conversation).save({ text: "Hello", images: [] }))
    expect(result.current.has(conversation)).toBe(true)
    await page.acting(() => browserDraft(conversation).save({ text: "", images: [] }))
    expect(result.current.has(conversation)).toBe(false)
    const before = result.current
    unmount()
    await page.acting(() => browserDraft(conversation).save({ text: "Again", images: [] }))
    expect(result.current).toBe(before)
  })
})

describe("moving a draft", () => {
  const kept = async (conversation: string) => (await store()).browserDraft(conversation).current

  test("it joins what's there already, and leaves nothing behind", async () => {
    const { moveDraft } = await ui()
    const { browserDraft } = await store()
    const [from, to] = [somewhere(), somewhere()]
    await browserDraft(from).save({ text: "Moved", images: [picture] })
    await browserDraft(to).save({ text: "There", images: [] })
    await moveDraft(from, to)
    expect(await kept(to)).toEqual({ text: "Moved\n\nThere", images: [picture] })
    expect(await kept(from)).toEqual({ text: "", images: [] })
  })

  test("files alone move too, and nothing at all changes nothing", async () => {
    const { moveDraft } = await ui()
    const { browserDraft } = await store()
    const [from, to, empty] = [somewhere(), somewhere(), somewhere()]
    await browserDraft(from).save({ text: "", images: [picture] })
    await moveDraft(from, to)
    expect((await kept(to))?.images).toEqual([picture])
    const saving = spyOn(browserDraft(to), "save")
    await moveDraft(empty, to)
    expect(saving).not.toHaveBeenCalled()
  })
})

describe("the message box", () => {
  const boxes = () => import("../../src/ui/data/message-box.ts")

  const open = async (conversation: string) => {
    const { useMessageBox } = await boxes()
    const box = { focus: mock(), write: mock(), toEnd: mock() }
    const ref = createRef<MessageBox>()
    ref.current = box
    const shown = await page.hook(() => useMessageBox(conversation, ref))
    return { box, ...shown }
  }

  test("there's nothing to write in until one is open", async () => {
    const { focusBox, quote, writeInBox } = await boxes()
    expect(() => {
      focusBox()
      writeInBox()
      quote("Hello")
    }).not.toThrow()
    expect(page.error()).toBe("")
  })

  test("the open one can be focused and written in", async () => {
    const { focusBox, writeInBox } = await boxes()
    const { box } = await open(somewhere())
    focusBox()
    expect([box.focus.mock.calls.length, box.write.mock.calls.length]).toEqual([1, 0])
    writeInBox()
    expect(box.write).toHaveBeenCalledTimes(1)
  })

  test("a quote goes under what's written, and the box is ready for more", async () => {
    const { quote } = await boxes()
    const { browserDraft } = await store()
    const conversation = somewhere()
    await browserDraft(conversation).save({ text: "About this:", images: [picture] })
    const { box } = await open(conversation)
    await page.acting(() => quote("The lamp\nis lit"))
    await page.acting(() => settled(20))
    expect(browserDraft(conversation).current).toEqual({
      text: "About this:\n\n> The lamp\n> is lit\n\n",
      images: [picture],
    })
    expect(box.toEnd).toHaveBeenCalledTimes(1)
  })

  test("a quote waits for a draft that isn't loaded yet", async () => {
    const { quote } = await boxes()
    const { browserDraft } = await store()
    const conversation = somewhere()
    await open(conversation)
    expect(browserDraft(conversation).current).toBeUndefined()
    await page.acting(() => quote("The lamp"))
    expect(browserDraft(conversation).current?.text).toBe("> The lamp\n\n")
  })

  test("selecting text is told when there's a box to quote into", async () => {
    const heard: string[] = []
    for (const event of ["shore:quote-ready", "shore:quote-unready"]) {
      addEventListener(event, () => heard.push(event))
    }
    const first = await open(somewhere())
    const second = await open(somewhere())
    expect(heard).toEqual(["shore:quote-ready", "shore:quote-ready"])
    first.unmount()
    expect(heard).toHaveLength(2)
    const { focusBox } = await boxes()
    focusBox()
    expect(second.box.focus).toHaveBeenCalledTimes(1)
    second.unmount()
    expect(heard.at(-1)).toBe("shore:quote-unready")
    focusBox()
    expect(second.box.focus).toHaveBeenCalledTimes(1)
  })
})

describe("a message whose fate isn't known", () => {
  test.each([
    [somewhere(), "Your last message to ada"],
    ["an old one", "Your last message"],
  ])("comes back on reconnecting if Shore never got it: %s", async (conversation, which) => {
    const { browserDraft, handOverSending } = await store()
    const draft = browserDraft(conversation)
    const rid = crypto.randomUUID()
    await draft.send(rid, { text: "Did you get this?", images: [] })
    handOverSending(rid)
    expect(draft.current?.text).toBe("")
    await page.lose()
    await page.comeBack()
    await settled()
    expect(draft.current?.text).toBe("Did you get this?")
    expect(page.error()).toBe(`${which} wasn't sent. It's back in the message box.`)
  })
})

describe("trouble Shore tells about", () => {
  const trouble = (rid: unknown) => page.receive({ type: "error", rid, code: "internal_error", message: "It broke." })

  test("it's shown, unless whoever asked is told anyway", async () => {
    const { requests, workspace } = page.shore
    await trouble("somebody-else")
    expect(page.error()).toBe("It broke.")
    workspace.dismissError()

    void requests.submit("regen", { stream: true })
    await trouble(page.sent("regen")[0]?.["rid"])
    expect(page.error()).toBe("")

    page.answer({ status: HOLD })
    const asking = refusal(workspace.actions.run("status", {}))
    const [{ rid } = {}] = page.sent("command").filter(({ name }) => name === "status")
    await trouble(rid)
    expect(page.error()).toBe("")
    page.socket.cancelUnfinished()
    await asking
  })
})
