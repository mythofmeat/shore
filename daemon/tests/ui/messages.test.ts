import { describe, expect, spyOn, test } from "bun:test"
import type { Message } from "../../src/ui/data/types.ts"
import { HOLD, part, partPage, refusal, useShore } from "./shore.ts"

const page = useShore()

const messages = () => import("../../src/ui/data/messages.ts")

const message = (msg_id: string, more: Partial<Message> = {}): Message => ({
  msg_id,
  role: "user",
  content: "Hello",
  images: [],
  content_blocks: [],
  timestamp: "2026-12-01T10:00:00Z",
  ...more,
})

const listing = { character: "ada", threads: [], current: "story" }
const rewind = { restored: ["notes.md"], skipped: [] }

const purged = (...threads: object[]) => ({
  threads,
  removed: {
    messages: 1,
    sessions: 0,
    transcript_entries: 0,
    claude_code_files: 0,
    captures: 0,
    pictures: 0,
    commits: 0,
  },
  pushed: [],
  moved: [],
  readers: [],
  handovers: [],
})

describe("messages", () => {
  test("each says who it's from", async () => {
    const { isOwn, speakerOf } = await messages()
    const who = (more: Partial<Message>) => speakerOf(message("m", more), "Ada")
    expect([
      who({}),
      who({ origin: "autonomous" }),
      who({ role: "assistant" }),
      who({ role: "assistant", origin: "autonomous" }),
      who({ role: "system" }),
    ]).toEqual(["You", "Reminder", "Ada", "Ada", "Note"])
    expect([
      isOwn(message("m")),
      isOwn(message("m", { role: "assistant" })),
      isOwn(message("m", { origin: "autonomous" })),
    ]).toEqual([true, false, false])
  })

  test("showing another answer tells what became of its files", async () => {
    const { showAnswer } = await messages()
    page.answer({
      alt: { ref: "m", alt_index: 1, position: 2, alt_count: 2, content: "Two", workspace: rewind },
    })
    expect(await showAnswer(message("m"), 2)).toEqual({ note: "Restored 1 workspace file" })
    expect(page.asked("alt")).toEqual([{ ref: "m", position: 2 }])
  })

  test("a message's whole text is fetched, or else what's shown is used", async () => {
    const { storedText } = await messages()
    page.answer({ get: message("m", { content: "All of it" }) })
    expect(await storedText(message("m", { content: "All of…" }))).toBe("All of it")
    page.answer({
      get: () => {
        throw new Error("It's gone.")
      },
    })
    expect(await storedText(message("m", { content: "All of…" }))).toBe("All of…")
    expect(page.error()).toBe("It's gone.")
  })

  test("editing, deleting and adding a note ask Shore to", async () => {
    const { addSystemMessage, changeText, deleteMessage } = await messages()
    page.answer({
      edit: { ref: "m", edited: true },
      delete: { deleted: ["m"], workspace: rewind },
      inject_system: { injected: true },
    })
    await changeText(message("m"), "Better")
    expect(page.asked("edit")).toEqual([{ ref: "m", content: "Better" }])
    expect(await deleteMessage(message("m"))).toEqual({ note: "Restored 1 workspace file" })
    expect(page.asked("delete")).toEqual([{ refs: "m" }])
    await addSystemMessage("It rains.")
    expect(page.asked("inject_system")).toEqual([{ text: "It rains." }])
  })

  test("purging tells what became of the files in every thread, and lists threads again", async () => {
    const { purge } = await messages()
    page.answer({ history_page: partPage(1) })
    await page.shore.workspace.openSegment(1)
    const result = purged(
      { thread: "story", deleted: ["m"], segment: null, workspace: rewind },
      { thread: "other", deleted: [], segment: null },
    )
    page.answer({ purge: result, list_threads: listing })
    const { purged: done, notes } = await purge({ refs: ["m"] })
    expect(done.removed.messages).toBe(1)
    expect(notes).toEqual(["Restored 1 workspace file"])
    expect(page.asked("purge")).toEqual([{ refs: ["m"] }])
    expect(page.asked("list_threads")).toHaveLength(1)
    expect(page.asked("switch_thread")).toEqual([])
    expect(page.shore.workspace.getSnapshot().segmentView).not.toBeNull()
    page.shore.workspace.closeSegment()
  })

  test("purging a whole part closes it and reads the thread again", async () => {
    const { purge } = await messages()
    page.answer({ history_page: partPage(1), purge: purged() })
    await page.shore.workspace.openSegment(1)
    expect(await purge({ segment: 1, thread: "story" })).toMatchObject({ notes: [] })
    expect(page.shore.workspace.getSnapshot().segmentView).toBeNull()
    expect(page.asked("switch_thread")).toEqual([{ name: "story", resync: true }])
    await purge({ since: "2026-12-01T10:00:00Z" })
    expect(page.asked("switch_thread")).toHaveLength(2)
  })

  test("several can be edited at once, and each is closed by itself", async () => {
    const { startEditing, stopEditing, useIsEditing } = await import("../../src/ui/data/editing.ts")
    const { result } = await page.hook(() => [useIsEditing("a"), useIsEditing("b")])
    expect(result.current).toEqual([false, false])
    await page.acting(() => startEditing("a"))
    await page.acting(() => startEditing("b"))
    await page.acting(() => startEditing("a"))
    expect(result.current).toEqual([true, true])
    await page.acting(() => stopEditing("a"))
    expect(result.current).toEqual([false, true])
    await page.acting(() => stopEditing("b"))
    expect(result.current).toEqual([false, false])
  })

  test("what a reply was written with has its figures once they're known", async () => {
    const { useWrittenWith } = await messages()
    const reply = message("m", { role: "assistant", model: "claude" })
    const { result } = await page.hook(() => useWrittenWith(reply))
    expect(result.current).toBe("claude")
    const metadata = {
      tokens: { input: 1200, output: 80, cache_read: 900, cache_write: 0 },
      timing: { total_ms: 2000, ttft_ms: 300 },
      model: "claude",
    }
    await page.receive({ type: "stream_start", rid: "r", regen: false })
    await page.receive({
      type: "stream_end",
      rid: "r",
      msg_id: "m",
      content: "Hi",
      content_blocks: [],
      is_final: true,
      metadata,
    })
    expect(result.current).toContain("claude · in: 1200 · out: 80")
  })
})

