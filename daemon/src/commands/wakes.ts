// The Wakes page's operations: what it shows, and the five things the user can do there. None of them edits a schedule.
import type { TriggerService } from "../autonomy/trigger_service.ts";
import type { OperationInput, OperationResult } from "../operations/contracts.ts";
import { internalError, invalidRequest, notFound } from "./errors.ts";

export interface WakesContext {
  character: string;
  triggers: Pick<TriggerService, "page" | "changes" | "pause" | "resume" | "runOnce" | "callOff" | "stopWake">;
  now(): number;
}

/** How many entries of the record of changes its tab is given when it asks for no number. */
export const CHANGES_SHOWN = 50;

export async function wakesView(ctx: WakesContext): Promise<OperationResult<"wakes">> {
  const page = await ctx.triggers.page(ctx.character);
  if (page === undefined) throw internalError(`Shore could not look for ${ctx.character}'s schedules just now`);
  return page;
}

export async function scheduleChanges(ctx: WakesContext, args: OperationInput<"schedule_changes">): Promise<OperationResult<"schedule_changes">> {
  return await ctx.triggers.changes(ctx.character, args.count ?? CHANGES_SHOWN, args.seen ?? undefined);
}

export async function schedulePause(ctx: WakesContext, args: OperationInput<"schedule_pause">): Promise<OperationResult<"schedule_pause">> {
  const until = args.until === undefined || args.until === null ? undefined : Date.parse(args.until);
  if (until !== undefined && Number.isNaN(until)) throw invalidRequest(`"${args.until ?? ""}" is not a time`);
  if (until !== undefined && until <= ctx.now()) throw invalidRequest("A pause ends at a time still to come");
  const made = await ctx.triggers.pause(ctx.character, args.name, until);
  if (made === undefined) throw notFound(`${ctx.character} has no schedule "${args.name}"`);
  return { name: made.name, ...(made.until === undefined ? {} : { until: new Date(made.until).toISOString() }) };
}

export async function scheduleResume(ctx: WakesContext, args: OperationInput<"schedule_resume">): Promise<OperationResult<"schedule_resume">> {
  if (!await ctx.triggers.resume(ctx.character, args.name)) throw notFound(`"${args.name}" is not paused`);
  return { done: true };
}

export async function scheduleRun(ctx: WakesContext, args: OperationInput<"schedule_run">): Promise<OperationResult<"schedule_run">> {
  const made = await ctx.triggers.runOnce(ctx.character, args.name);
  if ("refused" in made) throw invalidRequest(made.refused);
  return made;
}

export function wakeCallOff(ctx: WakesContext, args: OperationInput<"wake_call_off">): OperationResult<"wake_call_off"> {
  if (!ctx.triggers.callOff(ctx.character, args.number)) throw notFound(`${ctx.character} has no wake ${String(args.number)} waiting`);
  return { done: true };
}

export function wakeStop(ctx: WakesContext): OperationResult<"wake_stop"> {
  if (!ctx.triggers.stopWake(ctx.character)) throw notFound(`No wake of ${ctx.character}'s is running`);
  return { done: true };
}
