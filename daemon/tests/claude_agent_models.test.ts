import { afterEach, expect, jest, test } from "bun:test";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { configureClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import { discoverClaudeAgent, type ClaudeAgentModelQuery } from "../src/llm/providers/claude_agent_models.ts";

type Params = Parameters<ClaudeAgentModelQuery>[0];

afterEach(() => {
  configureClaudePlanLimits();
  jest.useRealTimers();
});

interface Sdk {
  runQuery: ClaudeAgentModelQuery;
  params: () => Params;
  closes: () => number;
}

function fakeSdk(supportedModels: (signal: AbortSignal) => Promise<ModelInfo[]>): Sdk {
  let seen: Params | undefined;
  let closes = 0;
  const params = (): Params => {
    if (seen === undefined) throw new Error("the SDK was never asked for a session");
    return seen;
  };
  return {
    runQuery: (given) => {
      seen = given;
      return {
        supportedModels: () => supportedModels(given.options?.abortController?.signal ?? new AbortController().signal),
        close: () => {
          closes += 1;
        },
      };
    },
    params,
    closes: () => closes,
  };
}

function aborted(sdk: Sdk): boolean {
  return sdk.params().options?.abortController?.signal.aborted === true;
}

const OPUS = { value: "claude-opus-5", displayName: "Opus 5", description: "The largest", supportsEffort: true, supportedEffortLevels: ["low", "high"], supportsAdaptiveThinking: true } as ModelInfo;
const HAIKU = { value: "claude-haiku-4-5", displayName: "Haiku 4.5", description: "The quickest" } as ModelInfo;
const PLAIN = { value: "claude-plain", displayName: "Plain", description: "No effort", supportsEffort: false, supportsAdaptiveThinking: false } as ModelInfo;
const LEVELLED = { value: "claude-levels", displayName: "Levels", description: "Levels only", supportedEffortLevels: ["max"] } as ModelInfo;

test("the models Claude Code offers become Shore's, with the effort levels and adaptive thinking each supports", async () => {
  const sdk = fakeSdk(() => Promise.resolve([OPUS, HAIKU, PLAIN, LEVELLED]));
  const found = await discoverClaudeAgent("claude-code", undefined, sdk.runQuery);
  expect("ok" in found ? found.ok.map(({ discovered_at: _at, ...model }) => model) : found).toEqual([
    { provider_key: "claude-code", model_id: "claude-opus-5", display_name: "Opus 5", description: "The largest", sdk: "claude_agent",
      support: { effort: { supported: true, levels: ["low", "high"] }, thinking: { adaptive: true } }, raw_provider_metadata: OPUS },
    { provider_key: "claude-code", model_id: "claude-haiku-4-5", display_name: "Haiku 4.5", description: "The quickest", sdk: "claude_agent",
      support: {}, raw_provider_metadata: HAIKU },
    { provider_key: "claude-code", model_id: "claude-plain", display_name: "Plain", description: "No effort", sdk: "claude_agent",
      support: { effort: { supported: false, levels: [] }, thinking: { adaptive: false } }, raw_provider_metadata: PLAIN },
    { provider_key: "claude-code", model_id: "claude-levels", display_name: "Levels", description: "Levels only", sdk: "claude_agent",
      support: { effort: { supported: true, levels: ["max"] } }, raw_provider_metadata: LEVELLED },
  ]);
  expect("ok" in found ? found.ok.map(model => "base_url" in model) : found).toEqual([false, false, false, false]);
  expect([sdk.closes(), aborted(sdk)]).toEqual([1, false]);
  const options = sdk.params().options;
  expect({ cwd: options?.cwd, settingSources: options?.settingSources, strictMcpConfig: options?.strictMcpConfig, tools: options?.tools, skills: options?.skills, persistSession: options?.persistSession })
    .toEqual({ cwd: tmpdir(), settingSources: [], strictMcpConfig: true, tools: [], skills: [], persistSession: false });
});

test("a shorthand Claude Code offers is listed as the model it stands for, each model once, the default last, and a [1m] the shorthand asks for kept only where it changes something", async () => {
  const entry = (value: string, resolvedModel?: string): ModelInfo => ({ value, displayName: value, description: `${value} model`, ...(resolvedModel === undefined ? {} : { resolvedModel }) });
  const offered = [
    entry("default", "claude-opus-5-5"), entry("opus", "claude-opus-5-5"), entry("fable[1m]", "claude-fable-5-2"), entry("sonnet[1m]", "claude-sonnet-4-6"),
    entry("haiku", ""), entry("claude-opus-4-8[1m]"), entry("best", "claude-opus-4-6[1m]"), entry("solo-default", "claude-solo"),
  ];
  const found = await discoverClaudeAgent("claude_agent", undefined, fakeSdk(() => Promise.resolve(offered)).runQuery);
  expect("ok" in found ? found.ok.map(model => [model.model_id, model.display_name]) : found).toEqual([
    ["claude-opus-5-5", "opus"], ["claude-fable-5-2", "fable[1m]"], ["claude-sonnet-4-6[1m]", "sonnet[1m]"], ["haiku", "haiku"],
    ["claude-opus-4-8", "claude-opus-4-8[1m]"], ["claude-opus-4-6[1m]", "best"], ["claude-solo", "solo-default"],
  ]);
  const alone = await discoverClaudeAgent("claude_agent", undefined, fakeSdk(() => Promise.resolve([entry("default", "claude-sonnet-5-5")])).runQuery);
  expect("ok" in alone ? alone.ok.map(model => [model.model_id, model.raw_provider_metadata]) : alone).toEqual([["claude-sonnet-5-5", entry("default", "claude-sonnet-5-5")]]);
});

test("models found through another address carry it", async () => {
  const sdk = fakeSdk(() => Promise.resolve([HAIKU]));
  const found = await discoverClaudeAgent("proxy", "https://proxy.example", sdk.runQuery);
  expect("ok" in found ? found.ok.map(model => [model.provider_key, model.base_url]) : found).toEqual([["proxy", "https://proxy.example"]]);
});

test("a Claude Code that can't list its models is a network failure naming why, with its session closed", async () => {
  const refusing = fakeSdk(() => Promise.reject(new Error("the CLI went away")));
  expect(await discoverClaudeAgent("claude-code", undefined, refusing.runQuery)).toEqual({ err: { kind: "network", provider: "claude-code", message: "the CLI went away" } });
  expect(refusing.closes()).toBe(1);
  const notAnError: unknown = "no models today";
  expect(await discoverClaudeAgent("claude-code", undefined, () => {
    throw notAnError;
  })).toEqual({ err: { kind: "network", provider: "claude-code", message: "no models today" } });
  const missing = Object.assign(new Error("Claude Code executable not found at /x"), { errorClass: "executable_not_found" });
  expect(await discoverClaudeAgent("claude-code", undefined, fakeSdk(() => Promise.reject(missing)).runQuery))
    .toEqual({ err: { kind: "network", provider: "claude-code", message: "Claude Code could not start: Claude Code executable not found at /x" } });
  expect(await discoverClaudeAgent("claude-code", undefined, () => {
    throw new Error("no session");
  })).toEqual({ err: { kind: "network", provider: "claude-code", message: "no session" } });
});

test("a listing that takes 30 seconds is abandoned, and one that finishes sooner isn't cut off later", async () => {
  jest.useFakeTimers();
  const slow = fakeSdk(signal => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Claude Code was aborted")));
  }));
  let outcome: unknown;
  void discoverClaudeAgent("claude-code", undefined, slow.runQuery).then((found) => {
    outcome = found;
  });
  jest.advanceTimersByTime(29_999);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(outcome).toBeUndefined();
  jest.advanceTimersByTime(1);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(outcome).toEqual({ err: { kind: "network", provider: "claude-code", message: "Claude Code was aborted" } });

  const quick = fakeSdk(() => Promise.resolve([HAIKU]));
  await discoverClaudeAgent("claude-code", undefined, quick.runQuery);
  jest.advanceTimersByTime(60_000);
  expect(aborted(quick)).toBe(false);
});

test("a listing still waiting on Claude Code doesn't keep the daemon from exiting", async () => {
  const child = Bun.spawn([process.execPath, "-e", [
    `import { discoverClaudeAgent } from ${JSON.stringify(join(import.meta.dir, "../src/llm/providers/claude_agent_models.ts"))};`,
    "void discoverClaudeAgent(\"claude-code\", undefined, () => ({ supportedModels: () => new Promise(() => {}), close: () => {} }));",
    "console.log(\"waiting\");",
  ].join("\n")], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000 });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect([code, child.signalCode, stdout]).toEqual([0, null, "waiting\n"]);
}, 20_000);
