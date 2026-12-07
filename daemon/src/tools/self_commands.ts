import { dirname } from "node:path";

import { reachableThreads } from "../autonomy/outbox.ts";
import { hostZone } from "../ledger/zoned.ts";
import type { ToolContext } from "./dispatch.ts";
import { errorText, ToolIoError } from "./errors.ts";
import { handleListTriggers } from "./list_triggers.ts";
import { payloadText } from "./media.ts";
import type { SelfAnswer, SelfCommand, SelfRun } from "./self_desk.ts";
import { handleSendMessage } from "./send_message.ts";
import { handleThreads } from "./threads.ts";
import { handleWakeInThread, type WakeHandOff } from "./wake_in_thread.ts";

async function thread(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  return await handleThreads(input, {
    list: {
      texts: ctx.texts,
      dataDir: dirname(ctx.historyDbPath),
      character: ctx.characterName,
      userName: ctx.userName,
      ...(ctx.thread === undefined ? {} : { thread: ctx.thread }),
    },
    timeZone: hostZone(),
    dryRun: ctx.dryRun,
    start: ctx.startThread,
    seal: ctx.sealThread,
    edit: ctx.editThread,
  });
}

async function wake(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  if (ctx.dryRun === true) throw new ToolIoError(ctx.texts.always("tool_dry_run", { tool: "shore self wake" }));
  const handOff = ctx.wakeInThread;
  const reach = await reachableThreads(dirname(ctx.historyDbPath), ctx.characterName);
  return handleWakeInThread(ctx.texts, input, ctx.thread, {
    handOff: handOff === undefined ? undefined : (request): WakeHandOff => [...reach.open, ...reach.sealed].includes(request.thread) ? handOff(request) : { kind: "no_thread" },
    callOff: ctx.callOffWake,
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
    case "triggers":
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
