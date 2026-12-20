import {
  ACTIONS,
  assign,
  bindingsFrom,
  boxAction,
  chordOf,
  chordParts,
  DEFAULT_BINDINGS,
  globalAction,
  messageKey,
  messageStep,
  PLACE_NOTES,
  refusal,
  SHORTCUT_PLACES,
  shortcutRows,
  storedBindings,
  type Bindings,
  type KeyInput,
  type ShortcutId,
} from "../../browser/app/shortcuts.ts"
import { setPreference, usePreferences } from "./preferences"

export { adjacent, nextUnread, writesText } from "../../browser/app/shortcuts.ts"
export type {
  BoxAction,
  GlobalAction,
  KeyInput,
  MessageAction,
  ShortcutId,
  ShortcutRow,
} from "../../browser/app/shortcuts.ts"
export { ACTIONS, assign, chordOf, chordParts, DEFAULT_BINDINGS, PLACE_NOTES, refusal, SHORTCUT_PLACES, shortcutRows }

const bindings = () => bindingsFrom(usePreferences.getState().shortcuts)

export const useBindings = () => bindingsFrom(usePreferences((preferences) => preferences.shortcuts))

export const saveBindings = (changed: Bindings) => setPreference("shortcuts", storedBindings(changed))

export const pressedAnywhere = (event: KeyInput, typing: boolean) => globalAction(event, typing, bindings())

export const pressedInBox = (event: KeyInput) => boxAction(event, bindings())

export const pressedOnMessage = (event: KeyInput) => messageKey(event, bindings())

export const steppedMessage = (event: KeyInput, selected: boolean) => messageStep(event, selected, bindings())

export function useKeys(id: ShortcutId | undefined) {
  const bound = useBindings()
  const chord = id === undefined ? undefined : bound[id][0]
  return chord === undefined ? undefined : chordParts(chord).join(" ")
}