describe("summing up", () => {
  const context = () => import("../../src/ui/data/context.ts")
  const use = (thread: string, used: number, room = 1000) => ({
    thread,
    turns: 3,
    message_tokens: used,
    message_budget: room,
    room: "enough" as const,
  })

  test("how full a thread is, never more than all of it", async () => {
    const { percentFull } = await context()
    expect([use("a", 0), use("a", 999), use("a", 5000), use("a", 0, 0)].map(percentFull)).toEqual([0, 99, 100, 100])
  })

  test("it's asked for the open thread, and not while a reply is being written", async () => {
    const { useContextUse } = await context()
    page.answer({ context_use: use("story", 500) })
    const { result } = await page.hook(() => useContextUse())
    expect(result.current?.message_tokens).toBe(500)
    page.answer({ context_use: use("other", 700) })
    await page.acting(() => void page.shore.requests.submit("regen", { stream: true }))
    const asked = page.asked("context_use").length
    await page.open({ selected_thread: "third" })
    expect(page.asked("context_use").length).toBeGreaterThanOrEqual(asked)
    expect(result.current).toBeUndefined()
  })

  const compacted = (retained: number) => ({
    status: "rotated",
    character: "ada",
    compacted_turns: 12,
    retained_turns: retained,
    dry_run: false,
  })

  test("it says how much was summed up, and shows the thread afresh", async () => {
    const { sumUp } = await context()
    page.answer({ compact: compacted(2) })
    expect(await sumUp("the lamp", 2)).toBe("Summed up 12 turns and kept the last 2 as they were.")
    expect(page.asked("compact")).toEqual([{ keep_turns: 2, focus: "the lamp" }])
    expect(page.asked("list_threads")).toHaveLength(1)
    expect(page.asked("switch_thread")).toEqual([{ name: "story", resync: true }])
  })

  test("with nothing chosen nothing is asked for", async () => {
    const { sumUp } = await context()
    page.answer({ compact: compacted(0) })
    expect(await sumUp("", undefined)).toBe("Summed up 12 turns.")
    expect(page.asked("compact")).toEqual([{}])
    page.answer({ compact: compacted(1) })
    expect(await sumUp("", 1)).toBe("Summed up 12 turns and kept the last 1 as it was.")
  })

  test("a thread that isn't open any more is left alone", async () => {
    const { sumUp, useSummingUp } = await context()
    const { result } = await page.hook(() => useSummingUp())
    expect(result.current).toBe(false)
    page.answer({ compact: HOLD })
    let done: Promise<string> | undefined
    await page.acting(() => {
      done = sumUp("", undefined)
    })
    expect(result.current).toBe(true)
    const [{ rid } = {}] = page.sent("command").filter(({ name }) => name === "compact")
    await page.open({ selected_thread: "other" })
    expect(result.current).toBe(false)
    await page.receive({ type: "command_output", rid, name: "compact", data: compacted(0) })
    await page.receive({ type: "request_finished", rid, outcome: "completed" })
    expect(await done).toBe("Summed up 12 turns.")
    expect(page.asked("switch_thread")).toEqual([])
  })
})

