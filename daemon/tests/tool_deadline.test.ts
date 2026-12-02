import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { shoreLog } from "../src/log.ts";
import { McpCancelled } from "../src/mcp/client.ts";
import { Texts } from "../src/texts/texts.ts";
import { dispatchWithinDeadline, type ToolContext } from "../src/tools/dispatch.ts";
import type { ToolTimedOut } from "../src/tools/errors.ts";
import { rejectionOf } from "./support/outcome.ts";

interface Call {
  signal: AbortSignal | undefined;
  finish: (value: unknown) => void;
  fail: (error: unknown) => void;
}

function outsideTool(onStop: (call: Call) => void = () => {}): { ctx: ToolContext; calls: Call[] } {
  const calls: Call[] = [];
  const mcpCall = (_name: string, _input: unknown, signal?: AbortSignal) => new Promise((resolve, reject) => {
    const call = { signal, finish: resolve, fail: reject };
    calls.push(call);
    signal?.addEventListener("abort", () => { onStop(call); });
  });
  return { ctx: { texts: new Texts(), workspaceDir: "", mcpCall } as unknown as ToolContext, calls };
}

async function settle(): Promise<void> {
  for (let n = 0; n < 20; n += 1) await Promise.resolve();
}

async function timedOut(run: Promise<unknown>): Promise<[string, boolean]> {
  const error = (await rejectionOf(run)) as ToolTimedOut;
  return [error.message, error.stopped];
}

describe("a tool with a deadline", () => {
  let warned: ReturnType<typeof spyOn<typeof shoreLog, "warn">>;
  beforeEach(() => {
    jest.useFakeTimers();
    warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    jest.useRealTimers();
  });

  test("gives back what it returns in time, and leaves no timer running", async () => {
    const { ctx, calls } = outsideTool();
    const run = dispatchWithinDeadline("mcp__sky__look", {}, ctx, 1000);
    await settle();
    calls[0]?.finish("sunny");
    expect(await run).toBe("sunny");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("passes on how it failed in time, and one with no deadline is waited for however long it takes", async () => {
    const failing = outsideTool();
    const failed = rejectionOf(dispatchWithinDeadline("mcp__sky__look", {}, failing.ctx, 1000));
    await settle();
    const why = new Error("no sky today");
    failing.calls[0]?.fail(why);
    expect(await failed).toBe(why);
    expect(failing.calls[0]?.signal?.aborted).toBe(false);
    const slow = outsideTool();
    const run = dispatchWithinDeadline("mcp__sky__look", {}, slow.ctx, undefined);
    await settle();
    jest.advanceTimersByTime(3_600_000);
    await settle();
    slow.calls[0]?.finish("dusk");
    expect(await run).toBe("dusk");
  });

  test("still running at its deadline is asked to stop, and one that stops within two seconds is a timeout in whole seconds that it confirmed", async () => {
    const { ctx, calls } = outsideTool();
    const run = timedOut(dispatchWithinDeadline("mcp__sky__look", {}, ctx, 1000));
    await settle();
    jest.advanceTimersByTime(999);
    await settle();
    expect(calls[0]?.signal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    await settle();
    expect(calls[0]?.signal?.aborted).toBe(true);
    jest.advanceTimersByTime(1999);
    await settle();
    calls[0]?.fail(new Error("stopped"));
    expect(await run).toEqual(["timed out after 1s", true]);
  });

  test("not stopped two seconds after it was asked is a timeout it didn't confirm, and its late end is logged", async () => {
    const { ctx, calls } = outsideTool();
    const run = timedOut(dispatchWithinDeadline("mcp__sky__look", {}, ctx, 1000));
    await settle();
    jest.advanceTimersByTime(1000);
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    calls[0]?.finish("late");
    expect(await run).toEqual(["timed out after 1s", false]);
    await settle();
    expect(warned.mock.calls.at(-1)?.[0]).toBe("Tool that outran its deadline finished after shore stopped waiting for it, so its work took effect: mcp__sky__look");
  });

  test("that finishes as it is being stopped keeps its result", async () => {
    const { ctx } = outsideTool((call) => { call.finish("finished anyway"); });
    const run = dispatchWithinDeadline("mcp__sky__look", {}, ctx, 1000);
    await settle();
    jest.advanceTimersByTime(1000);
    expect(await run).toBe("finished anyway");
  });

  test("on an MCP server that can't say the call was cancelled is a timeout not confirmed, and on one that can, confirmed", async () => {
    for (const repeatable of [false, true]) {
      const { ctx } = outsideTool((call) => { call.fail(new McpCancelled("cancelled", repeatable)); });
      const run = timedOut(dispatchWithinDeadline("mcp__sky__look", {}, ctx, 1000));
      await settle();
      jest.advanceTimersByTime(1000);
      expect(await run).toEqual(["timed out after 1s", repeatable]);
    }
  });
});
