import type { CallStore } from "../call_store.ts";
import type { UsageConfig } from "../ledger/budget.ts";
import { usageReport, UsageArgumentError } from "../ledger/usage.ts";
import { internalError, invalidRequest } from "./errors.ts";
import type { Args } from "./conversation.ts";
import type { NanoGptSubscriptionState } from "../llm/nanogpt_subscription.ts";
import type { UsageResult } from "../protocol/operations.ts";
import { readReminders } from "../engine/reminders.ts";
import { readThreadsIndex } from "../engine/threads.ts";

export interface UsageContext {
  ledger: string;
  nanoGptSubscription?: () => NanoGptSubscriptionState | undefined;
  usage: UsageConfig;
  callStore?: CallStore | undefined;
  claudePlanLimits?: boolean;
  agyPlanLimits?: { model?: string } | undefined;
  dataDir: string;
}

async function withNotes(result: UsageResult, dataDir: string): Promise<UsageResult> {
  if (result.mode !== "summary_by" || result.dimension !== "reminder") return result;
  const notes = new Map<string, string>();
  for (const character of new Set(result.summary.flatMap(({ group }) => /^(.+) #\d+$/.exec(group)?.[1] ?? []))) {
    const { threads } = await readThreadsIndex(dataDir, character) ?? { threads: [] };
    const wakes = threads.flatMap(({ wake }) => wake ?? []).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const { reminder, note } of wakes) notes.set(`${character} #${String(reminder)}`, note);
    for (const { id, note } of readReminders(dataDir, character).reminders) notes.set(`${character} #${String(id)}`, note);
  }
  return { ...result, summary: result.summary.map((row) => {
    const note = notes.get(row.group);
    return note === undefined ? row : { ...row, note };
  }) };
}

export async function usage(ctx: UsageContext, args: Args): Promise<UsageResult> {
  try {
    const store = ctx.callStore;
    return await withNotes(await usageReport({
      ledger: ctx.ledger,
      ...(ctx.nanoGptSubscription === undefined ? {} : { nanoGptSubscription: ctx.nanoGptSubscription }),
      args,
      usage: ctx.usage,
      ...(store === undefined ? {} : { rateLimits: () => store.latestRateLimits() }),
      ...(ctx.claudePlanLimits === true ? { claudePlanLimits: true } : {}),
      ...(ctx.agyPlanLimits === undefined ? {} : { agyPlanLimits: ctx.agyPlanLimits }),
    }), ctx.dataDir);
  } catch (e) {
    if (e instanceof UsageArgumentError) throw invalidRequest(e.message);
    throw internalError(e instanceof Error ? e.message : String(e));
  }
}
