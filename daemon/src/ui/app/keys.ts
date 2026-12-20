import { useEffect, useEffectEvent } from "react"
import { useLocation, useMatchRoute, useNavigate, useParams } from "@tanstack/react-router"
import { asks as chatAsks } from "@/chat/asks"
import { selectedMessage, stepMessage } from "@/chat/selection"
import { useSidebar } from "@/components/ui/sidebar"
import { toast } from "@/components/ui/toast"
import { useDoing, useLive } from "@/data/live"
import { focusBox, writeInBox } from "@/data/message-box"
import { openMenu, toggleMenu } from "@/data/open"
import { usePreferences } from "@/data/preferences"
import { answerAgain } from "@/data/sending"
import { adjacent, nextUnread, pressedAnywhere, steppedMessage, writesText, type GlobalAction } from "@/data/shortcuts"
import { everyThread, readOnlyThread, threadsOnScreen, waitingOf } from "@/data/threads"
import { selectedIn, stopSelecting } from "@/projects/selection"
import { markDone, markWaiting, pinThread, unarchiveThread } from "@/threads/actions"
import { asks } from "@/threads/asks"

const TYPED_INTO = "input, textarea, select, [contenteditable=true]"
const OVERLAY = "[role=dialog]:not([data-slot=toast]), [role=alertdialog], [role=menu], [role=listbox]"
const SIDEBAR = "[data-slot=sidebar]"
const ROWS = "[data-sidebar=menu-button]"
const SCROLLER = "[data-slot=message-scroller-viewport], [data-page]"
const SCROLLS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "])

function focusOn(...selectors: string[]) {
  const found = selectors.map((selector) => document.querySelector<HTMLElement>(selector)).find(Boolean)
  found?.focus()
}

const covered = () => [...document.querySelectorAll(OVERLAY)].some((overlay) => !overlay.closest("[data-closed]"))

const inSidebar = () => Boolean(document.activeElement?.closest(SIDEBAR))

const focusedRow = () => document.activeElement?.closest<HTMLElement>("[data-thread]")?.dataset["thread"]

export function useShortcuts() {
  const navigate = useNavigate()
  const matches = useMatchRoute()
  const { pathname } = useLocation()
  const { thread: addressed, project } = useParams({ strict: false })
  const { toggleSidebar, isMobile, setOpen, setOpenMobile } = useSidebar()
  const doing = useDoing()
  const live = useLive(({ character, thread, threads, projects, status, opening }) => ({
    character: character ?? "",
    thread,
    threads,
    projects,
    ready: status === "ready",
    shown: opening?.thread ?? thread,
  }))
  const inChat = addressed !== undefined || matches({ to: "/c/$character/new" }) !== false
  const inSettings = matches({ to: "/settings", fuzzy: true }) !== false
  const params = { character: live.character }

  const goTo = (thread: string | undefined) => {
    if (thread !== undefined) void navigate({ to: "/c/$character/t/$thread", params: { ...params, thread } })
  }

  const onScreen = () => {
    const { pinnedProjects, byProject } = usePreferences.getState()
    const looking = { open: live.thread, shown: live.shown, focused: document.hasFocus() }
    return threadsOnScreen(live.threads, live.projects, pinnedProjects[live.character] ?? [], looking, byProject)
  }

  const backToThread = () => (inChat ? focusBox() : goTo(live.shown ?? undefined))

  const showSidebar = () => (isMobile ? setOpenMobile(true) : setOpen(true))

  function choose(menu: "model" | "effort") {
    if (!inChat) return toast.add({ title: "Open a thread first." })
    const thread = live.threads.find(({ id }) => id === addressed)
    return readOnlyThread(thread) ? toast.add({ title: "This thread is archived." }) : openMenu(menu)
  }

  function actOnThread(action: GlobalAction) {
    const selected = inSidebar() ? [] : (selectedIn(project, live.threads) ?? [])
    if (action === "archive" && selected.length > 0) return asks.archive.openWithPayload(selected)
    const asking = action === "regenerate" || action === "take"
    const id = (asking ? undefined : focusedRow()) ?? addressed
    const thread = live.threads.find((each) => each.id === id)
    if (thread === undefined) return toast.add({ title: "Open a thread first." })
    if (action === "edit-thread") return asks.rename.openWithPayload(thread)
    if (action === "archive")
      return readOnlyThread(thread) ? unarchiveThread(thread) : asks.archive.openWithPayload([thread])
    if (readOnlyThread(thread)) return toast.add({ title: "This thread is archived." })
    if (action === "pin") return pinThread(thread, thread.pinned === undefined)
    if (action === "waiting") {
      return waitingOf([thread], live.thread, document.hasFocus()).length > 0 ? markDone(thread) : markWaiting(thread)
    }
    if (doing(thread)) return toast.add({ title: "Wait for the reply to finish." })
    return action === "take" ? chatAsks.take.openWithPayload({}) : answerAgain()
  }

  function act(action: GlobalAction) {
    switch (action) {
      case "palette":
        return toggleMenu("search")
      case "characters":
        if (inSettings) return toast.add({ title: "Leave settings to switch character." })
        showSidebar()
        return openMenu("characters")
      case "model":
      case "effort":
        return choose(action)
      case "focus":
        return backToThread()
      case "threads":
        if (inSidebar()) return backToThread()
        showSidebar()
        return requestAnimationFrame(() => focusOn(`${SIDEBAR} ${ROWS}[aria-current]`, `${SIDEBAR} ${ROWS}`))
      case "new-thread":
        return live.character !== "" && void navigate({ to: "/c/$character/new", params })
      case "sidebar":
        return toggleSidebar()
      case "settings":
        return void navigate({ to: "/settings/$page", params: { page: "characters" } })
      case "help":
        return void navigate({ to: "/settings/$page", params: { page: "keyboard" } })
      case "previous-thread":
      case "next-thread":
        return goTo(
          adjacent(
            onScreen().map(({ id }) => id),
            live.shown ?? undefined,
            action === "next-thread" ? 1 : -1,
          ),
        )
      case "next-unread-thread": {
        const next = nextUnread(everyThread(live.threads, onScreen()), live.shown)
        return next === undefined ? toast.add({ title: "Nothing new in other threads." }) : goTo(next)
      }
      default:
        return live.ready && actOnThread(action)
    }
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    const [target] = event.composedPath()
    const at = target instanceof HTMLElement ? target : document.body
    const typing = at.closest(TYPED_INTO) !== null
    const action = pressedAnywhere(event, typing)
    if (covered() && action !== "palette") return
    const step = inChat ? steppedMessage(event, selectedMessage() !== undefined) : undefined
    const adrift = at === document.body || at.closest("[data-closed]") !== null
    if (adrift && inChat && action !== undefined) focusBox()
    if (action !== undefined) act(action)
    else if (step !== undefined) stepMessage(step)
    else if (event.key === "Escape" && selectedIn(project, live.threads) !== undefined) stopSelecting()
    else if (event.key === "Escape" && !typing) backToThread()
    else if (!typing && inChat && writesText(event) && event.key !== " " && selectedMessage() === undefined) {
      writeInBox()
      return
    } else {
      if (at === document.body && SCROLLS.has(event.key)) focusOn(SCROLLER)
      return
    }
    event.preventDefault()
  })

  useEffect(() => {
    addEventListener("keydown", onKeyDown)
    return () => removeEventListener("keydown", onKeyDown)
  }, [])

  useEffect(() => openMenu(undefined), [pathname])

  useEffect(() => {
    if (!inChat && !isMobile) focusOn("[data-page]")
  }, [inChat, isMobile, pathname])

  return act
}
