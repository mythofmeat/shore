import { createBrowserHistory } from "@tanstack/react-router"
import { UI_PATH } from "../../web/pages.ts"

export const base = UI_PATH

export const history = createBrowserHistory()

const place = new RegExp(`^${base}/c/([^/]+)(?:/t/([^/]+))?`)

export function placeIn(path: string) {
  const [, character, thread] = place.exec(path) ?? []
  return {
    character: character === undefined ? null : decodeURIComponent(character),
    thread: thread === undefined ? null : decodeURIComponent(thread),
  }
}

export function threadAddress(character: string, thread: string) {
  return `${base}/c/${encodeURIComponent(character)}/t/${encodeURIComponent(thread)}`
}
