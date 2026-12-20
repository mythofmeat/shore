import type { ThreadView, ThreadWakeView } from "../../protocol/operations.ts";
import { runningIn } from "../sidebar/order.ts";
import type { ChromeSnapshot } from "../workspace.ts";

export interface Wake { thread: ThreadView; wake: ThreadWakeView; ended: "running" | "quiet" | "wrote" }

export function wakesOf({ threads, reminders, running, character }: Pick<ChromeSnapshot, "threads" | "reminders" | "running" | "character">): Wake[] {
  const triedAgain = new Set(reminders.map((reminder) => reminder.wake_failed?.thread));
  const awake = runningIn(running.filter((work) => work.kind === "wake"), character);
  return threads.flatMap((thread): Wake[] => thread.wake === undefined || triedAgain.has(thread.id) ? []
    : [{ thread, wake: thread.wake, ended: awake.has(thread.id) ? "running" : thread.quiet === true ? "quiet" : "wrote" }])
    .sort((a, b) => b.wake.at.localeCompare(a.wake.at));
}

export function quietIn(wakes: readonly Wake[], project: string): number {
  return wakes.filter(({ thread, ended }) => ended === "quiet" && thread.project === project).length;
}
