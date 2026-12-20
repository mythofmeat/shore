import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { WebArchiveInfo } from "../../src/ui/data/types.ts"
import { refusal, useShore } from "./shore.ts"

const page = useShore()

const archives = () => import("../../src/ui/data/archives.ts")

const archive = (id: string, more: Partial<WebArchiveInfo> = {}): WebArchiveInfo => ({
  id,
  filename: `${id}.tar.gz`,
  bytes: 5,
  expires_at: 0,
  phase: "ready",
  downloadable: true,
  ...more,
})

const listing = (...listed: WebArchiveInfo[]) => ({ archives: listed, max_upload_bytes: 2048, max_expanded_bytes: 0 })

const exported = {
  character: "ada",
  archive: "/tmp/ada.tar.gz",
  bytes: 5,
  live: false,
  call_diagnostics: "",
  external_memory: "",
}

type Reply = Response | object

const asked: [string, RequestInit][] = []
const waits: (number | undefined)[] = []
const saved: string[] = []

const paths = () => asked.map(([path]) => path.replace("/api/archives", ""))

function server(replies: Record<string, Reply[]>) {
  const left = new Map(Object.entries(replies).map(([path, each]) => [`/api/archives${path}`, [...each]]))
  const answer = (path: string, init: RequestInit) => {
    asked.push([path, init])
    const queue = left.get(path) ?? []
    const reply = (queue.length > 1 ? queue.shift() : queue[0]) ?? {}
    return Promise.resolve(reply instanceof Response ? reply.clone() : Response.json(reply))
  }
  page.swap(globalThis, "fetch", answer)
}

const problem = (body: BodyInit) => new Response(body, { status: 400 })

beforeEach(() => {
  asked.length = 0
  waits.length = 0
  saved.length = 0
  const { setTimeout: later } = globalThis
  page.swap(globalThis, "setTimeout", (work: () => void, after?: number) => {
    waits.push(after)
    return later(work, after === 1000 ? 0 : after)
  })
  page.swap(URL, "createObjectURL", () => "blob:1")
  page.swap(URL, "revokeObjectURL", mock())
  page.swap(HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
    saved.push(this.download)
  })
})

describe("exporting a character", () => {
  test("waits for the file, saves it and tidies up", async () => {
    const { exportCharacter } = await archives()
    using timeout = spyOn(AbortSignal, "timeout")
    const busy = archive("x1", { phase: "exporting", downloadable: false })
    server({
      "/export": [busy],
      "/list": [listing(archive("other"), busy), listing(archive("x1"))],
      "/x1/download": [new Response("12345")],
    })
    await exportCharacter("ada")
    expect(paths()).toEqual(["/export", "/list", "/list", "/x1/download", "/x1/remove"])
    expect(asked.map(([, { method, credentials }]) => `${method} ${credentials}`)).toEqual(
      asked.map(() => "POST same-origin"),
    )
    const [, { body, headers }] = asked[0] ?? ["", {}]
    expect([body, headers]).toEqual(['{"character":"ada"}', { "content-type": "application/json" }])
    expect(saved).toEqual(["x1.tar.gz"])
    expect(waits.filter((after) => after === 1000)).toEqual([1000, 1000, 1000])
    expect(timeout.mock.calls).toEqual([[60_000], [60_000], [60_000], [60_000]])
    expect(asked.map(([, { signal }]) => signal === undefined)).toEqual([false, false, false, true, false])
  })

  test("isn't shown as left behind when this page took care of it", async () => {
    const { exportCharacter, useLeftArchives } = await archives()
    const done = archive("x2")
    server({ "/export": [done], "/x2/download": [new Response("12345")], "/list": [listing(done, archive("left"))] })
    await exportCharacter("ada")
    const { result } = await page.hook(useLeftArchives)
    expect(result.current.archives.map(({ id }) => id)).toEqual(["left"])
  })

  test("says why it failed, and shows what's left of it", async () => {
    const { exportCharacter, useLeftArchives } = await archives()
    const failure = async (id: string, ended: WebArchiveInfo[], download?: Reply) => {
      const started = archive(id, { phase: "exporting" })
      server({
        "/export": [started],
        "/list": [listing(...ended)],
        ...(download === undefined ? {} : { [`/${id}/download`]: [download] }),
      })
      return refusal(exportCharacter("ada"))
    }
    expect([
      await failure("f1", [archive("f1", { phase: "failed", error: "The disk is full." })]),
      await failure("f2", [archive("f2", { phase: "failed" })]),
      await failure("f3", []),
      await failure("f4", [archive("f4")], new Response("123")),
      await failure("f5", [archive("f5")], problem('{"message":"Gone."}')),
      await failure("f6", [archive("f6")], problem('{"message":5}')),
      await failure("f7", [archive("f7")], problem("null")),
      await failure("f8", [archive("f8")], problem("<html>")),
      await failure("f9", [archive("f9")], problem('"words"')),
    ]).toEqual([
      "The disk is full.",
      "That didn’t work. Try again.",
      "It took too long, and was given up.",
      "Only part of the file arrived. Try again.",
      "Gone.",
      "That didn’t work. Try again.",
      "That didn’t work. Try again.",
      "That didn’t work. Try again.",
      "That didn’t work. Try again.",
    ])
    expect(paths().filter((path) => path.endsWith("/remove"))).toEqual(["/f1/remove", "/f2/remove"])
    server({ "/list": [listing(archive("f1"), archive("f4"))] })
    const { result } = await page.hook(useLeftArchives)
    expect(result.current.archives.map(({ id }) => id)).toEqual(["f1", "f4"])
  })

  test("doesn't trust an answer it doesn't understand", async () => {
    const { exportCharacter } = await archives()
    const puzzled = "Shore sent something this page doesn’t understand. Reload the page."
    server({ "/export": [{ id: 5 }] })
    expect(await refusal(exportCharacter("ada"))).toBe(puzzled)
    server({ "/export": [archive("u1", { phase: "exporting" })], "/list": [{}] })
    expect(await refusal(exportCharacter("ada"))).toBe(puzzled)
  })

  test("can go to a folder on Shore's machine", async () => {
    const { exportToPath } = await archives()
    page.answer({ export_character: exported })
    expect(await exportToPath("ada", "/tmp")).toBe("/tmp/ada.tar.gz")
    expect(page.asked("export_character")).toEqual([{ character: "ada", output: "/tmp" }])
  })
})

