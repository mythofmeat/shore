import { useSyncExternalStore } from "react"
import { Notifier } from "../../browser/notifications.ts"
import { isDesktopApp } from "../../browser/platform.ts"
import { BrowserPush, browserPushPlatform } from "../../browser/web_push.ts"
import { useAction } from "./operations"
import { kept, usePreferences } from "./preferences"
import { connection, workspace } from "./shore"

export type Notified = "never" | "open" | "always"

type OpenThread = (character: string, thread: string) => void

let openThread: OpenThread = () => undefined

export function openNotifiedWith(open: OpenThread) {
  openThread = open
}

const push = new BrowserPush(browserPushPlatform(), connection)

const notifier = new Notifier({
  storage: kept,
  quiet: push.pushing,
  open: (character, thread) => openThread(character, thread),
})

connection.subscribe((update) => notifier.observe(update, workspace.getSnapshot()))
usePreferences.subscribe(() => notifier.reload())
addEventListener("focus", () => notifier.pageFocused())

async function notify(when: Notified) {
  if (when !== "always" && push.pushing()) await push.disable()
  if (when === "never") return notifier.disable()
  await notifier.enable()
  if (when === "always") await push.enable()
}

export function useNotifications() {
  const { enabled, permission } = useSyncExternalStore(notifier.subscribe, notifier.getSnapshot)
  const { status, busy } = useSyncExternalStore(push.subscribe, push.getSnapshot)
  const change = useAction(notify)
  const when: Notified = status === "on" ? "always" : enabled ? "open" : "never"
  return {
    when,
    change: change.mutate,
    disabled: permission === "unavailable" || busy || change.isPending,
    unanswered: when === "open" && permission === "default",
    blocked: permission === "denied",
    unavailable: permission === "unavailable",
    pushes: !isDesktopApp(),
    cannotPush: status === "unavailable",
  }
}
