import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  fetchNanoGptSubscription,
  nanoGptSubscriptionFresh,
  nanoGptSubscriptionPath,
  nanoGptUsageUrl,
  readNanoGptSubscription,
  readNanoGptSubscriptionSync,
  writeNanoGptSubscription,
  type NanoGptSubscriptionState,
} from "../src/llm/nanogpt_subscription.ts";
import { NANOGPT_BASE_URL, NANOGPT_USAGE_URL } from "../src/llm/providers/nanogpt_config.ts";
import { shoreLog } from "../src/log.ts";
import { providerCacheDir } from "../src/storage/provider_cache.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-03T00:00:00Z");
const RESET = "2026-11-09T00:00:00Z";
const MINUTE = 60_000;

const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

function scratch(): string {
  return mkdtempSync(testTmp("nanogpt-subscription-"));
}

function warnings(): () => string[] {
  const spy = spyOn(shoreLog, "warn").mockImplementation(() => {});
  restores.push(() => spy.mockRestore());
  return () => spy.mock.calls.map((args: unknown[]) => String(args[0]));
}

interface Asked {
  url: string;
  init: RequestInit | undefined;
}

function answering(answer: () => Response | Promise<Response>): { fetch: typeof fetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return await answer();
  }) as typeof fetch;
  return { fetch: fake, asked };
}

async function subscriptionFrom(body: unknown): Promise<NanoGptSubscriptionState | undefined> {
  const { fetch } = answering(() => Response.json(body));
  const result = await fetchNanoGptSubscription(NANOGPT_BASE_URL, "key", fetch, NOW);
  return "ok" in result ? result.ok : undefined;
}

async function weeklyFrom(weekly: unknown): Promise<unknown> {
  const state = await subscriptionFrom({ active: true, state: "active", weeklyInputTokens: weekly });
  if (state === undefined) throw new Error("the subscription itself should read");
  return "weeklyInputTokens" in state ? state.weeklyInputTokens : "absent";
}

test("the usage address sits beside the API's: NanoGPT's own, a host's /api/v1 or /v1, or under any other base", () => {
  expect(nanoGptUsageUrl(NANOGPT_BASE_URL)).toBe(NANOGPT_USAGE_URL);
  expect(nanoGptUsageUrl("https://nano-gpt.com/api/v1/")).toBe("https://nano-gpt.com/api/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://nano-gpt.com/api/subscription/v1")).toBe("https://nano-gpt.com/api/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://nano-gpt.com/api/paid/v1//")).toBe("https://nano-gpt.com/api/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://proxy.example/api/v1")).toBe("https://proxy.example/api/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://proxy.example/v1")).toBe("https://proxy.example/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://proxy.example/paid/v1")).toBe("https://proxy.example/subscription/v1/usage");
  expect(nanoGptUsageUrl("https://proxy.example/nano")).toBe("https://proxy.example/nano/subscription/usage");
});

test("a subscription is asked for with the key and kept with the time it was read, its weekly allowance and its routing hint", async () => {
  const { fetch, asked } = answering(() => Response.json({
    active: true,
    state: "active",
    fetched_at: "2020-01-01T00:00:00Z",
    weeklyInputTokens: { used: 10, remaining: 50, resetAt: RESET },
    routing: { recommendedMode: "subscription" },
    plan: "pro",
  }));
  expect(await fetchNanoGptSubscription("https://proxy.example/v1", "secret", fetch, NOW)).toEqual({
    ok: {
      version: 1,
      fetched_at: "2026-11-03T00:00:00+00:00",
      active: true,
      state: "active",
      weeklyInputTokens: { used: 10, remaining: 50, limit: 60, resetAt: RESET },
      routing: { recommendedMode: "subscription" },
    },
  });
  expect(asked).toEqual([{
    url: "https://proxy.example/subscription/v1/usage",
    init: { method: "GET", headers: { accept: "application/json", authorization: "Bearer secret" } },
  }]);
});