describe("importing a character", () => {
  const imported = { character: "bo", archive: "", imported: true, external_memory: "" }

  test("waits until it's done, and then finds the new character", async () => {
    const { importArchive } = await archives()
    using refresh = spyOn(page.shore.workspace, "refreshNavigation").mockResolvedValue()
    const came = async (id: string, more: Partial<WebArchiveInfo> = {}) => {
      const ended = archive(id, { phase: "imported", ...more })
      server({ [`/${id}/import`]: [archive(id, { phase: "importing" })], "/list": [listing(ended)] })
      return importArchive({ id })
    }
    expect(await came("i1", { result: { name: "import_character", data: imported } })).toBe("bo")
    expect(paths()).toEqual(["/i1/import", "/list", "/i1/remove"])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(await came("i3")).toBe("i3.tar.gz")
    expect(await came("i4", { result: { name: "export_character", data: exported } })).toBe("i4.tar.gz")
  })

  test("can come from a folder on Shore's machine", async () => {
    const { importFromPath } = await archives()
    using refresh = spyOn(page.shore.workspace, "refreshNavigation").mockResolvedValue()
    page.answer({ import_character: imported })
    expect(await importFromPath("/tmp/bo.tar.gz")).toBe("bo")
    expect(page.asked("import_character")).toEqual([{ archive: "/tmp/bo.tar.gz" }])
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test("is kept when nobody knows whether it worked", async () => {
    const { importArchive, useLeftArchives } = await archives()
    server({
      "/i2/import": [archive("i2", { phase: "importing" })],
      "/list": [listing(archive("i2", { phase: "uncertain" }))],
    })
    expect(await refusal(importArchive({ id: "i2" }))).toBe(
      "It isn’t known whether that worked. Look for the character before you try again.",
    )
    expect(paths()).toEqual(["/i2/import", "/list"])
    const { result } = await page.hook(useLeftArchives)
    expect(result.current.archives.map(({ id }) => id)).toEqual(["i2"])
  })
})

describe("sending an archive", () => {
  const file = (bytes: number) => new File([new Uint8Array(bytes)], "my ada.tar.gz")

  test("passes on its name and can be stopped", async () => {
    const { uploadArchive } = await archives()
    const { signal } = new AbortController()
    server({ "/list": [listing()], "": [archive("s1")] })
    const sent = file(2048)
    expect((await uploadArchive(sent, signal)).id).toBe("s1")
    const [, { body, headers, signal: given }] = asked[1] ?? ["", {}]
    expect([body === sent, headers, given === signal]).toEqual([
      true,
      { "content-type": "application/octet-stream", "x-shore-filename": "my%20ada.tar.gz" },
      true,
    ])
  })

  test("isn't tried when it's too large", async () => {
    const { uploadArchive } = await archives()
    server({ "/list": [listing()] })
    expect(await refusal(uploadArchive(file(2049), new AbortController().signal))).toBe(
      "my ada.tar.gz is 2 KB, and a browser can send up to 2 KB. Put it on the machine Shore runs on and import it from there.",
    )
    expect(paths()).toEqual(["/list"])
  })
})

describe("archives left on Shore's machine", () => {
  test("are looked at every second while something happens to them", async () => {
    const { useLeftArchives } = await archives()
    const busy = (phase: WebArchiveInfo["phase"]) => {
      page.client.clear()
      server({ "/list": [listing(archive("l1", { phase }))] })
      return page.hook(useLeftArchives).then(() => {
        const query = page.client.getQueryCache().find({ queryKey: ["archives"] })
        const every = page.asking(["archives"])?.refetchInterval
        return typeof every === "function" && query !== undefined ? every(query as never) : every
      })
    }
    expect([
      await busy("ready"),
      await busy("uploading"),
      await busy("exporting"),
      await busy("importing"),
      await busy("failed"),
    ]).toEqual([false, 1000, 1000, 1000, false])
  })

  test("can be removed, and their page says what goes wrong", async () => {
    const { removeArchive, useLeftArchives } = await archives()
    server({ "/l2/remove": [{}], "/list": [problem('{"message":"Not now."}')] })
    await removeArchive(archive("l2"))
    expect(paths()).toEqual(["/l2/remove"])
    const { result } = await page.hook(useLeftArchives)
    expect([result.current.archives, result.current.error?.message, page.error()]).toEqual([[], "Not now.", ""])
    server({ "/l2/remove": [problem('{"message":"Not now."}')] })
    expect(await refusal(removeArchive(archive("l2")))).toBe("Not now.")
  })
})
