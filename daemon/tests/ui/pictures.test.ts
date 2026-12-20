import { describe, expect, test } from "bun:test"
import type { ImageRef } from "../../src/ui/data/types.ts"
import { message, PNG, PNG_SHOWN } from "./made-up.ts"
import { partPage, useShore } from "./shore.ts"

const page = useShore()

const pictures = () => import("../../src/ui/data/pictures.ts")

const GIF = "R0lGODlh"

describe("pictures", () => {
  test("ones sent with a message are named by their caption, name or file", async () => {
    const { attachedFiles, attachedPictures, fileName } = await pictures()
    const images: ImageRef[] = [
      { path: "/tmp/1.png", data: PNG, caption: "A cat", name: "cat.png" },
      { path: "/tmp/2.png", data: PNG, name: "dog.png" },
      { path: "C:\\pictures/3.png", data: PNG },
      { path: "/tmp/4.png" },
      { path: "/tmp/5.png", data: PNG, embed: "![](5.png)" },
      { path: "/tmp/6.png", data: PNG, file: true, name: "notes.pdf" },
    ]
    const attached = attachedPictures(images)
    expect(attached).toEqual([
      { name: "A cat", video: false, source: PNG_SHOWN, full: PNG_SHOWN },
      { name: "dog.png", video: false, source: PNG_SHOWN, full: PNG_SHOWN },
      { name: "3.png", video: false, source: PNG_SHOWN, full: PNG_SHOWN },
    ])
    expect(attached.map(fileName)).toEqual(["A cat.png", "dog.png", "3.png"])
    expect(attachedFiles(images)).toEqual(["notes.pdf"])
  })

  test("ones from a tool are small while the reply is being written, and numbered when it has several", async () => {
    const { livePictures, toolPictures } = await pictures()
    expect(
      livePictures([
        { path: "/tmp/1.png", data: PNG, previewData: GIF },
        { path: "/tmp/2.png", data: PNG },
        { path: "/tmp/3.png" },
      ]).map(({ name, source }) => [name, source]),
    ).toEqual([
      ["1.png", `data:image/gif;base64,${GIF}`],
      ["2.png", PNG_SHOWN],
    ])
    expect(toolPictures([PNG_SHOWN, "blob:2"], "Paint")).toEqual([
      { name: "Paint, picture 1", video: false, source: PNG_SHOWN, full: PNG_SHOWN },
      { name: "Paint, picture 2", video: false, source: "blob:2", full: "blob:2" },
    ])
  })

  test("ones a reply names are put where it names them", async () => {
    const { placePictures, unplacedPictures } = await pictures()
    const images: ImageRef[] = [
      { path: "/pictures/1-cat.png", embed: "![a cat](cat.png)", data: PNG },
      { path: "/pictures/2-dog.mp4", embed: "![[dog.mp4]]" },
      { path: "/pictures/3-bird.png", embed: "![[bird.png]]" },
    ]
    const {
      text,
      pictures: placed,
      placed: names,
    } = placePictures("See ![a cat](cat.png), ![[dog.mp4]]!", images, false)
    expect(text).toBe("See ![](/picture/0), ![](/picture/1)!")
    expect(placed).toEqual([
      { name: "1-cat.png", video: false, source: PNG_SHOWN, full: "/api/pictures/1-cat.png" },
      {
        name: "2-dog.mp4",
        video: true,
        source: "/api/pictures/2-dog.mp4",
        full: "/api/pictures/2-dog.mp4",
      },
    ])
    expect(unplacedPictures(images, names)).toEqual([
      { name: "3-bird.png", video: false, source: "/api/pictures/3-bird.png", full: "/api/pictures/3-bird.png" },
    ])
  })

  test("ones that can't be shown say why", async () => {
    const { placePictures, unplacedPictures } = await pictures()
    const text = "![a cat](cat.png) ![[house/dog.png]]"
    const missing = (images: ImageRef[], live: boolean) => placePictures(text, images, live).pictures
    expect(missing([], true)).toEqual([
      { name: "a cat", missing: "Sending" },
      { name: "dog.png", missing: "Sending" },
    ])
    const refused: ImageRef[] = [
      { path: "/pictures/cat.png", embed: "![a cat](cat.png)", problem: "Too large" },
      { path: "", embed: "![[house/dog.png]]", data: PNG },
      { path: "/pictures/bird.png", data: PNG },
    ]
    expect(missing(refused, false)).toEqual([
      { name: "a cat", missing: "Too large" },
      { name: "dog.png", missing: "Not sent" },
    ])
    expect(unplacedPictures(refused, new Set())).toEqual([])
  })

  test("a thread's are those in its messages and in the reply being written", async () => {
    const { useThreadPictures } = await pictures()
    const { result } = await page.hook(useThreadPictures)
    const images: ImageRef[] = [
      { path: "/pictures/1.png", data: PNG, caption: "One" },
      { path: "/pictures/2.mp4", embed: "![[2.mp4]]", name: "Two" },
      { path: "/pictures/3.png", embed: "![[3.png]]", name: "Three", data: PNG },
      { path: "/pictures/4.png", embed: "![[4.png]]", name: "Four" },
    ]
    await page.open({ messages: [message("m", { role: "assistant", images })] })
    await page.receive({ type: "send_image", rid: null, path: "/pictures/5.png", caption: "Five", data: PNG })
    const sent = [
      { name: "One", video: false, source: PNG_SHOWN, full: PNG_SHOWN },
      { name: "Two", video: true, source: "/api/pictures/2.mp4", full: "/api/pictures/2.mp4" },
      { name: "Three", video: false, source: PNG_SHOWN, full: "/api/pictures/3.png" },
    ]
    expect(result.current).toEqual([...sent, { name: "Five", video: false, source: PNG_SHOWN, full: PNG_SHOWN }])

    page.answer({ history_page: partPage(1, { messages: [message("old", { images: images.slice(0, 1) })] }) })
    await page.acting(() => page.shore.workspace.openSegment(1))
    expect(result.current).toEqual(sent.slice(0, 1))
  })
})
