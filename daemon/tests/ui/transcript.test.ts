import { describe, expect, test } from "bun:test"
import { message, metadata, PNG } from "./made-up.ts"
import { HOLD, partPage, useShore } from "./shore.ts"

const page = useShore()

const shown = async () => {
  const { useReplying, useTranscript } = await import("../../src/ui/data/transcript.ts")
  const transcript = await page.hook(useTranscript)
  const replying = await page.hook(useReplying)
  return () => ({
    messages: transcript.result.current.messages.map(({ msg_id }) => msg_id),
    replies: transcript.result.current.replies,
    replying: replying.result.current,
  })
}

const ask = async (name: "message" | "regen", values: Record<string, unknown>) => {
  page.answer(() => HOLD)
  const rid = "r1"
  await page.acting(() => {
    void page.shore.requests.submit(name, values, { rid })
  })
  return rid
}

const finish = (rid: string) => page.receive({ type: "request_finished", rid, outcome: "completed" })

const asked = message("asked")
const answered = message("answered", { role: "assistant", content: "Hi" })
const ending = { type: "stream_end", content: "Hi", metadata, is_final: true }

describe("what a thread shows", () => {
  test("a reply waits empty until its first words, and is in progress until it ends", async () => {
    const now = await shown()
    await page.open({ messages: [asked] })
    expect(now()).toEqual({ messages: ["asked"], replies: [], replying: false })

    const rid = await ask("message", { text: "Hello" })
    const waiting = { blocks: [], images: [], done: false, cut: false }
    expect(now()).toEqual({ messages: ["asked"], replies: [{ id: rid, ...waiting }], replying: true })

    await page.receive({ type: "stream_start", rid, regen: false })
    await page.receive({ type: "stream_chunk", rid, text: "H", content_type: "text" })
    await page.receive({ type: "send_image", rid, path: "/tmp/1.png", data: PNG })
    await page.receive({ type: "send_image", rid: "other", path: "/tmp/2.png", data: PNG })
    const [reply, ...others] = now().replies
    expect(others).toEqual([])
    expect(reply).toMatchObject({ blocks: [{ type: "text", text: "H" }], done: false, cut: false })
    expect(reply?.images.map(({ path }) => path)).toEqual(["/tmp/1.png"])

    await page.receive({ ...ending, rid, msg_id: "answered" })
    expect(now().replies.map(({ done }) => done)).toEqual([true])
    expect(now().replying).toBe(true)
    await finish(rid)
    expect(now()).toMatchObject({ replies: [], replying: false })
  })

  test("a reply nobody here asked for counts too, until it ends", async () => {
    const now = await shown()
    await page.open({ messages: [asked] })
    await page.receive({ type: "stream_start", rid: "elsewhere", regen: false })
    expect(now()).toMatchObject({ messages: ["asked"], replying: true, replies: [{ done: false }] })
    await page.receive({ ...ending, rid: "elsewhere" })
    expect(now()).toMatchObject({ replying: false, replies: [] })
  })

  test("only the end of a very long reply is kept while it's being written", async () => {
    const now = await shown()
    await page.receive({ type: "stream_start", rid: "long", regen: false })
    await page.receive({ type: "stream_chunk", rid: "long", text: "a".repeat(512 * 1024 + 1), content_type: "text" })
    expect(now().replies.map(({ cut }) => cut)).toEqual([true])
  })

  test("answering again hides the answer at once, and the one Shore replaces while the new one is written", async () => {
    const now = await shown()
    await page.open({ messages: [asked, answered] })
    const rid = await ask("regen", {})
    expect(now()).toMatchObject({ messages: ["asked"], replies: [{ id: rid }] })
    await page.receive({ type: "stream_start", rid, regen: true, replaces: [] })
    expect(now().messages).toEqual(["asked", "answered"])
    await page.receive({ type: "stream_start", rid, regen: true, replaces: ["answered"] })
    expect(now().messages).toEqual(["asked"])
  })

  test("the part of a reply that's already saved is shown once", async () => {
    const now = await shown()
    const step = { type: "tool_use", id: "t1", name: "read", input: {} } as const
    await page.open({ messages: [asked, message("steps", { role: "assistant", content_blocks: [step] })] })
    await page.receive({ type: "stream_start", rid: "elsewhere", regen: false })
    await page.receive({ type: "tool_call", rid: "elsewhere", tool_id: "t1", tool_name: "read", input: {} })
    expect(now()).toMatchObject({ messages: ["asked"], replies: [{ blocks: [step] }] })
  })

  test("an earlier part shows its own messages, without the reply being written", async () => {
    const now = await shown()
    await page.receive({ type: "stream_start", rid: "elsewhere", regen: false })
    page.answer({ history_page: partPage(1, { messages: [message("old")] }) })
    await page.acting(() => page.shore.workspace.openSegment(1))
    expect(now()).toMatchObject({ messages: ["old"], replies: [] })
  })
})
