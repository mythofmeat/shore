import type { ReminderView, ThreadView, ThreadWakeView } from "../../protocol/operations.ts";
import { runningIn } from "../sidebar/order.ts";
import { counted } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";

export interface Wake { thread: ThreadView; wake: ThreadWakeView; ended: "running" | "quiet" | "wrote" }

export function wakesOf({ threads, reminders, running, character }: Pick<ChromeSnapshot, "threads" | "reminders" | "running" | "character">): Wake[] {
  const triedAgain = new Set(reminders.map((reminder) => reminder.wake_failed?.thread));
  const awake = runningIn(running.filter((work) => work.kind === "wake"), character);
  return threads.flatMap((thread): Wake[] => thread.wake === undefined || triedAgain.has(thread.id) ? []
    : [{ thread, wake: thread.wake, ended: awake.has(thread.id) ? "running" : thread.quiet === true ? "quiet" : "wrote" }])
    .sort((a, b) => b.wake.at.localeCompare(a.wake.at));
}

export function onTrigger(reminder: Pick<ReminderView, "check" | "every">): boolean {
  return reminder.check !== undefined && reminder.every !== undefined;
}

const DAY = 24 * 60 * 60_000;

export const NEVER_WOKE = "no wakes yet";

export function wakeRate(triggers: readonly ReminderView[], wakes: readonly Wake[], now: number): string {
  const ids = new Set(triggers.map(({ id }) => id));
  const times = wakes.filter(({ wake }) => wake.reminder !== undefined && ids.has(wake.reminder)).map(({ wake }) => Date.parse(wake.at));
  if (times.length === 0) return NEVER_WOKE;
  const recent = times.filter((time) => now - time < 7 * DAY).length;
  if (recent === 0) return "no wakes in the last week";
  const oldest = Math.min(...triggers.map(({ created_at }) => Date.parse(created_at)));
  const daily = recent / Math.min(7, Math.max(1, (now - oldest) / DAY));
  return daily >= 1 ? `about ${counted(Math.round(daily), "wake")} a day` : `about ${counted(Math.round(daily * 7), "wake")} a week`;
}

export function lastWoken(threads: readonly ThreadView[], reminder: ReminderView): ThreadView | undefined {
  return threads.filter((thread) => thread.wake?.reminder === reminder.id && thread.id !== reminder.wake_failed?.thread)
    .sort((a, b) => (a.wake?.at ?? "").localeCompare(b.wake?.at ?? "")).at(-1);
}

export function quietIn(wakes: readonly Wake[], project: string): number {
  return wakes.filter(({ thread, ended }) => ended === "quiet" && thread.project === project).length;
}