test("a subscription that can't be read says whether the network, the status or the body was at fault", async () => {
  const read = async (answer: () => Response | Promise<Response>) =>
    await fetchNanoGptSubscription(NANOGPT_BASE_URL, "key", answering(answer).fetch, NOW);
  expect(await read(() => { throw new TypeError("fetch failed"); })).toEqual({ err: { kind: "network", provider: "nanogpt", message: "TypeError: fetch failed" } });
  expect(await read(() => new Response("no such key", { status: 401 }))).toEqual({ err: { kind: "http_status", provider: "nanogpt", status: 401, body: "no such key" } });
  const garbled = await read(() => new Response("not json"));
  expect("err" in garbled && garbled.err.kind === "parse" && garbled.err.message.startsWith("SyntaxError")).toBe(true);
  expect(await read(() => Response.json({ active: "yes", state: "active" }))).toEqual({ err: { kind: "parse", provider: "nanogpt", message: "subscription response has an invalid shape" } });
});

test("a subscription reads only as an object that says whether it is active and is active, in grace or inactive", async () => {
  expect((await subscriptionFrom({ active: true, state: "grace" }))?.state).toBe("grace");
  expect((await subscriptionFrom({ active: false, state: "inactive" }))?.state).toBe("inactive");
  for (const body of [null, [], "active", { state: "active" }, { active: 1, state: "active" }, { active: true, state: "paused" }, { active: true }]) {
    expect(await subscriptionFrom(body)).toBeUndefined();
  }
  expect(Object.keys(await subscriptionFrom({ active: true, state: "active" }) ?? {})).toEqual(["version", "fetched_at", "active", "state"]);
});

test("a weekly allowance needs whole token counts and a reset time, and its limit, when not stated, is what is used and what remains", async () => {
  expect(await weeklyFrom({ used: 10, remaining: 50, limit: 100, resetAt: RESET })).toEqual({ used: 10, remaining: 50, limit: 100, resetAt: RESET });
  expect(await weeklyFrom({ used: 10, remaining: 50, total: 80, resetAt: RESET })).toEqual({ used: 10, remaining: 50, limit: 80, resetAt: RESET });
  expect(await weeklyFrom({ used: 0, remaining: 0, resetAt: RESET })).toEqual({ used: 0, remaining: 0, limit: 0, resetAt: RESET });
  expect(await weeklyFrom({ used: 10, remaining: 0, limit: 10, resetAt: RESET })).toEqual({ used: 10, remaining: 0, limit: 10, resetAt: RESET });
  expect(await weeklyFrom({ used: 0, remaining: 10, limit: 10, resetAt: RESET })).toEqual({ used: 0, remaining: 10, limit: 10, resetAt: RESET });
  for (const weekly of [
    { remaining: 50, resetAt: RESET },
    { used: 10, resetAt: RESET },
    { used: 10, remaining: 50 },
    { remaining: 50, limit: 100, resetAt: RESET },
    { used: 1.5, remaining: 50, limit: 100, resetAt: RESET },
    { used: "10", remaining: 50, limit: 100, resetAt: RESET },
    { used: -1, remaining: 50, resetAt: RESET },
    { used: 10, remaining: 0, limit: 5, resetAt: RESET },
    { used: 0, remaining: 10, limit: 5, resetAt: RESET },
    { used: Number.MAX_SAFE_INTEGER, remaining: Number.MAX_SAFE_INTEGER, resetAt: RESET },
    "lots",
  ]) {
    expect(await weeklyFrom(weekly)).toBe("absent");
  }
});

test("a reset time is kept as written, read from epoch milliseconds, and refused when it names no time", async () => {
  const resetOf = async (resetAt: unknown): Promise<unknown> => {
    const weekly = await weeklyFrom({ used: 1, remaining: 2, resetAt });
    return typeof weekly === "object" && weekly !== null && "resetAt" in weekly ? weekly.resetAt : weekly;
  };
  expect(await resetOf("2026-11-09T00:00:00Z")).toBe("2026-11-09T00:00:00Z");
  expect(await resetOf(Date.parse(RESET))).toBe("2026-11-09T00:00:00+00:00");
  expect(await resetOf(1e300)).toBe("absent");
  expect(await resetOf("soon")).toBe("absent");
  expect(await resetOf(true)).toBe("absent");
});