describe("finding a message", () => {
  const find = () => import("../../src/ui/data/find.ts")

  const story = [
    message("asked", { timestamp: "2026-12-01T10:00:00Z" }),
    message("woken", {
      origin: "autonomous",
      timestamp: "2026-12-01T11:00:00Z",
      wake: { at: "2026-12-01T11:00:00Z", thread: "story" },
    }),
    message("answer", { role: "assistant", timestamp: "2026-12-01T11:01:00Z" }),
    message("later", { timestamp: "2026-12-01T12:00:00Z" }),
  ]

  test("by its id, the wake it came from, or when it was asked", async () => {
    const { messageAt } = await find()
    const at = (place: Parameters<typeof messageAt>[0]) => messageAt(place, story)?.msg_id
    expect(at({ message: "answer" })).toBe("answer")
    expect(at({ message: "gone" })).toBeUndefined()
    expect(at({ wake: "2026-12-01T11:00:00Z" })).toBe("woken")
    expect(at({ asked: "2026-12-01T10:00:00Z" })).toBe("asked")
    expect(at({ asked: "2026-12-01T11:30:00Z" })).toBe("asked")
    expect(at({ asked: "2026-12-01T12:30:00Z" })).toBe("later")
    expect(at({})).toBeUndefined()
  })

  const found = (...copies: object[]) => ({ character: "ada", found: [{ msg_id: "m", copies }] })
  const parts = (...segments: object[]) => ({
    character: "ada",
    thread: "story",
    segments,
    count: segments.length,
  })
  const shown = () => page.shore.workspace.getSnapshot().segmentView?.segment.index

  test("one in an earlier part opens that part", async () => {
    const { lookEarlier } = await find()
    page.answer({
      segments: found(
        { thread: "other", segment: 1, excluded: false },
        { thread: "story", segment: null, excluded: false },
        { thread: "story", segment: 4, excluded: false },
      ),
      history_page: ({ segment }: { segment: number }) => partPage(segment),
    })
    expect(await lookEarlier({ message: "m" })).toBe(true)
    expect(page.asked("segments")).toEqual([{ action: "find", msg_ids: ["m"] }])
    expect(shown()).toBe(4)
    page.shore.workspace.closeSegment()
  })

  test("one that's nowhere opens nothing", async () => {
    const { lookEarlier } = await find()
    page.answer({ segments: found({ thread: "story", segment: null, excluded: false }) })
    expect(await lookEarlier({ message: "m" })).toBe(false)
    page.answer({ segments: parts() })
    expect(await lookEarlier({ wake: "2026-12-01T10:00:00Z" })).toBe(false)
    expect(page.asked("history_page")).toEqual([])
    await page.open({ selected_thread: null })
    expect(await lookEarlier({ message: "m" })).toBe(false)
    expect(page.asked("segments")).toHaveLength(2)
  })

  test("a time opens the last part that had begun by then", async () => {
    const { lookEarlier } = await find()
    page.answer({
      segments: parts(
        part(0, { first_message_at: "2026-11-01T00:00:00Z" }),
        part(2, { first_message_at: "2026-12-01T10:00:00Z" }),
        part(1, { first_message_at: "2026-11-15T00:00:00Z" }),
        part(3, { first_message_at: "2026-12-02T00:00:00Z" }),
        part(4, { first_message_at: null }),
      ),
      history_page: ({ segment }: { segment: number }) => partPage(segment),
    })
    await lookEarlier({ asked: "2026-12-01T10:00:00Z" })
    expect(shown()).toBe(2)
    page.shore.workspace.closeSegment()
    await lookEarlier({ wake: "2026-11-20T10:00:00Z" })
    expect(shown()).toBe(1)
    expect(page.asked("segments")).toEqual([{ thread: "story" }, { thread: "story" }])
    page.shore.workspace.closeSegment()
  })

  test("a part that's open is left first, once for each thing that's looked for", async () => {
    const { beginNow } = await find()
    const [first, second] = [{ message: "m" }, { message: "m" }]
    expect(beginNow(first)).toBe(false)
    page.answer({ history_page: partPage(1) })
    await page.shore.workspace.openSegment(1)
    expect(beginNow(first)).toBe(false)
    expect(shown()).toBe(1)
    expect(beginNow(second)).toBe(true)
    expect(shown()).toBeUndefined()
    expect(beginNow(second)).toBe(false)
  })

  test("a thread opened meanwhile keeps its place", async () => {
    const { lookEarlier } = await find()
    page.answer({ segments: HOLD })
    const looking = lookEarlier({ message: "m" })
    await page.open({ selected_thread: "other" })
    const [{ rid } = {}] = page.sent("command").filter(({ name }) => name === "segments")
    const data = found({ thread: "story", segment: 4, excluded: false })
    await page.receive({ type: "command_output", rid, name: "segments", data })
    await page.receive({ type: "request_finished", rid, outcome: "completed" })
    expect(await looking).toBe(true)
    expect(page.asked("history_page")).toEqual([])
  })

  test("inside a part it reads further back while there's more", async () => {
    const { lookEarlier } = await find()
    const more = { has_more_before: true, next_before: 8 }
    page.answer({
      history_page: ({ before }: { before?: number }) =>
        partPage(1, before === undefined ? more : { messages: [message("old")] }),
    })
    await page.shore.workspace.openSegment(1)
    expect(await lookEarlier({ message: "m" })).toBe(true)
    expect(page.shore.workspace.getSnapshot().segmentView?.messages).toHaveLength(1)
    expect(await lookEarlier({ message: "m" })).toBe(false)
    expect(page.asked("history_page")).toHaveLength(2)
    expect(page.asked("segments")).toEqual([])
    page.shore.workspace.closeSegment()
  })
})

