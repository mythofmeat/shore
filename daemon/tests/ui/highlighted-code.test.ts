import { describe, expect, test } from "bun:test"
import { createElement, Fragment, isValidElement, useLayoutEffect, useState, type ReactNode } from "react"
import { useShore } from "./shore.ts"

const page = useShore()

const markup = async (line: ReactNode) => {
  const { renderToStaticMarkup } = await import("react-dom/server")
  return renderToStaticMarkup(createElement(Fragment, null, line))
}

const colours = async (line: ReactNode) =>
  [...(await markup(line)).matchAll(/--shiki-light:(#\w+);--shiki-dark:(#\w+)/g)].map(([, light]) => light)

const words = async (line: ReactNode) => (await markup(line)).replace(/<[^>]+>/g, "")

const highlighter = async (language: string) => {
  const { loadHighlighter } = await import("../../src/ui/lib/highlighter.tsx")
  return loadHighlighter(language)
}

describe("code", () => {
  test("is coloured in the languages Shore knows, by name or nickname", async () => {
    const line = "const a = 1 // one"
    for (const language of ["typescript", "ts", "TS"]) {
      const { lines } = (await highlighter(language))?.highlight(line) ?? { lines: [] }
      expect(lines.length).toBe(1)
      expect(await words(lines[0])).toBe(line)
      expect(new Set(await colours(lines[0])).size).toBeGreaterThan(2)
    }
    expect(await highlighter("klingon")).toBeNull()
  })

  test("carries on where it left off", async () => {
    const code = await highlighter("css")
    const first = code?.highlight("/* one")
    const comment = await colours(first?.lines[0])
    expect(await colours(code?.highlight("two */", first?.state).lines[0])).toEqual(comment)
    expect(await colours(code?.highlight("two */").lines[0])).not.toEqual(comment)
  })

  test("from a terminal keeps its colours, line by line", async () => {
    const { lines } = (await highlighter("ansi"))?.highlight("\u001B[31mred\u001B[0m\nplain") ?? { lines: [] }
    expect(await Promise.all(lines.map(words))).toEqual(["red", "plain"])
    expect(await colours(lines[0])).not.toEqual(await colours(lines[1]))
  })
})

describe("code being written", () => {
  const shown = async (value: string, language: string) => {
    const { useHighlightedCode } = await import("../../src/ui/hooks/use-highlighted-code.ts")
    const { result, rerender } = await page.hook(
      ({ value: code, language: name }: { value: string; language: string }) => useHighlightedCode(code, name),
      { value, language },
    )
    return {
      lines: () => Promise.all(result.current.map(words)),
      coloured: () =>
        result.current.every((line) => Array.isArray(line) && line.every((token) => isValidElement(token))),
      write: (next: string, name = language) => page.acting(() => rerender({ value: next, language: name })),
      colours: (line: number) => colours(result.current[line]),
    }
  }

  test("is plain in other languages, without an empty line at the end", async () => {
    const code = await shown("one\ntwo\n", "klingon")
    expect([await code.lines(), code.coloured()]).toEqual([["one", "two"], false])
    await code.write("one\ntwo\n\n")
    expect(await code.lines()).toEqual(["one", "two", ""])
  })

  test("is coloured line by line as it comes", async () => {
    const code = await shown("/* one", "css")
    await page.acting(() => undefined)
    expect([await code.lines(), code.coloured()]).toEqual([["/* one"], true])
    const comment = await code.colours(0)
    await code.write("/* one\ntwo")
    expect(await code.lines()).toEqual(["/* one", "two"])
    await code.write("/* one\ntwo */\na { color: red }\nb")
    expect(await code.lines()).toEqual(["/* one", "two */", "a { color: red }", "b"])
    expect([await code.colours(1), (await code.colours(2)).length > 2]).toEqual([comment, true])
  })

  test("keeps the lines it has coloured already", async () => {
    const { useHighlightedCode } = await import("../../src/ui/hooks/use-highlighted-code.ts")
    const { result, rerender } = await page.hook((code: string) => useHighlightedCode(code, "css"), "/* one\ntwo")
    await page.acting(() => undefined)
    const [first] = result.current
    await page.acting(() => rerender("/* one\ntwo\nthree"))
    expect([result.current.length, result.current[0] === first]).toEqual([3, true])
  })

  test("keeps its colours when a language it was in before loads late", async () => {
    const { useHighlightedCode } = await import("../../src/ui/hooks/use-highlighted-code.ts")
    await highlighter("css")
    const { result } = await page.hook(() => {
      const [language, setLanguage] = useState("python")
      useLayoutEffect(() => setLanguage("css"), [])
      return useHighlightedCode("a { color: red }", language)
    })
    await page.acting(() => highlighter("python"))
    expect((await colours(result.current[0])).length).toBeGreaterThan(2)
  })

  test("starts over when it's other code, or in another language", async () => {
    const code = await shown("/* one\ntwo */\nthree", "css")
    await page.acting(() => undefined)
    await code.write("four\nfive")
    expect(await code.lines()).toEqual(["four", "five"])
    await code.write("const four = 4\nfive", "typescript")
    await page.acting(() => undefined)
    expect(await code.lines()).toEqual(["const four = 4", "five"])
    expect((await code.colours(0)).length).toBeGreaterThan(2)
    await code.write("const four = 4\nfive", "klingon")
    expect([await code.lines(), code.coloured()]).toEqual([["const four = 4", "five"], false])
  })
})
