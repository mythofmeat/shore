import type { ReminderView } from "./types"

export { quietIn, wakesOf, type Wake } from "../../browser/pages/wakes.ts"

export const bySoonest = (reminders: ReminderView[]) =>
  reminders.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