describe("earlier parts", () => {
  const earlier = () => import("../../src/ui/data/earlier.ts")

  test("what's around the open part, and what it carries on from", async () => {
    const { backToNow, loadEarlier, openPart, usePart } = await earlier()
    const { result } = await page.hook(() => usePart())
    expect(result.current).toEqual({
      part: undefined,
      before: null,
      after: undefined,
      more: false,
      opening: null,
      closing: null,
      news: false,
    })
    await page.open({ previous_segment: part(2), handover: "They met." })
    expect(result.current).toMatchObject({ before: { index: 2 }, opening: "They met." })

    const closing = part(2, { handover: "They parted." })
    page.answer({
      history_page: ({ before }: { before?: number }) =>
        partPage(2, {
          segment: closing,
          handover: "They began.",
          previous_segment: part(1),
          next_segment: part(3),
          has_more_before: before === undefined,
        }),
    })
    await page.acting(() => openPart(closing))
    expect(result.current).toMatchObject({
      part: { index: 2 },
      before: { index: 1 },
      after: { index: 3 },
      more: true,
      opening: "They began.",
      closing: "They parted.",
      news: false,
    })
    await page.acting(() => loadEarlier())
    expect(result.current.more).toBe(false)
    await page.acting(() => backToNow())
    expect(result.current).toMatchObject({ part: undefined, opening: "They met." })
  })

  test("parts a purge left empty are skipped", async () => {
    const { openPart, usePart } = await earlier()
    const emptied = (index: number) => part(index, { first_message_at: null })
    const { result } = await page.hook(() => usePart())
    await page.open({ previous_segment: part(5) })
    expect(page.asked("segments")).toEqual([])
    const segments = [part(0), emptied(1), part(2), emptied(3), part(4), emptied(5)]
    page.answer({
      segments: { character: "ada", thread: "story", segments, count: segments.length },
      history_page: partPage(2, { previous_segment: emptied(1), next_segment: part(4) }),
    })
    await page.open({ previous_segment: emptied(5) })
    expect(page.asked("segments")).toEqual([{}])
    expect(result.current.before?.index).toBe(4)
    await page.acting(() => openPart(part(2)))
    expect([result.current.before?.index, result.current.after?.index]).toEqual([0, 4])
    page.answer({ history_page: partPage(2, { previous_segment: part(0), next_segment: emptied(3) }) })
    await page.acting(() => openPart(part(2)))
    expect([result.current.before?.index, result.current.after?.index]).toEqual([0, 4])
    await page.acting(() => page.shore.workspace.closeSegment())
  })

  test("while reading one, it says when there's something new", async () => {
    const { usePart } = await earlier()
    page.answer({ history_page: partPage(0) })
    const { result } = await page.hook(() => usePart())
    await page.acting(() => page.shore.workspace.openSegment(0))
    expect(result.current.news).toBe(false)
    await page.receive({ type: "stream_start", rid: "r", regen: false })
    expect(result.current.news).toBe(true)
    await page.receive({ type: "request_finished", rid: "r", outcome: "cancelled" })
    expect(result.current.news).toBe(false)
    await page.receive({ type: "new_message", character: "ada", thread: "story", revision: 2, ...message("new") })
    expect(result.current.news).toBe(true)
    await page.acting(() => page.shore.workspace.closeSegment())
  })

  test("the summary it carries on from is saved, or taken away", async () => {
    const { saveHandover } = await earlier()
    page.answer({
      segments: ({ value }: { value: string | null }) => ({
        character: "ada",
        thread: "story",
        action: "handover",
        index: null,
        handover: value,
      }),
    })
    await saveHandover("They met.")
    await saveHandover("")
    expect(page.asked("segments")).toEqual([
      { action: "handover", value: "They met." },
      { action: "handover", value: null },
    ])
  })
})

