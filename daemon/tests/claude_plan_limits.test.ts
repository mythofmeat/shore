import type { AccountInfo, SDKControlGetUsageResponse, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { tmpdir } from "node:os";

import {
  claudePlanPoll,
  claudePlanUsageEnvironment,
  fetchClaudePlanLimits,
  silentUntil,
  type ClaudePlanUsageQuery,
} from "../src/llm/claude_plan_limits.ts";
import { ClaudeCodeLaunchFailed } from "../src/llm/providers/claude_code.ts";
import { outcomeOf } from "./support/outcome.ts";

type UsageReply = Pick<SDKControlGetUsageResponse, "subscription_type" | "rate_limits_available" | "rate_limits">;
type QueryParams = Parameters<ClaudePlanUsageQuery>[0];

const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  jest.useRealTimers();
});

const ENV = { HOME: "/home/peggy", DISABLE_TELEMETRY: "1" };

const RESETS = "2026-03-18T15:00:00Z";

function limits(fiveHour: number | null, sevenDay: number | null): UsageReply {
  return {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: fiveHour === null ? null : { utilization: fiveHour, resets_at: RESETS },
      seven_day: sevenDay === null ? null : { utilization: sevenDay, resets_at: null },
    },
  };
}

interface Session {
  params: QueryParams[];
  usageAsked: unknown[];
  closed: number;
}

function claudeCode(account: AccountInfo | ((params: QueryParams) => Promise<AccountInfo>), usage: UsageReply = limits(40, 10)): { run: ClaudePlanUsageQuery; session: Session } {
  const session: Session = { params: [], usageAsked: [], closed: 0 };
  const run: ClaudePlanUsageQuery = (params) => {
    session.params.push(params);
    return {
      accountInfo: () => (typeof account === "function" ? account(params) : Promise.resolve(account)),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: (options: unknown) => {
        session.usageAsked.push(options);
        return Promise.resolve(usage);
      },
      close: () => {
        session.closed += 1;
      },
    } as unknown as ReturnType<ClaudePlanUsageQuery>;
  };
  return { run, session };
}

function untilAborted(params: QueryParams): Promise<AccountInfo> {
  return new Promise<AccountInfo>((_resolve, reject) => {
    params.options?.abortController?.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

async function turn(): Promise<void> {
  await new Promise((resolve) => { setImmediate(resolve); });
}

function nextSettles(prompt: QueryParams["prompt"]): () => IteratorResult<SDKUserMessage> | undefined {
  if (typeof prompt === "string") throw new Error("the check should hold its prompt open");
  let result: IteratorResult<SDKUserMessage> | undefined;
  void prompt[Symbol.asyncIterator]().next().then((value) => { result = value; });
  return () => result;
}

test("a usage check keeps the agent's environment but the switch that would block it, and turns off the rest of Claude Code's extra traffic", () => {
  expect(claudePlanUsageEnvironment({ HOME: "/home/peggy", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "0" })).toEqual({
    HOME: "/home/peggy",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_BUG_COMMAND: "1",
  });
});

test("a check reads the plan's windows as fractions, from a session that keeps nothing and loads no settings, tools, skills or MCP servers, then closes it", async () => {
  const { run, session } = claudeCode({ email: "peggy@example.com" });
  expect(await fetchClaudePlanLimits(run, ENV)).toStrictEqual({
    status: "ok",
    poll: { subscription_type: "max", five_hour: { percent_used: 0.4, resets_at: "2026-03-18T15:00:00+00:00" }, seven_day: { percent_used: 0.1, resets_at: null } },
    email: "peggy@example.com",
  });
  expect(session.params[0]?.options).toMatchObject({
    cwd: tmpdir(), env: ENV, settingSources: [], strictMcpConfig: true, tools: [], skills: [], persistSession: false,
  });
  expect(session.usageAsked).toEqual([{ skipBehaviors: true }]);
  expect(session.closed).toBe(1);
});

test("an account with no email, no token and no API key is logged out, and one with any of them is not", async () => {
  for (const account of [{}, { tokenSource: "none" }]) {
    expect(await fetchClaudePlanLimits(claudeCode(account).run, ENV)).toStrictEqual({ status: "logged_out" });
  }
  for (const account of [{ email: "peggy@example.com", tokenSource: "none" }, { tokenSource: "claude.ai" }, { apiKeySource: "user" }]) {
    expect((await fetchClaudePlanLimits(claudeCode(account).run, ENV)).status).toBe("ok");
  }
});

test("an account whose plan has no windows to read is unavailable, naming its email when it has one", async () => {
  const none: UsageReply = { subscription_type: null, rate_limits_available: false, rate_limits: null };
  expect(await fetchClaudePlanLimits(claudeCode({ email: "peggy@example.com" }, none).run, ENV)).toStrictEqual({ status: "unavailable", email: "peggy@example.com" });
  expect(await fetchClaudePlanLimits(claudeCode({ apiKeySource: "user" }, none).run, ENV)).toStrictEqual({ status: "unavailable" });
});

test("a check that fails says Claude Code couldn't start when that is why, passes any other failure on, and closes the session either way", async () => {
  const unlaunched: ClaudePlanUsageQuery = () => { throw new Error("Native CLI binary for linux-x64 not found"); };
  const launch = await outcomeOf(fetchClaudePlanLimits(unlaunched, ENV));
  expect(launch).toThrow(ClaudeCodeLaunchFailed);
  expect(launch).toThrow("Claude Code could not start: Native CLI binary for linux-x64 not found");

  const { run, session } = claudeCode(() => Promise.reject(new Error("account lookup failed")));
  expect(await outcomeOf(fetchClaudePlanLimits(run, ENV))).toThrow("account lookup failed");
  expect(session.closed).toBe(1);
});

test("a check's silent prompt ends as soon as the check is done", async () => {
  let answer: (info: AccountInfo) => void = () => undefined;
  const { run, session } = claudeCode(() => new Promise<AccountInfo>((resolve) => { answer = resolve; }));
  const check = fetchClaudePlanLimits(run, ENV);
  await turn();
  const settled = nextSettles(session.params[0]?.prompt ?? "");
  await turn();
  expect(settled()).toBeUndefined();
  answer({ email: "peggy@example.com" });
  await check;
  await turn();
  expect(settled()).toEqual({ done: true, value: undefined });
});

test("a check waiting on Claude Code never keeps the daemon running", async () => {
  const realSetTimeout = globalThis.setTimeout;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
    const timer = realSetTimeout(handler, ms);
    timers.push(timer);
    return timer;
  }) as unknown as typeof setTimeout);
  restores.push(() => spy.mockRestore());
  let answer: (info: AccountInfo) => void = () => undefined;
  const { run } = claudeCode(() => new Promise<AccountInfo>((resolve) => { answer = resolve; }));
  const check = fetchClaudePlanLimits(run, ENV);
  expect(timers.length).toBeGreaterThan(0);
  expect(timers.some((timer) => timer.hasRef())).toBe(false);
  await turn();
  answer({ email: "peggy@example.com" });
  await check;
});

