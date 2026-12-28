import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { haltCommand } from "../src/commands/halt.ts";
import { Halt, HALT_STATE, HALTED_MESSAGE, haltableProvider, haltableProviders, HaltedError } from "../src/halt.ts";
import { classifyCredentialFailure, shouldRotate } from "../src/llm/credentials.ts";
import { toLlmError } from "../src/llm/errors.ts";
import type { AgyLogins } from "../src/llm/providers/agy_connection.ts";
import { shoreLog } from "../src/log.ts";
import { shouldRetryError } from "../src/llm/retry.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest, StreamEvent } from "../src/llm/types.ts";
import type { HaltState } from "../src/protocol/operations.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { commandCallsProvider } from "../src/handler/commands.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const T0 = Date.UTC(2026, 11, 3, 14, 2);
const AT = "2026-12-03T14:02:00.000Z";

async function data(): Promise<string> {
  return await mkdtemp(testTmp("shore-halt-"));
}

const request = { sdk: "anthropic", model: "claude-opus-4-8", api_key: "sk-test", messages: [], max_tokens: 16 } as unknown as SidecarRequest;

const answered: GenerateResponse = {
  content: "hi", content_blocks: [{ type: "text", text: "hi" }], finish_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
  timing: { total_ms: 1, time_to_first_token_ms: 1 },
} as unknown as GenerateResponse;

interface Seen { calls: string[]; signals: (AbortSignal | undefined)[] }

function recording(hold?: Promise<void>): { provider: SidecarProvider; seen: Seen } {
  const seen: Seen = { calls: [], signals: [] };
  async function* events(signal: AbortSignal | undefined): AsyncIterable<StreamEvent> {
    yield { type: "start", model: request.model };
    if (hold !== undefined) {
      await Promise.race([hold, new Promise((_resolve, reject) => { signal?.addEventListener("abort", () => { reject(new DOMException("cut off", "AbortError")); }, { once: true }); })]);
    }
    yield { type: "text", text: "hi" };
  }
  const provider: SidecarProvider = {
    stream: (_req, signal) => { seen.calls.push("stream"); seen.signals.push(signal); return events(signal); },
    streamWithTools: (_req, _tools, signal) => { seen.calls.push("streamWithTools"); seen.signals.push(signal); return events(signal); },
    generate: async (_req, signal) => { seen.calls.push("generate"); seen.signals.push(signal); return await Promise.resolve(answered); },
  };
  return { provider, seen };
}

async function drained(events: AsyncIterable<StreamEvent> | Iterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

test("Shore runs until it is paused, and stays paused from the same moment through a restart until it is resumed", async () => {
  const dir = await data();
  const halt = Halt.load(dir);
  const heard: HaltState[] = [];
  halt.onChange((state) => { heard.push(state); });
  expect(halt.state()).toEqual({ halted: false });
  expect(halt.signal.aborted).toBe(false);
  expect(() => { halt.refuse(); }).not.toThrow();

  const running = halt.signal;
  expect(halt.set(true, T0)).toEqual({ halted: true, since: AT });
  expect(running.aborted).toBe(true);
  expect(running.reason).toBeInstanceOf(HaltedError);
  expect(halt.set(true, T0 + 60_000)).toEqual({ halted: true, since: AT });
  expect(() => { halt.refuse(); }).toThrow(HALTED_MESSAGE);

  const restarted = Halt.load(dir);
  expect(restarted.state()).toEqual({ halted: true, since: AT });
  expect(restarted.signal.aborted).toBe(true);

  expect(restarted.set(false)).toEqual({ halted: false });
  expect(restarted.signal.aborted).toBe(false);
  expect(readDocument(join(dir, HALT_STATE))).toBeUndefined();
  expect(Halt.load(dir).state()).toEqual({ halted: false });
  expect(heard).toEqual([{ halted: true, since: AT }]);
});

test("Shore that comes up paused says so in its log, and one that comes up running says nothing", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const dir = await data();
    Halt.load(dir);
    expect(warned.mock.calls).toEqual([]);
    writeDocument(join(dir, HALT_STATE), JSON.stringify({ since: AT }));
    Halt.load(dir);
    expect(warned.mock.calls).toEqual([[`shore: PAUSED since ${AT}; no model calls or reminders until it is resumed`]]);
  } finally {
    warned.mockRestore();
  }
});

test("a pause Shore can't make sense of on disk still starts it paused, rather than letting it run", async () => {
  for (const kept of ["not json", "{}", JSON.stringify({ since: "yesterday" })]) {
    const dir = await data();
    writeDocument(join(dir, HALT_STATE), kept);
    const halt = Halt.load(dir);
    expect(halt.halted).toBe(true);
    expect(Number.isNaN(Date.parse(halt.state().since ?? ""))).toBe(false);
  }
});

