import { describe, expect, mock, spyOn, test } from "bun:test"
import { download, downloadFile } from "../../src/ui/data/download.ts"
import { browserStorage } from "../../src/ui/data/storage.ts"
import { useShore } from "./shore.ts"

const page = useShore()

describe("downloads", () => {
  test("are saved under their name, and let go of a second later", () => {
    const saved: string[] = []
    const later = mock((work: () => void, _after: number) => work())
    page.swap(globalThis, "setTimeout", later)
    using made = spyOn(URL, "createObjectURL").mockReturnValue("blob:1")
    using gone = spyOn(URL, "revokeObjectURL").mockReturnValue()
    using _ = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.href, this.download)
    })
    const file = new Blob(["Hello"])
    downloadFile("hello.txt", file)
    expect(saved).toEqual(["blob:1", "hello.txt"])
    expect(made).toHaveBeenCalledWith(file)
    expect(later.mock.calls[0]?.[1]).toBe(1000)
    expect(gone).toHaveBeenCalledWith("blob:1")
  })

  test("of text are plain text unless they say otherwise", async () => {
    using made = spyOn(URL, "createObjectURL").mockReturnValue("blob:1")
    download("a.txt", "Hello")
    download("a.csv", "a,b", "text/csv")
    const files = made.mock.calls.map(([file]) => file as Blob)
    expect(files.map(({ type }) => type.split(";")[0])).toEqual(["text/plain", "text/csv"])
    expect(await files[0]?.text()).toBe("Hello")
  })
})

describe("storage", () => {
  test("is the browser's own", () => {
    expect(browserStorage()).toBe(localStorage)
  })

  test("is only kept until the page closes if the browser refuses", () => {
    page.swap(globalThis, "localStorage", {
      getItem: () => {
        throw new Error("Not allowed")
      },
    })
    const storage = browserStorage()
    expect(storage.getItem("theme")).toBeNull()
    storage.setItem("theme", "fog")
    expect(storage.getItem("theme")).toBe("fog")
  })
})
