import {
  ACTIONS,
  assign,
  bindingsFrom,
  boxAction,
  chordParts,
  DEFAULT_BINDINGS,
  globalAction,
  messageKey,
  messageStep,
  refusal,
  storedBindings,
  type Bindings,
  type KeyInput,
  type ShortcutId,
} from "../../browser/app/shortcuts.ts"
import { setPreference, usePreferences } from "./preferences"

export { adjacent, chordOf, nextUnread, writesText } from "../../browser/app/shortcuts.ts"
export type { BoxAction, GlobalAction, KeyInput, MessageAction, ShortcutId } from "../../browser/app/shortcuts.ts"

export interface Shortcut {
  id?: ShortcutId
  name: string
  keys: readonly string[]
}

interface Place {
  place: string
  note?: string
  shortcuts: Shortcut[]
}

const names: Record<ShortcutId, string> = {
  palette: "Search",
  characters: "Switch character",
  focus: "Go to the message box",
  threads: "Go to the sidebar, or back",
  "new-thread": "New thread",
  "previous-thread": "Previous thread",
  "next-thread": "Next thread",
  "next-unread-thread": "Next thread with something new",
  "edit-thread": "Rename the thread",
  waiting: "Mark the thread as waiting, or as done",
  pin: "Pin or unpin the thread",
  archive: "Archive the thread, or bring it back",
  model: "Choose the model",
  effort: "Choose the effort",
  regenerate: "Answer again",
  take: "Another take",
  sidebar: "Show or hide the sidebar",
  settings: "Settings",
  help: "This list",
  "edit-last": "Edit your last message",
  "previous-response": "Show the answer before this one",
  "next-response": "Show the answer after this one",
  stop: "Stop the reply, or select a message",
  "previous-message": "Select the message above",
  "next-message": "Select the message below",
  "copy-message": "Copy it",
  "quote-message": "Quote it",
  "edit-message": "Edit it",
  "delete-message": "Delete it",
  "like-message": "Like it",
  "dislike-message": "Dislike it",
  "message-previous-response": "Show its earlier answer",
  "message-next-response": "Show its later answer",
  "message-steps": "Open or close its steps",
}

export const chordWords = (chord: string) => chordParts(chord).join(" ")

const ENTER = "Enter"
const MOD_ENTER = "Mod+Enter"

export const SEND_WITHOUT_ENTER = chordWords(MOD_ENTER)

export const shortcutName = (id: ShortcutId) => names[id]

const bindings = () => bindingsFrom(usePreferences.getState().shortcuts)

export const useBindings = () => bindingsFrom(usePreferences((preferences) => preferences.shortcuts))

export function shortcutPlaces(bound: Bindings, enterSends: boolean, vim: boolean): Place[] {
  const changeable = (where: (typeof ACTIONS)[number]["where"]) =>
    ACTIONS.filter((action) => action.where === where).map(({ id }) => ({ id, name: names[id], keys: bound[id] }))
  return [
    { place: "Anywhere", shortcuts: changeable("Anywhere") },
    {
      place: "Message box",
      note: `The three about messages and answers work while the box is empty${vim ? ", in insert mode" : ""}.`,
      shortcuts: [
        { name: "Send", keys: [enterSends ? ENTER : MOD_ENTER] },
        { name: "Start a new line", keys: [enterSends ? "Shift+Enter" : ENTER] },
        ...changeable("Message box"),
      ],
    },
    {
      place: "A selected message",
      note: "Press Esc in the message box to select one. The two that select also work while you type, with Alt.",
      shortcuts: [...changeable("Thread"), { name: "Back to the message box", keys: ["Escape"] }],
    },
    {
      place: "Sidebar, lists and menus",
      note: "On a thread’s row, the keys for renaming, pinning, marking and archiving are about that thread.",
      shortcuts: [
        { name: "Move between rows", keys: ["ArrowUp", "ArrowDown", "Home", "End"] },
        { name: "Fold or unfold a group", keys: ["ArrowLeft", "ArrowRight"] },
        { name: "Open a row’s menu", keys: ["Shift+F10"] },
        { name: "Back to the thread", keys: ["Escape"] },
      ],
    },
  ]
}

const usual = (id: ShortcutId) => DEFAULT_BINDINGS[id]

export const isChanged = (id: ShortcutId, keys: readonly string[]) => keys.join("\n") !== usual(id).join("\n")

export function refusalOf(id: ShortcutId, chord: string) {
  const action = ACTIONS.find((each) => each.id === id)
  if (action === undefined || refusal(action.where, chord) === undefined) return undefined
  if (chord.endsWith(ENTER)) return "Enter is for sending and for pressing buttons."
  return action.where === "Message box"
    ? `${chordWords(chord)} is for writing in the box.`
    : `${chordWords(chord)} already goes back to the message box.`
}

export function bindKeys(id: ShortcutId, keys: readonly string[]) {
  const { bindings: changed, from } = assign(bindings(), id, keys)
  setPreference("shortcuts", storedBindings(changed))
  return from
}

export const resetKeys = (id: ShortcutId) => ({ keys: usual(id), from: bindKeys(id, usual(id)) })

export const resetShortcuts = () => setPreference("shortcuts", "")

export const pressedAnywhere = (event: KeyInput, typing: boolean) => globalAction(event, typing, bindings())

export const pressedInBox = (event: KeyInput) => boxAction(event, bindings())

export const pressedOnMessage = (event: KeyInput) => messageKey(event, bindings())

export const steppedMessage = (event: KeyInput, selected: boolean) => messageStep(event, selected, bindings())

export function useKeys(id: ShortcutId | undefined) {
  const bound = useBindings()
  const chord = id === undefined ? undefined : bound[id][0]
  return chord === undefined ? undefined : chordWords(chord)
}
