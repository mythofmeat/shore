import { dirname } from "node:path";

import { reachableThreads } from "../autonomy/outbox.ts";
import { unreadInWords } from "../autonomy/schedule_status.ts";
import { hostZone } from "../ledger/zoned.ts";
import type { ToolContext } from "./dispatch.ts";
import { errorText, ToolIoError } from "./errors.ts";
import { handleListTriggers } from "./list_triggers.ts";
import { payloadText } from "./media.ts";
import type { SelfAnswer, SelfCommand, SelfRun } from "./self_desk.ts";
import { handleSendMessage } from "./send_message.ts";
import { handleThreads } from "./threads.ts";
import { handleWakeInThread, type WakeAsked } from "./wake_in_thread.ts";

async function thread(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  return await handleThreads(input, {
    texts: ctx.texts,
    userName: ctx.userName,
    timeZone: hostZone(),
    dryRun: ctx.dryRun,
    start: ctx.startThread,
    seal: ctx.sealThread,
    edit: ctx.editThread,
  });
}

async function wake(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  if (ctx.dryRun === true) throw new ToolIoError(ctx.texts.always("tool_dry_run", { tool: "shore self wake" }));
  const ask = ctx.wakeInThread;
  const reach = await reachableThreads(dirname(ctx.historyDbPath), ctx.characterName);
  return await handleWakeInThread(ctx.texts, input, ctx.thread, {
    ask: ask === undefined ? undefined : (request, words): WakeAsked => [...reach.open, ...reach.sealed].includes(request.thread) ? ask(request, words) : { kind: "no_thread" },
    callOff: ctx.callOffWake,
    schedule: async (name) => {
      const listed = (await ctx.triggers?.())?.listed;
      const held = listed?.listing.schedules.find(({ schedule }) => schedule.name.toLowerCase() === name.toLowerCase());
      if (held === undefined || listed === undefined) return undefined;
      const { schedule: found, kept } = held;
      return { name: found.name, thread: found.thread ?? listed.around.home, limitMs: found.limitMs, wakes: found.wakes, ...(kept.unread === undefined ? {} : { waiting: unreadInWords(ctx.texts, kept.unread) }) };
    },
  }, ctx.userName);
}

function guide(input: Record<string, unknown>, ctx: ToolContext): string {
  if (ctx.guide === undefined) throw new ToolIoError(ctx.texts.always("guide_unavailable"));
  return ctx.guide(input);
}

async function answer(command: SelfCommand, input: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  switch (command) {
    case "send":
      return await handleSendMessage(ctx.texts, input, ctx.sendMessage);
    case "thread":
      return await thread(input, ctx);
    case "wake":
      return await wake(input, ctx);
    case "schedules":
      return handleListTriggers(ctx.texts, ctx.triggers?.(), ctx.userName);
    case "guide":
      return guide(input, ctx);
  }
}

export async function runSelfCommand(command: SelfCommand, input: Record<string, unknown>, ctx: ToolContext): Promise<SelfAnswer> {
  try {
    return { output: payloadText(await answer(command, input, ctx)), failed: false };
  } catch (error) {
    return { output: errorText(ctx.texts, error), failed: true };
  }
}

export function selfRunner(ctx: ToolContext): SelfRun {
  return async (command, input) => await runSelfCommand(command, input, ctx);
}