test("when Shore can't read whether it was paused, it starts paused", async () => {
  const dir = await data();
  mkdirSync(join(dir, HALT_STATE));
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    const halt = Halt.load(dir);
    expect(halt.halted).toBe(true);
    expect(halt.signal.aborted).toBe(true);
    const lines = said.mock.calls.map((call) => String(call[0]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("could not read whether Shore was paused, so it starts paused: Error: EISDIR");
  } finally {
    said.mockRestore();
  }
});

test("a listener that has stopped listening hears no later change", () => {
  const halt = new Halt();
  const heard: boolean[] = [];
  const leave = halt.onChange((state) => { heard.push(state.halted); });
  const other = halt.onChange(() => {});
  halt.set(true);
  leave();
  halt.set(false);
  other();
  expect(heard).toEqual([true]);
});

test("a command calls a model as its arguments make it, an unknown one calls none, and arguments that aren't an object count as none given", () => {
  expect(commandCallsProvider({ name: "compact", args: {} })).toBe(true);
  expect(commandCallsProvider({ name: "compact", args: { dry_run: true } })).toBe(false);
  expect([true, false].map((handover) => commandCallsProvider({ name: "compact", args: { handover } }))).toEqual([true, false]);
  expect(commandCallsProvider({ name: "status", args: {} })).toBe(false);
  expect(["start_sign_in", "finish_sign_in", "cancel_sign_in"].map((name) => commandCallsProvider({ name, args: { provider: "claude_agent" } })), "a sign-in asks no model").toEqual([false, false, false]);
  expect(commandCallsProvider({ name: "no_such_command", args: {} })).toBe(false);
  expect(commandCallsProvider({ name: "compact" } as never)).toBe(true);
  expect(commandCallsProvider({ name: "compact", args: null })).toBe(true);
  expect(commandCallsProvider({ name: "compact", args: Object.assign([], { dry_run: true }) })).toBe(true);
});

test("the halt operation reads the stop without changing it, and turns it on and off", async () => {
  const halt = Halt.load(await data());
  expect(haltCommand(halt, {}, T0)).toEqual({ halted: false });
  expect(haltCommand(halt, { on: true }, T0)).toEqual({ halted: true, since: AT });
  expect(haltCommand(halt, {}, T0 + 1)).toEqual({ halted: true, since: AT });
  expect(haltCommand(halt, { on: false }, T0 + 2)).toEqual({ halted: false });
  expect(await rejectionOf((async () => haltCommand(undefined, {}))())).toMatchObject({ code: "internal_error" });
});

test("while Shore is paused a provider refuses every kind of call before it reaches the model, as an abort that is neither retried nor blamed on the key", async () => {
  const halt = new Halt(undefined, AT);
  const { provider, seen } = recording();
  const guarded = haltableProvider(provider, halt);
  const refusals = [
    await rejectionOf(drained(guarded.stream(request))),
    await rejectionOf(drained(guarded.streamWithTools?.(request, { messages: [], parallel: false } as never) ?? [])),
    await rejectionOf(guarded.generate(request)),
  ];
  expect(seen.calls).toEqual([]);
  for (const refusal of refusals) {
    expect(refusal).toBeInstanceOf(HaltedError);
    const error = toLlmError(refusal);
    expect(error.kind).toBe("aborted");
    expect(shouldRetryError(refusal, 0, { max_retries: 5 })).toEqual({ decision: "fail" });
    expect(shouldRotate(classifyCredentialFailure("anthropic", error))).toBe(false);
  }
});

test("a provider's account readings and sign-in are reached through the guard as the provider's own, paused or not, and a provider without them gains none", async () => {
  const halt = new Halt(undefined, AT);
  const { provider } = recording();
  const account = { signedIn: true, detail: "", limits: [] };
  const flow = { url: "https://accounts.example/sign-in", state: "", close: () => {}, submit: () => Promise.resolve({}) };
  const logins = { logins: [] } as unknown as AgyLogins;
  const owners: unknown[] = [];
  const whole: SidecarProvider = {
    ...provider,
    planLimits(this: SidecarProvider) { owners.push(this); return Promise.resolve({ status: "unavailable" }); },
    signIn(this: SidecarProvider, configDir) { owners.push(this, configDir); return Promise.resolve(flow); },
    agyAccount(this: SidecarProvider, login) { owners.push(this, login); return Promise.resolve(account); },
    agyLogins: logins,
  };
  const guarded = haltableProvider(whole, halt);
  expect(await guarded.planLimits?.({ name: "work", configDir: "/logins/work" })).toEqual({ status: "unavailable" });
  expect(await guarded.signIn?.("/logins/work")).toBe(flow);
  expect(await guarded.agyAccount?.("login-2")).toBe(account);
  expect(owners).toEqual([whole, whole, "/logins/work", whole, "login-2"]);
  expect(guarded.agyLogins).toBe(logins);
  const bare = haltableProvider(provider, halt);
  expect(Object.keys(bare).toSorted()).toEqual(["generate", "stream", "streamWithTools"]);
  expect(Object.keys(guarded).toSorted()).toEqual(["agyAccount", "agyLogins", "generate", "planLimits", "signIn", "stream", "streamWithTools"]);
});

test("stopping cuts off a call already under way through the signal its provider was handed, and calls after a resume get a signal of their own", async () => {
  const halt = new Halt();
  const { provider, seen } = recording(new Promise(() => {}));
  const guarded = haltableProviders({ anthropic: provider, other: provider }, halt);
  expect(guarded.anthropic).toBe(guarded.other);
  const caller = new AbortController();
  const streaming = drained(required(guarded.anthropic).stream(request, caller.signal));
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  halt.set(true);
  expect(toLlmError(await rejectionOf(streaming)).kind).toBe("aborted");
  expect(seen.signals[0]?.aborted).toBe(true);
  expect(caller.signal.aborted).toBe(false);

  halt.set(false);
  expect(await required(guarded.anthropic).generate(request)).toBe(answered);
  expect(seen.signals[1]?.aborted).toBe(false);
});