test("a check Claude Code hasn't answered within fifteen seconds is abandoned", async () => {
  jest.useFakeTimers();
  const { run, session } = claudeCode(untilAborted);
  const check = outcomeOf(fetchClaudePlanLimits(run, ENV));
  await turn();
  const signal = session.params[0]?.options?.abortController?.signal;
  jest.advanceTimersByTime(15_000 - 1);
  expect(signal?.aborted).toBe(false);
  jest.advanceTimersByTime(1);
  expect(signal?.aborted).toBe(true);
  expect(await check).toThrow("aborted");
  expect(session.closed).toBe(1);
});

test("a check that has finished never aborts its session afterwards", async () => {
  jest.useFakeTimers();
  const { run, session } = claudeCode({ email: "peggy@example.com" });
  await fetchClaudePlanLimits(run, ENV, 1_000);
  jest.advanceTimersByTime(60_000);
  expect(session.params[0]?.options?.abortController?.signal.aborted).toBe(false);
});

test("a plan's windows are read only when the plan has them, and a window without a usable reading reads as none", () => {
  expect(claudePlanPoll({ ...limits(40, 10), rate_limits_available: false })).toBeUndefined();
  expect(claudePlanPoll({ ...limits(40, 10), rate_limits: null })).toBeUndefined();
  expect(claudePlanPoll(limits(null, null))).toBeUndefined();
  expect(claudePlanPoll(limits(0, null))).toEqual({ subscription_type: "max", five_hour: { percent_used: 0, resets_at: "2026-03-18T15:00:00+00:00" }, seven_day: null });
  expect(claudePlanPoll(limits(null, 0.5))).toEqual({ subscription_type: "max", five_hour: null, seven_day: { percent_used: 0.005, resets_at: null } });
  for (const utilization of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, "40"]) {
    const reading = { ...limits(40, null), rate_limits: { five_hour: { utilization, resets_at: RESETS }, seven_day: { utilization: 10, resets_at: null } } } as UsageReply;
    expect(claudePlanPoll(reading)?.five_hour).toBeNull();
  }
});

test("a silent prompt sends nothing and ends only once it is told to", async () => {
  let finish: () => void = () => undefined;
  const settled = nextSettles(silentUntil(new Promise<void>((resolve) => { finish = resolve; })));
  await turn();
  expect(settled()).toBeUndefined();
  finish();
  await turn();
  expect(settled()).toEqual({ done: true, value: undefined });
});
