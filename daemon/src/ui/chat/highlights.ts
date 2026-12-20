import { useEffect, type RefObject } from "react"
import { plainOf } from "@/data/marks"
import type { AttemptMarks, MarkKind, MarkView } from "@/data/types"

const BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td,th,dt,dd"
const KINDS: MarkKind[] = ["like", "dislike"]

const painted = new Map<string, { kind: MarkKind; range: Range }[]>()

function paint() {
  if (!("highlights" in CSS)) return
  const all = [...painted.values()].flat()
  for (const each of KINDS) {
    const ranges = all.filter(({ kind }) => kind === each).map(({ range }) => range)
    CSS.highlights.set(`shore-${each}`, new Highlight(...ranges))
  }
}

function textIn(words: Element) {
  const nodes: { node: Text; start: number }[] = []
  let text = ""
  let block: Element | null = null
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const parent = node.parentElement
    if (!parent?.closest(".typeset")) continue
    const owner = parent.closest(BLOCKS)
    if (block !== null && owner !== block) text += "\n"
    block = owner
    nodes.push({ node, start: text.length })
    text += node.data
  }
  return { nodes, plain: plainOf(text) }
}

function rangeOf(phrase: string, { nodes, plain }: ReturnType<typeof textIn>) {
  const wanted = plainOf(phrase).text
  const first = plain.text.indexOf(wanted)
  const from = plain.at[first]
  const to = plain.at[first + wanted.length - 1]
  const holder = (at: number) => nodes.findLast(({ start }) => start <= at)
  if (wanted === "" || from === undefined || to === undefined) return undefined
  const [start, end] = [holder(from), holder(to)]
  if (start === undefined || end === undefined) return undefined
  const range = document.createRange()
  range.setStart(start.node, from - start.start)
  range.setEnd(end.node, to - end.start + 1)
  return range
}

function rangesOf(words: Element, marks: MarkView[]) {
  const phrases = marks.filter(({ phrase }) => phrase !== null)
  if (phrases.length === 0) return []
  const text = textIn(words)
  return phrases.flatMap(({ kind, phrase }) => {
    const range = rangeOf(phrase ?? "", text)
    return range === undefined ? [] : [{ kind, range }]
  })
}

export function usePhraseHighlights(
  id: string,
  words: RefObject<HTMLElement | null>,
  attempt: AttemptMarks | undefined,
) {
  useEffect(() => {
    const ranges = words.current === null || attempt === undefined ? [] : rangesOf(words.current, attempt.marks)
    if (ranges.length === 0) return
    painted.set(id, ranges)
    paint()
    return () => {
      painted.delete(id)
      paint()
    }
  })
}