describe("characters", () => {
  const characters = () => import("../../src/ui/data/characters.ts")
  const everyone = {
    list_characters: { characters: [{ name: "ada" }, { name: "bob" }, { name: "cyd" }] },
    all_threads: {
      characters: [
        { character: "bob", threads: [{ id: "b", created_at: "2026-11-01T00:00:00Z", current: true }] },
        {
          character: "cyd",
          threads: [
            { id: "c", created_at: "2026-11-01T00:00:00Z", last_active: "2026-11-20T00:00:00Z", current: true },
            { id: "d", created_at: "2026-11-02T00:00:00Z", current: false },
          ],
        },
      ],
    },
  }
  const switching = {
    switch_character: ({ name }: { name: string }) => {
      queueMicrotask(() => page.show({ selected_character: name, selected_thread: "main" }))
      return { character: name, changed: true }
    },
  }
  const open = () => page.shore.workspace.getSnapshot().character

  test("the open one isn't opened again, and one that won't open says so", async () => {
    const { openCharacter } = await characters()
    await openCharacter("ada")
    expect(page.asked("switch_character")).toEqual([])
    page.answer(switching)
    await openCharacter("bob")
    expect(page.asked("switch_character")).toMatchObject([{ name: "bob" }])
    expect(open()).toBe("bob")
    using _ = spyOn(page.shore.workspace, "openCharacter").mockImplementation(() => Promise.resolve())
    expect(await refusal(openCharacter("cyd"))).toBe("Couldn’t open cyd. Try again.")
  })

  test("a new one gets a prompt only if there is one", async () => {
    const { createCharacter } = await characters()
    page.answer({ create_character: { character: "dee", workspace_dir: "/w", config_dir: "/c" } })
    await createCharacter("dee", "")
    await createCharacter("eve", "Eve is tall.")
    expect(page.asked("create_character")).toEqual([{ name: "dee" }, { name: "eve", prompt: "Eve is tall." }])
    expect(page.asked("list_characters")).toHaveLength(2)
  })

  const deleted = { character: "ada", deleted: true, removed: [], archive: "/a.tar" }

  test("deleting the open one opens the one used last first", async () => {
    const { deleteCharacter } = await characters()
    page.answer({ ...everyone, ...switching, delete_character: deleted })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    expect(await deleteCharacter("ada", "/a.tar")).toBe("/a.tar")
    expect(page.asked("switch_character")).toMatchObject([{ name: "cyd" }])
    expect(page.asked("delete_character")).toEqual([{ character: "ada", confirm: "ada", archive: "/a.tar" }])
  })

  test("deleting another one leaves the open one open", async () => {
    const { deleteCharacter } = await characters()
    page.answer({ ...everyone, ...switching, delete_character: { ...deleted, character: "bob", archive: null } })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    expect(await deleteCharacter("bob", "")).toBeNull()
    expect(page.asked("list_characters"), "who is there is asked again").toHaveLength(2)
    expect(page.asked("delete_character")).toEqual([{ character: "bob", confirm: "bob" }])
    expect(page.asked("switch_character")).toEqual([])
  })

  test("with nobody left Shore is asked afresh who's there", async () => {
    const { deleteCharacter } = await characters()
    page.answer({ delete_character: deleted, list_characters: { characters: [{ name: "ada" }] } })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    const { generation } = page.shore.connection
    expect(await deleteCharacter("ada", "")).toBe("/a.tar")
    expect(page.asked("switch_character")).toEqual([])
    expect(page.shore.connection.generation).toBeGreaterThan(generation)
    await page.comeBack()
  })

  test("one that can't be deleted is opened again", async () => {
    const { deleteCharacter } = await characters()
    page.answer({
      ...everyone,
      ...switching,
      delete_character: () => {
        throw new Error("A reply is being written.")
      },
    })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    expect(await refusal(deleteCharacter("ada", ""))).toBe("A reply is being written.")
    expect(page.asked("switch_character")).toMatchObject([{ name: "cyd" }, { name: "ada" }])
    expect(open()).toBe("ada")
  })

  const prompt = (character: string, content: string) => ({ character, file: `${character}.md`, content, exists: true })

  test("an unsaved prompt is forgotten once it's saved", async () => {
    const { forgetPrompt, savePrompt, useUnsavedPrompts } = await characters()
    page.answer({ character_prompt: prompt("ada", "Ada is kind.") })
    useUnsavedPrompts.setState({ ada: "Ada is kind.", bob: "Bob", cyd: "Cyd" })
    await savePrompt("ada", "Ada is kind.")
    expect(page.asked("character_prompt")).toEqual([{ name: "ada", content: "Ada is kind." }])
    expect(useUnsavedPrompts.getState()).toEqual({ bob: "Bob", cyd: "Cyd" })
    useUnsavedPrompts.setState({ ada: "Ada is kinder." })
    await savePrompt("ada", "Ada is kind.")
    expect(useUnsavedPrompts.getState()["ada"], "what was typed meanwhile stays").toBe("Ada is kinder.")
    forgetPrompt("ada")
    forgetPrompt("bob")
    expect(useUnsavedPrompts.getState()).toEqual({ cyd: "Cyd" })
  })

  test("a saved prompt is shown at once, without being read again", async () => {
    const { savePrompt } = await characters()
    const { useOperation } = await import("../../src/ui/data/operations.ts")
    page.answer({ character_prompt: ({ name }: { name: string }) => prompt(name, "Before") })
    const { result } = await page.hook(() =>
      ["ada", "bob"].map((name) => useOperation("character_prompt", { name }).data?.content),
    )
    expect(result.current).toEqual(["Before", "Before"])
    page.answer({ character_prompt: prompt("ada", "After") })
    await page.acting(() => savePrompt("ada", "After"))
    expect(result.current).toEqual(["After", "Before"])
    expect(page.asked("character_prompt")).toHaveLength(3)
  })
})