test("a routing hint is kept only when it names a mode", async () => {
  expect((await subscriptionFrom({ active: true, state: "active", routing: { recommendedMode: "paid" } }))?.routing).toEqual({ recommendedMode: "paid" });
  for (const routing of [{ recommendedMode: 5 }, "paid"]) {
    const state = await subscriptionFrom({ active: true, state: "active", routing });
    expect(state !== undefined && !("routing" in state)).toBe(true);
  }
});

const CACHED: NanoGptSubscriptionState = {
  version: 1,
  fetched_at: "2026-11-03T00:00:00+00:00",
  active: true,
  state: "active",
  weeklyInputTokens: { used: 10, remaining: 50, limit: 60, resetAt: RESET },
};

test("a cached subscription is written as indented JSON in NanoGPT's cache folder, made for it, and reads back as it was, without a warning", async () => {
  const cache = scratch();
  const path = nanoGptSubscriptionPath(cache);
  expect(path).toBe(join(providerCacheDir(cache, "nanogpt"), "subscription.json"));
  await writeNanoGptSubscription(path, CACHED);
  expect(readFileSync(path, "utf8")).toBe(JSON.stringify(CACHED, null, 2));
  expect(existsSync(`${path}.tmp`)).toBe(false);
  const said = warnings();
  expect(await readNanoGptSubscription(path)).toEqual(CACHED);
  expect(readNanoGptSubscriptionSync(path)).toEqual(CACHED);
  expect(said()).toEqual([]);
});

test("a cache that is missing reads as none, and one that is broken, of the wrong shape or with no read time reads as none with one warning", async () => {
  const dir = scratch();
  expect(await readNanoGptSubscription(join(dir, "missing.json"))).toBeUndefined();
  expect(readNanoGptSubscriptionSync(join(dir, "missing.json"))).toBeUndefined();
  const said = warnings();
  const paths: string[] = [];
  for (const [name, body] of [
    ["broken.json", "{"],
    ["shape.json", JSON.stringify({ ...CACHED, state: "paused" })],
    ["unstamped.json", JSON.stringify({ ...CACHED, fetched_at: undefined })],
    ["undated.json", JSON.stringify({ ...CACHED, fetched_at: "soon" })],
  ] as const) {
    const path = join(dir, name);
    paths.push(path);
    writeFileSync(path, body);
    expect(await readNanoGptSubscription(path)).toBeUndefined();
  }
  expect(said()).toEqual(paths.map((path) => `NanoGPT subscription cache failed to parse — treating as missing: ${path}`));
});

test("a cache that can't be read for any other reason fails loudly", async () => {
  const dir = join(scratch(), "subscription.json");
  mkdirSync(dir);
  expect(await outcomeOf(readNanoGptSubscription(dir))).toThrow("EISDIR");
  expect(() => readNanoGptSubscriptionSync(dir)).toThrow("EISDIR");
});

test("a subscription is fresh for five minutes from when it was read, and never when it has no readable time or comes from the future", () => {
  const at = (age: number): NanoGptSubscriptionState => ({ ...CACHED, fetched_at: new Date(NOW - age).toISOString() });
  expect(nanoGptSubscriptionFresh(at(0), NOW)).toBe(true);
  expect(nanoGptSubscriptionFresh(at(5 * MINUTE - 1), NOW)).toBe(true);
  expect(nanoGptSubscriptionFresh(at(5 * MINUTE), NOW)).toBe(false);
  expect(nanoGptSubscriptionFresh(at(-1), NOW)).toBe(false);
  expect(nanoGptSubscriptionFresh({ ...CACHED, fetched_at: "soon" }, NOW)).toBe(false);
  expect(nanoGptSubscriptionFresh(undefined, NOW)).toBe(false);
});
