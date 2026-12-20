import type { FocusEvent, KeyboardEvent } from "react"

const MESSAGE = "[data-message]"
const ROW = `[data-row], ${MESSAGE}`
const ITEM = "[data-slot=row], [data-sidebar=menu-item]"
const HEADING = "[data-row][aria-expanded]"
const LIST = "[data-rows]"
const TYPED_INTO = "textarea, select, input:not([type=checkbox], [type=radio])"
const FILTER = "input[type=search]"

const rowsIn = (list: Element) => [...list.querySelectorAll<HTMLElement>(ROW)].filter((row) => row.checkVisibility())

const rowAround = (at: Element) =>
  at.closest<HTMLElement>(ROW) ?? at.closest(ITEM)?.querySelector<HTMLElement>(ROW) ?? undefined

const threadOf = (row: Element) => row.closest<HTMLElement>("[data-thread]")?.dataset["thread"]

let last: { row: HTMLElement; list: HTMLElement; thread: string | undefined; index: number } | undefined

function remember(row: HTMLElement) {
  const list = row.closest<HTMLElement>(LIST)
  if (list) last = { row, list, thread: threadOf(row), index: rowsIn(list).indexOf(row) }
}

export function rowInstead() {
  if (last === undefined || last.row.isConnected) return undefined
  const { list, thread, index } = last
  const rows = rowsIn(list)
  const moved = rows.find((row) => thread !== undefined && threadOf(row) === thread)
  return moved ?? rows[Math.min(index, rows.length - 1)] ?? list
}

export function keepRow(list: HTMLElement | null) {
  if (list === null) return
  const watcher = new MutationObserver(() => {
    if (document.activeElement === document.body && last?.list === list) rowInstead()?.focus()
  })
  watcher.observe(list, { childList: true, subtree: true })
  return () => watcher.disconnect()
}

function beside(rows: HTMLElement[], at: Element, key: string) {
  const lies = (row: HTMLElement, where: number) => (at.compareDocumentPosition(row) & where) !== 0
  if (key === "ArrowDown") return rows.find((row) => lies(row, Node.DOCUMENT_POSITION_FOLLOWING))
  if (key === "ArrowUp") return rows.findLast((row) => lies(row, Node.DOCUMENT_POSITION_PRECEDING))
  if (key === "Home") return rows[0]
  return key === "End" ? rows.at(-1) : undefined
}

function fold(at: Element, open: boolean) {
  const heading = at.closest<HTMLElement>(HEADING)
  if (heading) {
    if (heading.ariaExpanded === String(open)) return false
    heading.click()
    return true
  }
  const group = open ? null : at.closest("[data-sidebar=group]")?.querySelector<HTMLElement>(HEADING)
  group?.focus()
  return group !== null && group !== undefined
}

function moveByRow(event: KeyboardEvent<HTMLElement>) {
  const { target, currentTarget, key } = event
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return
  if (target.matches(TYPED_INTO) && !(key === "ArrowDown" && target.matches(FILTER))) return
  if ((key === "ArrowLeft" || key === "ArrowRight") && fold(target, key === "ArrowRight")) {
    event.preventDefault()
    return
  }
  const row = beside(rowsIn(currentTarget), target, key)
  if (row === undefined) return
  event.preventDefault()
  row.focus()
}

export const rowList = {
  "data-rows": true,
  ref: keepRow,
  onKeyDown: moveByRow,
  onFocus: ({ target }: FocusEvent<HTMLElement>) => {
    const row = rowAround(target)
    if (row) remember(row)
  },
}

export const messageList = {
  "data-rows": true,
  ref: keepRow,
  onFocus: ({ target }: FocusEvent<HTMLElement>) => {
    if (target instanceof HTMLElement && target.matches(`${MESSAGE}:focus-visible`)) remember(target)
    else last = undefined
  },
}
