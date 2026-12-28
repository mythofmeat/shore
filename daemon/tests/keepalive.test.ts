import { required } from "../src/util/required.ts";

import { beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  KeepaliveService,
  NO_PINGS_DETAIL,
  buildKeepalivePing,
  cachedPrefixTokens,
  pingLandedCold,
  prefixFingerprint,
  prefixIsStale,
  promptFingerprint,
  startKeepaliveTimer,
  takesPings,
  type KeepaliveEvent,
  type KeepalivePrefix,
  type KeepaliveServiceOptions,
  type PingNowOutcome,
} from "../src/cache/keepalive.ts";
import { CacheKeepalive } from "../src/cache/schedule.ts";
import type { PlanLimitsConfig } from "../src/config/app.ts";
import { configureClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import { closeLedgers, setCallObserver } from "../src/ledger/record.ts";
import { ASIDE_CALL_TYPE } from "../src/llm/aside.ts";
import { shoreLog } from "../src/log.ts";
import { freshLedger, openLedger } from "./support/ledger_fixture.ts";
import { until } from "./support/until.ts";
import type { GenerateResponse, SidecarRequest } from "../src/llm/types.ts";

const MODEL = "claude-opus-4-6";
const OTHER_MODEL = "glm-4.6";
const CHARACTER = "aria";

const minutes = (m: number) => m * 60_000;
const hours = (h: number) => h * 3_600_000;

const INTERVAL_MS = 55 * 60_000;
const PINGS = 12;
const WINDOW_SECS = (PINGS * INTERVAL_MS) / 1000;

const T0 = Date.UTC(2026, 6, 30, 12, 0, 0);
const KEPT = { thread: "main", prompt: "as it was sent" };

function fakeClock(start = T0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function usage(read: number, write: number) {
  return {
    input_tokens: 7,
    output_tokens: 1,
    cache_read_tokens: read,
    cache_creation_tokens: write,
  };
}

function response(read: number, write: number, model = MODEL): GenerateResponse {
  return {
    content: "",
    content_blocks: [],
    finish_reason: "end_turn",
    usage: usage(read, write),
    timing: { total_ms: 120, time_to_first_token_ms: 120 },
    model,
  };
}

function prefix(overrides: Partial<KeepalivePrefix> = {}): KeepalivePrefix {
  return {
    sdk: "anthropic",
    model: MODEL,
    api_key: "sk-test",
    messages: [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ],
    system: [{ text: "You are a character.", label: "character" }],
    tools: [{ name: "read", description: "read a file", input_schema: { type: "object" } }],
    max_tokens: 4096,
    provider_options: { cache_ttl: "1h" },
    reasoning_replay: "all",
    keepalive_interval_ms: INTERVAL_MS,
    keepalive_pings: PINGS,
    context: {
      character: CHARACTER,
      call_type: "message",
      thinking_enabled: true,
      keepalive_window_secs: WINDOW_SECS,
      rid: "rid_live",
    },
    ...overrides,
  };
}

function harness(replies: Array<GenerateResponse | Error> = [], otherwise = response(2200, 0), opts: KeepaliveServiceOptions = {}) {
  const clock = fakeClock();
  const sent: SidecarRequest[] = [];
  let n = 0;
  const service = new KeepaliveService(async (req) => {
    sent.push(req);
    const reply = replies[n++] ?? otherwise;
    if (reply instanceof Error) throw reply;
    return reply;
  }, clock.now, opts);
  const events: KeepaliveEvent[] = [];
  service.onEvent((e) => events.push(e));
  return { service, sent, clock, events };
}

function armWarm(h: ReturnType<typeof harness>, over: Partial<KeepalivePrefix> = {}) {
  h.service.arm(prefix(over));
  h.service.observe(CHARACTER, over.model ?? MODEL, "message");
}

beforeEach(() => {
  setCallObserver(undefined);
  closeLedgers();
});

describe("the ping body", () => {
  test("differs from the cached request only where it is allowed to", () => {
    const cached = prefix();
    const ping = buildKeepalivePing(cached);

    expect(ping.model).toBe(cached.model);
    expect(ping.system).toEqual(cached.system);
    expect(ping.tools).toEqual(cached.tools);
    expect(ping.messages.slice(0, 2)).toEqual(cached.messages);
    expect(ping.sdk).toBe(cached.sdk);
    expect(ping.reasoning_replay).toBe(cached.reasoning_replay);

    expect(ping.max_tokens).toBe(1);
    expect(ping.messages).toHaveLength(3);
    expect(ping.messages[2]).toEqual({ role: "user", content: [{ type: "text", text: "." }] });
    expect(ping.context?.call_type).toBe("keepalive");
    expect(ping.context && "rid" in ping.context).toBe(false);
  });

  test("does not mutate the cached prefix", () => {
    const cached = prefix();
    buildKeepalivePing(cached);
    buildKeepalivePing(cached);
    expect(cached.messages).toHaveLength(2);
    expect(cached.max_tokens).toBe(4096);
    expect(cached.context?.call_type).toBe("message");
  });

  test("carries no cadence field onto the wire", () => {
    const cached = prefix();
    expect(cached.keepalive_interval_ms, "the fixture carries one to strip").toBeDefined();
    expect("keepalive_interval_ms" in buildKeepalivePing(cached)).toBe(false);
  });

  test("carries no cached size onto the wire", () => {
    expect("keepalive_cached_tokens" in buildKeepalivePing(prefix({ keepalive_cached_tokens: 4096 }))).toBe(false);
  });
});

describe("firing", () => {
  test("pings once the interval elapses, not before", async () => {
    const h = harness();
    armWarm(h);

    h.clock.advance(minutes(54));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);

    h.clock.advance(minutes(2));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);
    expect(required(h.sent[0]).max_tokens).toBe(1);
  });

  test("sends nothing while Shore is stopped, and after a stop waits for a new reply to arm it again", async () => {
    let stopped = true;
    const h = harness([], response(2200, 0), { paused: () => stopped });
    armWarm(h);
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);

    h.service.disarmAll();
    stopped = false;
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);

    armWarm(h);
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);
  });

  test("a cold ping disarms instead of retrying", async () => {
    const h = harness([response(0, 21_000)]);
    armWarm(h);

    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);

    h.clock.advance(hours(4));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);

    expect(h.events).toHaveLength(1);
    expect(required(h.events[0]).outcome).toBe("cold");
    expect(required(h.events[0]).detail).toContain("COLD");
  });

  test("read 0 with no write is a miss too", () => {
    expect(pingLandedCold(usage(0, 0), "anthropic")).toBe(true);
    expect(pingLandedCold(usage(0, 1), "anthropic")).toBe(true);
    expect(pingLandedCold(usage(2200, 200), "anthropic")).toBe(false);
  });

  test("a failed ping backs off rather than retrying every tick", async () => {
    const h = harness([new Error("connection reset")]);
    armWarm(h);

    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);

    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.sent).toHaveLength(1);

    h.clock.advance(30_000);
    await h.service.tick();
    expect(h.sent).toHaveLength(2);

    expect(required(h.events[0]).outcome).toBe("failed");
    expect(required(h.events[0]).detail).toContain("connection reset");
  });

  test("a slow ping is not started twice", async () => {
    const clock = fakeClock();
    let release: (() => void) | undefined;
    const sent: SidecarRequest[] = [];
    const service = new KeepaliveService(async (req) => {
      sent.push(req);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return response(2200, 0);
    }, clock.now);

    service.arm(prefix());
    service.observe(CHARACTER, MODEL, "message");
    clock.advance(minutes(56));

    const first = service.tick();
    await Promise.resolve();
    await service.tick();
    expect(sent).toHaveLength(1);

    required(release)();
    await first;
  });
});

describe("a ping a budget would stop", () => {
  test("is skipped rather than sent, and says which budget stopped it", async () => {
    const ledger = freshLedger();
    const db = openLedger(ledger.path);
    db.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
       VALUES (?1, ?2, 'anthropic', 'default', ?3, 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 1, 'pricing_catalog', 5.0)`,
    ).run(new Date(T0).toISOString(), CHARACTER, MODEL);
    db.close();
    const h = harness();
    const base = prefix();
    h.service.arm(prefix({
      context: {
        ...required(base.context),
        ledger: ledger.path,
        usage: { timezone: "utc", budgets: [{ name: "tiny", period: "month", cost_usd: 1, limit_action: "block", warn_fractions: [], usage_kinds: [] }] },
      },
    }));
    h.service.observe(CHARACTER, MODEL, "message");

    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.events.at(-1)?.outcome).toBe("skipped");
    expect(h.events.at(-1)?.detail).toContain("tiny");
    ledger.cleanup();
  });

  test("a long reason is cut to 160 characters", async () => {
    const ledger = freshLedger();
    const db = openLedger(ledger.path);
    db.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
       VALUES (?1, ?2, 'anthropic', 'default', ?3, 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 1, 'pricing_catalog', 5.0)`,
    ).run(new Date(T0).toISOString(), CHARACTER, MODEL);
    db.close();
    const h = harness();
    const base = prefix();
    h.service.arm(prefix({
      context: {
        ...required(base.context),
        ledger: ledger.path,
        usage: { timezone: "utc", budgets: [{ name: "b".repeat(200), period: "month", cost_usd: 1, limit_action: "block", warn_fractions: [], usage_kinds: [] }] },
      },
    }));
    h.service.observe(CHARACTER, MODEL, "message");
    h.clock.advance(minutes(56));
    await h.service.tick();
    const detail = required(h.events.at(-1)?.detail);
    expect(detail.startsWith("Cache keepalive ping skipped: ")).toBe(true);
    expect(detail.length).toBe("Cache keepalive ping skipped: ".length + 161);
    expect(detail.endsWith("…")).toBe(true);
    ledger.cleanup();
  });
});

describe("what counts as a warm", () => {

  test("says when it last warmed the thread it holds, moving on with each ping, and nothing for any other thread or once it lets go", async () => {
    const h = harness();
    expect(h.service.warmedAt(CHARACTER, "main")).toBeUndefined();
    const armed = h.clock.now();
    armWarm(h, { context: { character: CHARACTER, call_type: "message", thinking_enabled: true, thread: "side" } });
    expect([h.service.warmedAt(CHARACTER, "side"), h.service.warmedAt(CHARACTER, "main")]).toEqual([armed, undefined]);
    h.clock.advance(INTERVAL_MS);
    await h.service.tick();
    expect(h.service.warmedAt(CHARACTER, "side")).toBe(armed + INTERVAL_MS);
    h.service.disarm(CHARACTER);
    expect(h.service.warmedAt(CHARACTER, "side")).toBeUndefined();
  });

  test("a keepalive ping does not count as activity", async () => {
    const h = harness();
    armWarm(h);
    const before = required(h.service.scheduleFor(CHARACTER)).last_active_at;

    h.clock.advance(minutes(56));
    h.service.observe(CHARACTER, MODEL, "keepalive");

    expect(required(h.service.scheduleFor(CHARACTER)).last_active_at).toBe(before);
  });

  test("a wake's later rounds on the chat model are not a warm of the chat's prefix, so the ping still goes out", async () => {
    const h = harness();
    armWarm(h);
    const before = required(h.service.scheduleFor(CHARACTER));

    h.clock.advance(minutes(50));
    h.service.observe(CHARACTER, MODEL, "wake_tool_loop");
    const after = required(h.service.scheduleFor(CHARACTER));
    expect(after.last_warm_at).toBe(before.last_warm_at);
    expect(after.last_active_at).toBe(before.last_active_at);

    h.clock.advance(minutes(6));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);
  });

  test("pinging stops after the idle ceiling", async () => {
    const h = harness();
    armWarm(h);

    for (let i = 0; i < 20; i++) {
      h.clock.advance(minutes(56));
      await h.service.tick();
    }

    const sentByCeiling = h.sent.length;
    expect(sentByCeiling).toBeGreaterThan(0);
    expect(sentByCeiling).toBeLessThan(20);

    h.clock.advance(hours(24));
    await h.service.tick();
    expect(h.sent).toHaveLength(sentByCeiling);
  });

  test("a call on the chat model that isn't a reply, such as the one that names a new thread, leaves the ping where it was", async () => {
    const h = harness();
    h.service.arm(prefix());
    h.service.observe(CHARACTER, MODEL, "message", prefixFingerprint(prefix()), usage(0, 2200), prefix());
    const due = h.service.nextPingAt(CHARACTER);
    h.clock.advance(minutes(1));
    const naming = prefix({ system: [], messages: [{ role: "user", content: [{ type: "text", text: "Name this thread." }] }] });
    h.service.observe(CHARACTER, MODEL, ASIDE_CALL_TYPE, prefixFingerprint(naming), usage(0, 0), naming);
    expect(h.service.nextPingAt(CHARACTER)).toBe(due);
    h.clock.advance(minutes(55));
    await h.service.tick();
    expect(h.events.map((event) => event.outcome)).toEqual(["sent"]);
  });

  test("a compaction on the chat model does not hand out a fresh ping allowance", async () => {
    const h = harness();
    h.service.arm(prefix({ keepalive_pings: 1 }));
    h.service.observe(CHARACTER, MODEL, "message");
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);

    h.service.observe(CHARACTER, MODEL, "compaction");
    for (let i = 0; i < 4; i++) {
      h.clock.advance(minutes(56));
      await h.service.tick();
    }
    expect(h.sent).toHaveLength(1);

    h.service.observe(CHARACTER, MODEL, "tool_loop");
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(2);
  });
});

describe("arming and disarming", () => {
  test("keepalive off disarms rather than leaving the old cadence", async () => {
    const h = harness();
    armWarm(h);
    const off = prefix();
    delete off.keepalive_interval_ms;
    h.service.arm(off);

    h.clock.advance(hours(4));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);
  });

  test("a model switch pauses until the new prefix is warmed", async () => {
    const h = harness();
    armWarm(h);
    h.service.arm(prefix({ model: OTHER_MODEL }));

    h.clock.advance(hours(2));
    await h.service.tick();
    expect(h.sent).toHaveLength(0);

    h.service.observe(CHARACTER, OTHER_MODEL, "message");
    h.clock.advance(minutes(56));
    await h.service.tick();
    expect(h.sent).toHaveLength(1);
    expect(required(h.sent[0]).model).toBe(OTHER_MODEL);
  });
});

describe("only the selected chat model is kept warm", () => {
  function switchTo(h: ReturnType<typeof harness>, model: string) {
    h.service.disarm(CHARACTER);
    h.service.arm(prefix({ model }));
  }

  test("switching away stops the old model's pings before any message", async () => {
    const h = harness();
    armWarm(h);

    h.clock.advance(minutes(10));
    switchTo(h, OTHER_MODEL);
    for (let i = 0; i < 6; i += 1) {
      h.clock.advance(INTERVAL_MS);
      await h.service.tick();
    }

    expect(h.sent).toHaveLength(0);
  });

  test("switching back without a message does not resume the old model's pings", async () => {
    const h = harness();
    armWarm(h);

    h.clock.advance(minutes(10));
    switchTo(h, OTHER_MODEL);
    h.clock.advance(minutes(10));
    switchTo(h, MODEL);
    h.clock.advance(hours(3));
    await h.service.tick();

    expect(h.sent).toHaveLength(0);
  });

  test("the first message on the new model arms it, and only it", async () => {
    const h = harness();
    armWarm(h);

    h.clock.advance(minutes(10));
    switchTo(h, OTHER_MODEL);
    h.clock.advance(minutes(10));
    h.service.observe(CHARACTER, OTHER_MODEL, "message");
    h.service.arm(prefix({ model: OTHER_MODEL }), true);
    h.clock.advance(INTERVAL_MS);
    await h.service.tick();

    expect(h.sent.map((req) => req.model)).toEqual([OTHER_MODEL]);
  });
});

function rhia(): KeepalivePrefix {
  return prefix({
    provider_key: "anthropic",
    model: "claude-opus-5",
    keepalive_interval_ms: 1000,
    keepalive_pings: 100,
    context: { character: "Rhia", call_type: "message", thinking_enabled: false },
  });
}

describe("a ping that would miss is not sent", () => {
  function movedPrefix(): KeepalivePrefix {
    const moved = rhia();
    moved.messages = [
      ...moved.messages,
      { role: "assistant", content: [{ type: "text", text: "the first half of a reply" }] },
    ];
    return moved;
  }

  test("a prefix left behind by a reply that failed partway is skipped, not paid for", async () => {
    const h = harness([], response(0, 12_000, "claude-opus-5"));
    h.service.arm(rhia(), true);
    h.clock.advance(1);
    h.service.observe(
      "Rhia",
      "claude-opus-5",
      "tool_loop",
      prefixFingerprint(movedPrefix()),
    );

    h.clock.advance(10_000);
    await h.service.tick();

    expect(h.sent.length).toBe(0);
    expect(h.events.map((e) => e.outcome)).toEqual(["skipped"]);
    expect(h.events[0]?.detail).toContain("already superseded");
  });
});

describe("two misses in a row halt that model", () => {

  test("one miss alone does not halt", async () => {
    const h = harness([], response(0, 14_144, "claude-opus-5"));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();

    expect(h.events.map((e) => e.outcome)).toEqual(["cold"]);
    expect(h.service.halted).toBeUndefined();
  });

  test("a second miss with nothing between stops that model's keepalives", async () => {
    const h = harness([], response(0, 14_144, "claude-opus-5"));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();

    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();

    expect(h.service.halted?.character).toBe("Rhia");
    expect(h.service.halted?.model).toBe("anthropic:claude-opus-5");
    expect(h.service.halted?.reason).toContain("two keepalive pings in a row missed");
    expect(h.events.at(-1)?.outcome).toBe("halted");
  });

  test("once halted it sends nothing more on that model", async () => {
    const h = harness([], response(0, 14_144, "claude-opus-5"));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    const sentWhenHalted = h.sent.length;

    for (let i = 0; i < 5; i += 1) {
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
    }
    expect(h.sent.length).toBe(sentWhenHalted);
  });

  test("a real call on a halted model cannot schedule another ping before it is re-armed", async () => {
    const h = harness([], response(0, 14_144, "claude-opus-5"));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    const sentWhenHalted = h.sent.length;

    h.service.observe("Rhia", "claude-opus-5", "message", prefixFingerprint(rhia()), usage(0, 0));
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.sent.length).toBe(sentWhenHalted);
  });

  test("a miss on one model does not count toward the next model's halt", async () => {
    const h = harness([], response(0, 14_144, "claude-opus-5"));
    const other: KeepalivePrefix = { ...rhia(), model: "claude-sonnet-5" };
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();

    h.service.arm(other, true);
    h.clock.advance(10_000);
    await h.service.tick();

    expect(h.events.map((e) => e.outcome)).toEqual(["cold", "cold"]);
    expect(h.service.haltFor(other)).toBeUndefined();
    expect(h.service.haltFor(rhia())).toBeUndefined();
  });
});

describe("a provider that never reports cache writes", () => {

  test("a model whose pings never read halts itself, not the models that work", async () => {
    const events: KeepaliveEvent[] = [];
    let at = 0;
    const sent: string[] = [];
    const service = new KeepaliveService(async (req) => {
      sent.push(req.model);
      return response(req.model === "kimi-k3" ? 0 : 12_000, 0, req.model);
    }, () => at);
    service.onEvent((e) => events.push(e));
    const working: KeepalivePrefix = { ...rhia(), context: { character: "Ada", call_type: "message", thinking_enabled: false } };

    for (let i = 0; i < 3; i += 1) {
      service.arm({ ...rhia(), sdk: "moonshot", provider_key: "moonshotai", model: "kimi-k3" }, true);
      service.arm(working, true);
      at += 10_000;
      await service.tick();
    }

    expect(service.halted?.model).toBe("moonshotai:kimi-k3");
    expect(service.haltFor(working)).toBeUndefined();
    expect(sent.filter((model) => model === "kimi-k3")).toHaveLength(2);
    expect(sent.filter((model) => model === "claude-opus-5")).toHaveLength(3);
  });
});

const START = minutes(1000);
const ENOUGH_PINGS = 12;

describe("the cadence a turn arms", () => {
  test("off interval never pings", () => {
    const ka = new CacheKeepalive(ENOUGH_PINGS);
    ka.onCacheWarmed(MODEL, START);
    expect(ka.tick(START + hours(2))).toBe("none");
    ka.setInterval(undefined, MODEL, START);
    expect(ka.tick(START + hours(2))).toBe("none");
  });
});

describe("the ping count", () => {
  test("each successful ping spends one, and a spent count stops the schedule", () => {
    const ka = new CacheKeepalive(2);
    ka.setInterval(minutes(55), MODEL, START);
    ka.onCacheWarmed(MODEL, START);

    expect(ka.tick(START + minutes(55))).toBe("ping");
    ka.onPingSucceeded(START + minutes(55));
    expect(ka.tick(START + minutes(110))).toBe("ping");
    ka.onPingSucceeded(START + minutes(110));
    expect(ka.tick(START + minutes(165))).toBe("none");
    expect(ka.tick(START + minutes(166))).toBe("none");
  });

  test("the last allowed ping leaves no next ping scheduled", () => {
    const ka = new CacheKeepalive(1);
    ka.setInterval(minutes(55), MODEL, START);
    ka.onCacheWarmed(MODEL, START);
    ka.onPingSucceeded(START + minutes(55));
    expect(ka.nextPingAt).toBeUndefined();

    const restored = new CacheKeepalive(1);
    expect(restored.restore(required(ka.snapshot()), START + minutes(60))).toBe(true);
    expect(restored.nextPingAt).toBeUndefined();
  });

  test("real activity gives the count back and resumes", () => {
    const ka = new CacheKeepalive(1);
    ka.setInterval(minutes(55), MODEL, START);
    ka.onCacheWarmed(MODEL, START);
    expect(ka.tick(START + minutes(55))).toBe("ping");
    ka.onPingSucceeded(START + minutes(55));
    expect(ka.tick(START + minutes(110))).toBe("none");

    ka.onCacheWarmed(MODEL, START + minutes(115));
    ka.onPrefixWarmed(START + minutes(115));
    expect(ka.tick(START + minutes(120))).toBe("none");
    expect(ka.tick(START + minutes(170))).toBe("ping");
  });
});

describe("the keepalive schedule", () => {
  const MIN = 60_000;
  const armed = (interval = 55 * MIN, maxPings = 10): CacheKeepalive => {
    const schedule = new CacheKeepalive(maxPings);
    schedule.setInterval(interval, "chat.m", 0);
    schedule.onCacheWarmed("chat.m", 0);
    return schedule;
  };

  test("a failed ping retries after 30 s, doubling each time up to 15 minutes, and a success starts over", () => {
    const schedule = armed();
    const delays: number[] = [];
    let now = 1000;
    for (let failure = 0; failure < 7; failure += 1) {
      schedule.onPingFailed(now);
      delays.push((schedule.nextPingAt ?? 0) - now);
      now += 1000;
    }
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    schedule.onPingSucceeded(now);
    schedule.onPingFailed(now + 1000);
    expect((schedule.nextPingAt ?? 0) - (now + 1000)).toBe(30_000);
  });

  test("a failed ping gives up once the warm it was keeping is past the interval plus five minutes", () => {
    const schedule = armed(10 * MIN);
    schedule.onPingFailed(15 * MIN - 1);
    expect(schedule.nextPingAt).toBe(15 * MIN - 1 + 30_000);
    const epoch = schedule.epoch;
    schedule.onPingFailed(15 * MIN);
    expect(schedule.nextPingAt).toBeUndefined();
    expect(schedule.epoch).toBe(epoch + 1);
    expect(schedule.snapshot()).toBeUndefined();

    const never = new CacheKeepalive(10);
    never.setInterval(10 * MIN, "chat.m", 0);
    never.onPingFailed(0);
    expect(never.nextPingAt).toBeUndefined();
    const unarmed = new CacheKeepalive(10);
    unarmed.onCacheWarmed("chat.m", 0);
    unarmed.onPingFailed(1);
    expect(unarmed.nextPingAt).toBeUndefined();
  });

  test("setting the same interval again leaves the next ping where it was; a new one reschedules from the last activity", () => {
    const schedule = armed(10 * MIN);
    schedule.onPingSucceeded(4 * MIN);
    expect(schedule.nextPingAt).toBe(14 * MIN);
    schedule.setInterval(10 * MIN, "chat.m", 5 * MIN);
    expect(schedule.nextPingAt).toBe(14 * MIN);
    schedule.setInterval(20 * MIN, "chat.m", 5 * MIN);
    expect(schedule.nextPingAt).toBe(20 * MIN);
    schedule.setInterval(undefined, "chat.m", 6 * MIN);
    expect(schedule.nextPingAt).toBeUndefined();
    expect(schedule.tick(60 * MIN)).toBe("none");

    const fresh = new CacheKeepalive(10);
    fresh.setInterval(10 * MIN, "chat.m", 0);
    expect(fresh.nextPingAt).toBeUndefined();
  });

  test("a new model or prompt identity starts over, and leaving the identity out changes nothing", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(10 * MIN, "chat.m", 0, "key-a");
    schedule.onCacheWarmed("chat.m", 0);
    const epoch = schedule.epoch;
    schedule.setInterval(10 * MIN, "chat.m", 1, undefined);
    expect(schedule.epoch).toBe(epoch);
    expect(schedule.nextPingAt).toBe(10 * MIN);
    schedule.setInterval(10 * MIN, "chat.m", 2, "key-b");
    expect(schedule.epoch).toBe(epoch + 1);
    expect(schedule.nextPingAt).toBeUndefined();
    expect(schedule.snapshot()).toBeUndefined();
  });

  test("a warm of another model is ignored, and a new reply resets the pings and starts a new epoch", () => {
    const schedule = armed(10 * MIN, 2);
    const epoch = schedule.epoch;
    schedule.onCacheWarmed("chat.other", 5 * MIN);
    expect(schedule.nextPingAt).toBe(10 * MIN);
    expect(schedule.epoch).toBe(epoch);
    schedule.onPingSucceeded(10 * MIN);
    expect(schedule.pingsSent).toBe(1);
    schedule.onCacheWarmed("chat.m", 13 * MIN);
    expect(schedule.pingsSent).toBe(0);
    expect(schedule.epoch).toBe(epoch + 1);
    expect(schedule.nextPingAt).toBe(20 * MIN);
  });

  test("invalidating forgets the warm, the failures and the pings, and opens a new epoch", () => {
    const schedule = armed(10 * MIN, 5);
    schedule.onPingSucceeded(10 * MIN);
    schedule.onPingFailed(12 * MIN);
    const epoch = schedule.epoch;
    schedule.onCacheInvalidated();
    expect(schedule.epoch).toBe(epoch + 1);
    expect(schedule.pingsSent).toBe(0);
    expect(schedule.nextPingAt).toBeUndefined();
    expect(schedule.snapshot()).toBeUndefined();
    schedule.onCacheWarmed("chat.m", 20 * MIN);
    schedule.onPingFailed(21 * MIN);
    expect((schedule.nextPingAt ?? 0) - 21 * MIN).toBe(30_000);
  });

  test("the ping allowance is checked when a ping is due, so lowering it stops the next one", () => {
    const schedule = armed(10 * MIN, 3);
    schedule.onPingSucceeded(10 * MIN);
    expect(schedule.tick(20 * MIN)).toBe("ping");
    schedule.setMaxPings(1);
    expect(schedule.tick(20 * MIN)).toBe("none");
    expect(schedule.nextPingAt).toBeUndefined();
    const exact = armed(10 * MIN, 2);
    exact.onPingSucceeded(10 * MIN);
    expect(exact.tick(20 * MIN)).toBe("ping");
  });
});

describe("keepalive edges", () => {
  const OPUS = "claude-opus-5";
  const named = (character: string, over: Partial<KeepalivePrefix> = {}): KeepalivePrefix => ({ ...rhia(), ...over, context: { character, call_type: "message", thinking_enabled: false } });

  test("a prefix is stale only when both fingerprints are known and differ", () => {
    expect(prefixIsStale({ armedFingerprint: undefined, lastCallFingerprint: "b" })).toBe(false);
    expect(prefixIsStale({ armedFingerprint: "a", lastCallFingerprint: undefined })).toBe(false);
    expect(prefixIsStale({ armedFingerprint: "a", lastCallFingerprint: "a" })).toBe(false);
    expect(prefixIsStale({ armedFingerprint: "a", lastCallFingerprint: "b" })).toBe(true);
  });

  test("a ping keeps the cached request's window unless its labels name another", () => {
    expect(buildKeepalivePing(prefix()).context?.keepalive_window_secs).toBe(WINDOW_SECS);
    expect(buildKeepalivePing(prefix(), { windowSecs: 99 }).context?.keepalive_window_secs).toBe(99);
  });

  test("a halt gives its evidence and clears the schedule of everyone pinging that model, but no one else's", async () => {
    let at = T0;
    const events: KeepaliveEvent[] = [];
    const service = new KeepaliveService(async (req) => response(req.model === OPUS ? 0 : 12_000, req.model === OPUS ? 14_144 : 0, req.model), () => at);
    service.onEvent((e) => events.push(e));
    service.arm(named("Bea", { keepalive_interval_ms: 60_000 }), true);
    service.arm(named("Cy", { model: "claude-sonnet-5", keepalive_interval_ms: 60_000 }), true);
    for (let i = 0; i < 2; i += 1) {
      service.arm(rhia(), true);
      at += 10_000;
      await service.tick();
    }
    const reason = "two keepalive pings in a row missed with nothing in between. Neither read any cached tokens on anthropic; the latest wrote 14144 tokens. " +
      "There is no evidence that the prefix is being reused, so every further ping would pay full price for nothing. Keepalives for anthropic:claude-opus-5 " +
      "are stopped for the life of this daemon; nothing resumes them, because nothing that causes this is fixable at runtime";
    expect(service.halted?.reason).toBe(reason);
    expect(events.at(-1)).toEqual({ character: "Rhia", outcome: "halted", detail: `Cache keepalive HALTED: ${reason}`, at });
    expect(service.nextPingAt("Bea")).toBeUndefined();
    expect(service.nextPingAt("Cy")).toBe(T0 + 60_000);
  });

  test("a prefix with no character arms nothing", async () => {
    const h = harness();
    const nameless: KeepalivePrefix = rhia();
    delete (nameless.context as { character?: string }).character;
    h.service.arm(nameless, true);
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.sent).toHaveLength(0);
  });

  test("re-arming forgets the last call's prefix, so the next ping goes out", async () => {
    const h = harness();
    h.service.arm(rhia(), true);
    h.service.observe("Rhia", OPUS, "message", "a different prefix");
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.events.map((e) => e.outcome)).toEqual(["sent"]);
  });

  test("a call on another model is not this prefix's last call, so it doesn't make the ping stale", async () => {
    const h = harness();
    h.service.arm(rhia(), true);
    h.service.observe("Rhia", "claude-sonnet-5", "message", "a different prefix");
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.events.map((e) => e.outcome)).toEqual(["sent"]);
  });

  test("a call on another model, or through another provider, says nothing about this prefix", async () => {
    const h = harness();
    h.service.arm(rhia(), true);
    h.service.observe("Rhia", OPUS, "message");
    const activeAt = h.clock.now();
    h.clock.advance(500);
    h.service.observe("Rhia", "claude-sonnet-5", "message", "a different prefix");
    h.service.observe("Rhia", OPUS, "message", undefined, undefined, { sdk: "openai", model: OPUS, provider_key: "elsewhere" });
    expect(h.service.scheduleFor("Rhia")?.last_active_at).toBe(activeAt);
    h.service.observe("Rhia", OPUS, "message", undefined, undefined, { sdk: "anthropic", model: OPUS, provider_key: "anthropic" });
    expect(h.service.scheduleFor("Rhia")?.last_active_at).toBe(h.clock.now());
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.events.map((e) => e.outcome)).toEqual(["sent"]);
  });

  test("a real call that read from the missed model forgives the miss; one that read nothing does not", async () => {
    for (const [read, halts] of [[1, false], [0, true]] as const) {
      const h = harness([], response(0, 14_144, OPUS));
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
      h.service.observe("Rhia", OPUS, "message", undefined, usage(read, 0));
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
      expect(h.service.halted !== undefined, `a real call reading ${String(read)}`).toBe(halts);
    }
  });

  test("a wake that refreshed the prefix moves the next ping without counting as activity", async () => {
    const h = harness();
    h.service.arm({ ...rhia(), keepalive_interval_ms: 60_000, keepalive_cached_tokens: 1000 }, true);
    h.service.observe("Rhia", OPUS, "message");
    const armedAt = h.clock.now();
    h.clock.advance(30_000);
    h.service.observe("Rhia", OPUS, "wake", undefined, usage(1000, 0), { sdk: "anthropic", model: OPUS, provider_key: "anthropic" });
    expect(h.service.nextPingAt("Rhia")).toBe(h.clock.now() + 60_000);
    expect(h.service.scheduleFor("Rhia")?.last_active_at).toBe(armedAt);
  });

  test("a wake that read something else leaves the next ping where it was: another model, another thread, the Claude subscription, or less than the prefix", () => {
    const context = { character: "Rhia", call_type: "wake", thinking_enabled: false };
    const elsewhere: [number, Parameters<KeepaliveService["observe"]>[5]][] = [
      [1000, { sdk: "anthropic", model: "claude-haiku-5", provider_key: "anthropic" }],
      [1000, { sdk: "anthropic", model: OPUS, provider_key: "anthropic", context: { ...context, thread: "ring" } }],
      [1000, { sdk: "claude_agent", model: OPUS, provider_key: "anthropic" }],
      [999, { sdk: "anthropic", model: OPUS, provider_key: "anthropic" }],
    ];
    for (const [read, identity] of elsewhere) {
      const h = harness();
      h.service.arm({ ...rhia(), keepalive_interval_ms: 60_000, keepalive_cached_tokens: 1000 }, true);
      h.service.observe("Rhia", OPUS, "message");
      const due = h.service.nextPingAt("Rhia");
      h.clock.advance(30_000);
      h.service.observe("Rhia", OPUS, "wake", undefined, usage(read, 0), identity);
      expect([due, h.service.nextPingAt("Rhia")], JSON.stringify(identity)).toEqual([h.clock.now() + 30_000, due]);
    }
  });

  test("a schedule restored for a halted model is cleared when it comes due, without a ping", async () => {
    let at = T0;
    const sent: string[] = [];
    const service = new KeepaliveService(async (req) => {
      sent.push(req.context?.character ?? "");
      return response(0, 14_144, OPUS);
    }, () => at);
    for (let i = 0; i < 2; i += 1) {
      service.arm(rhia(), true);
      at += 10_000;
      await service.tick();
    }
    service.arm(named("Bea"), true);
    expect(service.restore("Bea", { ...KEPT, model: OPUS, interval: 60_000, last_warm_at: at, last_active_at: at })).toBe(true);
    at += 61_000;
    await service.tick();
    expect(sent.filter((character) => character === "Bea")).toEqual([]);
    expect(service.nextPingAt("Bea")).toBeUndefined();
  });

  test("a ping that lands after its schedule was reset changes nothing and says nothing", async () => {
    for (const fails of [false, true]) {
      let at = T0;
      const events: KeepaliveEvent[] = [];
      let sending!: () => void;
      const sent = new Promise<void>((resolve) => { sending = resolve; });
      let land!: () => void;
      const landed = new Promise<void>((resolve) => { land = resolve; });
      const service = new KeepaliveService(async () => {
        sending();
        await landed;
        if (fails) throw new Error("provider unavailable");
        return response(2200, 0, OPUS);
      }, () => at);
      service.onEvent((e) => events.push(e));
      service.arm(rhia(), true);
      at += 10_000;
      const ticking = service.tick();
      await sent;
      service.disarm("Rhia");
      land();
      await ticking;
      expect(events, fails ? "a failure" : "a success").toEqual([]);
      expect(service.nextPingAt("Rhia")).toBeUndefined();
    }
  });

  test("each outcome says exactly what happened", async () => {
    const said = async (reply: GenerateResponse | Error): Promise<KeepaliveEvent[]> => {
      const h = harness([reply]);
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
      return h.events;
    };
    const at = T0 + 10_000;
    expect(await said(response(2200, 0, OPUS))).toEqual([{ character: "Rhia", outcome: "sent", detail: "Cache refresh ping (cache_read: 2200, input: 7)", at }]);
    expect(await said(response(2200, 1500, OPUS))).toEqual([{ character: "Rhia", outcome: "rewrote", detail: "Cache refresh ping rewrote the prefix — it had moved under the ping (cache_read: 2200, cache_write: 1500); the entry it just wrote is what the next ping reads", at }]);
    expect(await said(response(0, 0, OPUS))).toEqual([{ character: "Rhia", outcome: "cold", detail: "Cache refresh ping (COLD — read nothing, disarmed; cache_read: 0, input: 7)", at }]);
    expect(await said(response(0, 1, OPUS))).toEqual([{ character: "Rhia", outcome: "cold", detail: "Cache refresh ping (COLD — wrote cache, disarmed; cache_read: 0, input: 7)", at }]);
    const long = "x".repeat(200);
    expect(await said(new Error(long))).toEqual([{ character: "Rhia", outcome: "failed", detail: `Cache keepalive ping failed: Error: ${"x".repeat(153)}…`, at }]);
  });

  test("a rewrite, like any landed ping, schedules the next one a full interval on", async () => {
    const h = harness([response(2200, 1500, OPUS)]);
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.service.nextPingAt("Rhia")).toBe(h.clock.now() + 1000);
  });

  test("a warm ping between two misses means the second is not a second in a row", async () => {
    const h = harness([response(0, 14_144, OPUS), response(2200, 0, OPUS), response(0, 14_144, OPUS)]);
    for (let i = 0; i < 3; i += 1) {
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
    }
    expect(h.events.map((e) => e.outcome)).toEqual(["cold", "sent", "cold"]);
    expect(h.service.halted).toBeUndefined();
  });

  test("a failed ping is reported by its event alone, with nothing logged as an error", async () => {
    const h = harness([new Error("provider unavailable")]);
    armWarm(h);
    h.clock.advance(minutes(56));
    const errors = spyOn(console, "error").mockImplementation(() => {});
    let logged: string[];
    try {
      await h.service.tick();
    } finally {
      logged = errors.mock.calls.map((call) => call.map((part: unknown) => String(part)).join(" "));
      errors.mockRestore();
    }
    expect(h.events.map((e) => e.outcome)).toEqual(["failed"]);
    expect(logged).toEqual([]);
  });

  test("a sent or failed ping is written to the ledger as a keepalive, with its attempt settled", async () => {
    for (const reply of [response(2200, 0, MODEL), new Error("provider unavailable")]) {
      const ledger = freshLedger();
      const h = harness([reply]);
      const base = prefix();
      h.service.arm(prefix({ context: { ...required(base.context), ledger: ledger.path } }));
      h.service.observe(CHARACTER, MODEL, "message");
      h.clock.advance(minutes(56));
      await h.service.tick();
      const db = openLedger(ledger.path, { readonly: true });
      try {
        expect(db.query("SELECT call_type, finish_reason FROM calls").all()).toEqual([{ call_type: "keepalive", finish_reason: reply instanceof Error ? "error" : "end_turn" }]);
        expect(db.query("SELECT call_type, status FROM call_attempts").all()).toEqual([{ call_type: "keepalive", status: reply instanceof Error ? "error" : "completed" }]);
      } finally {
        db.close();
        ledger.cleanup();
      }
    }
  });
});

describe("a ping's cost", () => {
  const OPENROUTER_CATALOG = "https://openrouter.ai/api/v1/models";
  const OPUS_4_6 = { id: "anthropic/claude-opus-4.6", pricing: { prompt: "0.000005", completion: "0.000025", input_cache_read: "0.0000005", input_cache_write: "0.00000625" } };

  test("is recorded from the price list even when the list arrives after the reply, for a sent or a failed ping, on schedule or on demand", async () => {
    for (const reply of [response(2200, 0, MODEL), new Error("provider unavailable")]) {
      for (const how of ["tick", "now"] as const) {
        const ledger = freshLedger();
        const catalog = Promise.withResolvers<Response>();
        const fetched: string[] = [];
        const realFetch = globalThis.fetch;
        const fetching = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : input.toString();
          fetched.push(url);
          return url === OPENROUTER_CATALOG ? await catalog.promise : await realFetch(input, init);
        }) as typeof fetch);
        try {
          const h = harness([reply]);
          const base = prefix();
          h.service.arm(prefix({ context: { ...required(base.context), ledger: ledger.path } }));
          h.service.observe(CHARACTER, MODEL, "message");
          h.clock.advance(minutes(56));
          const pinging = how === "tick" ? h.service.tick() : h.service.pingNow(CHARACTER);
          await until(() => h.sent.length === 1 && fetched.includes(OPENROUTER_CATALOG), "the ping and the price list request");
          catalog.resolve(Response.json({ data: [OPUS_4_6] }));
          await pinging;
          const db = openLedger(ledger.path, { readonly: true });
          try {
            const label = `${how}, ${reply instanceof Error ? "failed" : "sent"}`;
            const [row, ...others] = db.query("SELECT total_cost FROM calls WHERE call_type = 'keepalive'").all() as { total_cost: number | null }[];
            expect(others, label).toEqual([]);
            if (reply instanceof Error) expect(row?.total_cost, label).toBe(0);
            else expect(row?.total_cost, label).toBeGreaterThan(0);
          } finally {
            db.close();
          }
        } finally {
          fetching.mockRestore();
          closeLedgers();
          ledger.cleanup();
        }
      }
    }
  });
});

describe("a schedule restored after a restart", () => {
  const side = (over: Partial<KeepalivePrefix> = {}): KeepalivePrefix => prefix({ context: { character: CHARACTER, call_type: "message", thinking_enabled: false, thread: "side" }, ...over });

  function restarted(rebuild: (service: KeepaliveService) => void): ReturnType<typeof harness> & { asked: [string, string][] } {
    const before = harness();
    before.service.arm(side(), true);
    before.service.observe(CHARACTER, MODEL, "message");
    const saved = required(before.service.scheduleFor(CHARACTER));
    expect(saved).toMatchObject({ thread: "side", prompt: promptFingerprint(side()) });
    const asked: [string, string][] = [];
    const h: ReturnType<typeof harness> = harness([], response(2200, 0), {
      rebuild: async (character, thread) => {
        asked.push([character, thread]);
        rebuild(h.service);
      },
    });
    expect(h.service.restore(CHARACTER, saved)).toBe(true);
    return { ...h, asked };
  }

  test("is for the thread it was, and its ping is sent when due with that thread's request, rebuilt only then", async () => {
    const h = restarted((service) => { service.arm(side({ messages: [{ role: "user", content: [{ type: "text", text: "the thread as it is on disk" }] }] })); });
    expect([h.service.warmThread(CHARACTER), h.service.warmedAt(CHARACTER, "side"), h.service.nextPingAt(CHARACTER)]).toEqual(["side", T0, T0 + INTERVAL_MS]);
    await h.service.tick();
    expect(h.asked).toEqual([]);
    for (const pings of [1, 2]) {
      h.clock.advance(INTERVAL_MS);
      await h.service.tick();
      expect([h.asked, h.sent.length]).toEqual([[[CHARACTER, "side"]], pings]);
    }
    expect(h.sent[0]).toMatchObject({ context: { call_type: "keepalive", thread: "side" }, messages: [{ content: [{ text: "the thread as it is on disk" }] }, { content: [{ text: "." }] }] });
    expect(h.service.scheduleFor(CHARACTER)).toMatchObject({ thread: "side", pings_sent: 2, last_active_at: T0 });
  });

  test("sends no ping when the prompt or the tools have changed since, or the thread can't be sent as it is", async () => {
    const log = spyOn(shoreLog, "info");
    try {
      const changes: [string, (service: KeepaliveService) => void, number][] = [
        ["prompt", (service) => { service.arm(side({ system: [{ text: "You are someone else.", label: "character" }] })); }, 1],
        ["tools", (service) => { service.arm(side({ tools: [] })); }, 1],
        ["disarmed", (service) => { service.disarm(CHARACTER); }, 0],
      ];
      for (const [change, rebuild, said] of changes) {
        log.mockClear();
        const h = restarted(rebuild);
        h.clock.advance(INTERVAL_MS);
        await h.service.tick();
        expect([h.asked.length, h.sent, h.events, h.service.nextPingAt(CHARACTER)], change).toEqual([1, [], [], undefined]);
        expect(log.mock.calls.flat(), change).toEqual(Array.from({ length: said }, () => `shore: no keepalive ping for ${CHARACTER} until the next reply, because the prompt or tools have changed since the last one`));
      }
    } finally {
      log.mockRestore();
    }
  });

  test("keeps to the schedule of a reply that ended while the request was being rebuilt, though the prompt changed with it", async () => {
    const h = restarted((service) => {
      service.observe(CHARACTER, MODEL, "message");
      service.arm(side({ system: [] }), true);
    });
    h.clock.advance(INTERVAL_MS);
    await h.service.tick();
    expect([h.sent, h.service.nextPingAt(CHARACTER)]).toEqual([[], T0 + 2 * INTERVAL_MS]);
  });

  test("tries again later when its request can't be rebuilt, and logs why", async () => {
    const log = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const h = restarted(() => { throw new Error("the config is broken"); });
      h.clock.advance(INTERVAL_MS);
      await h.service.tick();
      expect(h.sent).toEqual([]);
      expect(h.events).toEqual([{ character: CHARACTER, outcome: "skipped", detail: "Cache keepalive ping skipped: no cached request", at: T0 + INTERVAL_MS }]);
      expect(h.service.nextPingAt(CHARACTER)).toBe(T0 + INTERVAL_MS + 30_000);
      expect(log.mock.calls).toEqual([[`shore: could not rebuild the cached request for ${CHARACTER}: Error: the config is broken`]]);
    } finally {
      log.mockRestore();
    }
  });

  test("is refused while Shore is stopped, and lets go of its thread when it is dropped", () => {
    const saved = { ...KEPT, model: MODEL, interval: INTERVAL_MS, last_warm_at: T0, last_active_at: T0 };
    const stopped = harness([], response(2200, 0), { paused: () => true });
    expect([stopped.service.restore(CHARACTER, saved), stopped.service.nextPingAt(CHARACTER), stopped.service.warmThread(CHARACTER)]).toEqual([false, undefined, undefined]);
    const h = harness();
    expect([h.service.restore(CHARACTER, { ...saved, last_warm_at: T0 - INTERVAL_MS }), h.service.warmThread(CHARACTER)]).toEqual([false, undefined]);
    expect([h.service.restore(CHARACTER, saved), h.service.warmThread(CHARACTER)]).toEqual([true, "main"]);
    h.service.disarm(CHARACTER);
    expect([h.service.warmThread(CHARACTER), h.service.scheduleFor(CHARACTER)]).toEqual([undefined, undefined]);
  });

  test("there is none to save while a reply is written after the last one was dropped, until the reply ends", () => {
    const h = harness();
    armWarm(h);
    h.service.disarm(CHARACTER);
    h.service.observe(CHARACTER, MODEL, "message");
    expect([h.service.nextPingAt(CHARACTER), h.service.scheduleFor(CHARACTER)]).toEqual([T0 + INTERVAL_MS, undefined]);
    h.service.arm(side(), true);
    expect(h.service.scheduleFor(CHARACTER)).toMatchObject({ thread: "side", last_warm_at: T0 });
  });

  test("a ping that waited while its schedule was dropped or moved on is not sent, and nothing is rebuilt or said", async () => {
    const warned = spyOn(shoreLog, "warn");
    try {
      const saved = { ...KEPT, model: MODEL, interval: INTERVAL_MS, last_warm_at: T0, last_active_at: T0 };
      const meanwhile: ((service: KeepaliveService) => void)[] = [
        (service) => { service.disarm(CHARACTER); },
        (service) => { service.arm(prefix(), true); service.observe(CHARACTER, MODEL, "message"); },
      ];
      for (const change of meanwhile) {
        const rebuilt: string[] = [];
        const h: ReturnType<typeof harness> = harness([], response(2200, 0), {
          runActivity: async (run) => { change(h.service); return await run(); },
          rebuild: async (character) => { rebuilt.push(character); },
        });
        h.service.restore(CHARACTER, saved);
        h.clock.advance(INTERVAL_MS);
        await h.service.tick();
        expect([rebuilt, h.sent, h.events]).toEqual([[], [], []]);
      }
      expect(warned.mock.calls).toEqual([]);
    } finally {
      warned.mockRestore();
    }
  });
});

describe("a schedule's snapshot", () => {
  const MIN = 60_000;
  const snapshot = { model: "chat.m", identity: "key-a", interval: 10 * MIN, last_warm_at: 2 * MIN, last_active_at: MIN, pings_sent: 1, max_pings: 3 };

  test("restores what it saved, and the next ping is due an interval after the last warm", () => {
    const schedule = new CacheKeepalive(10);
    expect(schedule.restore(snapshot, 5 * MIN)).toBe(true);
    expect(schedule.snapshot()).toStrictEqual(snapshot);
    expect([schedule.nextPingAt, schedule.interval, schedule.maxPings, schedule.pingsSent]).toEqual([12 * MIN, 10 * MIN, 3, 1]);
    const { identity: _identity, max_pings: _max, pings_sent: _sent, ...bare } = snapshot;
    const plain = new CacheKeepalive(7);
    expect(plain.restore(bare, 5 * MIN)).toBe(true);
    expect(plain.snapshot()).toStrictEqual({ ...bare, pings_sent: 0, max_pings: 7 });
    expect(plain.maxPings).toBe(7);
  });

  test("is refused once its warm is a whole interval old, and leaves the schedule as it was", () => {
    const schedule = new CacheKeepalive(10);
    expect(schedule.restore(snapshot, 12 * MIN)).toBe(false);
    expect([schedule.nextPingAt, schedule.snapshot(), schedule.maxPings]).toEqual([undefined, undefined, 10]);
  });

  test("restored, keeps the last warm as the prefix's, and forgets earlier ping failures", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(10 * MIN, "chat.m", 0);
    schedule.onCacheWarmed("chat.m", 0);
    schedule.onPingFailed(MIN);
    schedule.onPingFailed(2 * MIN);
    schedule.restore(snapshot, 3 * MIN);
    schedule.onPingFailed(4 * MIN);
    expect(schedule.nextPingAt).toBe(4 * MIN + 30_000);
    schedule.onCacheWarmed("chat.m", 5 * MIN);
    expect(schedule.nextPingAt).toBe(12 * MIN);
    schedule.onCacheWarmed("chat.other", 6 * MIN);
    expect(schedule.nextPingAt).toBe(12 * MIN);
  });

  test("is only taken once the schedule has a model, an interval, a warm and real activity", () => {
    const off = new CacheKeepalive(10);
    off.setInterval(undefined, "chat.m", 0);
    off.onCacheWarmed("chat.m", 0);
    expect(off.snapshot()).toBeUndefined();
    const prefixOnly = new CacheKeepalive(10);
    prefixOnly.setInterval(10 * MIN, "chat.m", 0);
    prefixOnly.onPrefixWarmed(0);
    expect(prefixOnly.snapshot()).toBeUndefined();
    const unnamed = new CacheKeepalive(10);
    unnamed.setInterval(10 * MIN, "chat.m", 0);
    unnamed.onCacheWarmed("chat.m", 0);
    expect(unnamed.snapshot()).toStrictEqual({ model: "chat.m", interval: 10 * MIN, last_warm_at: 0, last_active_at: 0, pings_sent: 0, max_pings: 10 });
  });

  test("records a prefix warm after the last activity as the last warm", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(10 * MIN, "chat.m", 0, "key-a");
    schedule.onCacheWarmed("chat.m", 0);
    schedule.onPrefixWarmed(5 * MIN);
    expect(schedule.snapshot()).toStrictEqual({ model: "chat.m", identity: "key-a", interval: 10 * MIN, last_warm_at: 5 * MIN, last_active_at: 0, pings_sent: 0, max_pings: 10 });
  });
});

describe("a schedule's identity", () => {
  test("set again unchanged keeps the schedule", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(10 * 60_000, "chat.m", 0, "key-a");
    schedule.onCacheWarmed("chat.m", 0);
    schedule.setInterval(10 * 60_000, "chat.m", 1, "key-a");
    expect(schedule.nextPingAt).toBe(10 * 60_000);
  });
});

describe("a prefix warmed before any reply", () => {
  test("retries its first failed ping after 30 s", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(10 * 60_000, "chat.m", 0);
    schedule.onPrefixWarmed(0);
    schedule.onPingFailed(60_000);
    expect(schedule.nextPingAt).toBe(90_000);
  });
});

describe("the schedule's resets", () => {
  test("an invalidated cache forgets earlier ping failures, so the first failure once it is warm again waits 30 s", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(minutes(5), MODEL);
    schedule.onCacheWarmed(MODEL, 0);
    schedule.onPingFailed(minutes(5));
    schedule.onPingFailed(minutes(5) + 30_000);
    schedule.onCacheInvalidated();
    schedule.onPrefixWarmed(minutes(6));
    schedule.onPingFailed(minutes(11));
    expect(schedule.nextPingAt).toBe(minutes(11) + 30_000);
  });

  test("a ping failure reported after the cache was invalidated schedules no retry, however recently it was warm", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(minutes(5), MODEL);
    schedule.onCacheWarmed(MODEL, 0);
    schedule.onCacheInvalidated();
    schedule.onPingFailed(minutes(1));
    expect(schedule.nextPingAt).toBeUndefined();
  });

  test("a real warm forgets earlier ping failures, so the next failure waits 30 s again", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(minutes(5), MODEL);
    schedule.onCacheWarmed(MODEL, 0);
    schedule.onPingFailed(minutes(5));
    schedule.onPingFailed(minutes(5) + 30_000);
    schedule.onCacheWarmed(MODEL, minutes(6));
    schedule.onPingFailed(minutes(11));
    expect(schedule.nextPingAt).toBe(minutes(11) + 30_000);
  });

  test("invalidating forgets when the prefix was last warmed and how often pings failed", () => {
    const schedule = new CacheKeepalive(10);
    schedule.setInterval(minutes(5), MODEL);
    schedule.onPrefixWarmed(0);
    schedule.onPingFailed(minutes(1));
    schedule.onPingFailed(minutes(2));
    schedule.onCacheInvalidated();
    schedule.onCacheWarmed(MODEL, minutes(3));
    expect(schedule.nextPingAt).toBe(minutes(8));
    schedule.onCacheInvalidated();
    schedule.onPrefixWarmed(minutes(10));
    schedule.onPingFailed(minutes(15));
    expect(schedule.nextPingAt).toBe(minutes(15) + 30_000);
  });
});

describe("pinging on demand", () => {
  const OPUS = "claude-opus-5";
  const ANTHROPIC = { sdk: "anthropic", model: OPUS, provider_key: "anthropic" } as const;

  function primed(replies: Array<GenerateResponse | Error>) {
    const h = harness(replies);
    h.service.arm(rhia());
    h.service.observe("Rhia", OPUS, "message");
    h.clock.advance(500);
    return h;
  }

  async function haltOpus(h: ReturnType<typeof harness>): Promise<void> {
    for (let i = 0; i < 2; i += 1) {
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
    }
  }

  test("with no cached request, or one disarmed, sends nothing and says so", async () => {
    const h = harness();
    const none: PingNowOutcome = { status: "skipped", cold: false, reason: "no_prefix", detail: "no cached request" };
    expect(await h.service.primeNow("Rhia")).toStrictEqual(none);
    h.service.arm(rhia(), true);
    h.service.disarm("Rhia");
    expect(await h.service.primeNow("Rhia")).toStrictEqual(none);
    expect(h.sent).toHaveLength(0);
  });

  test("a prime that read or wrote the cache warms the schedule from now, and one that did neither disarms it", async () => {
    for (const [reply, warm] of [[response(1, 0, OPUS), true], [response(0, 1, OPUS), true], [response(0, 0, OPUS), false]] as const) {
      const h = primed([reply]);
      expect(await h.service.primeNow("Rhia")).toStrictEqual({ status: "sent", cold: reply.usage.cache_read_tokens === 0, usage: reply.usage });
      expect(h.service.nextPingAt("Rhia"), JSON.stringify(reply.usage)).toBe(warm ? T0 + 1500 : undefined);
    }
  });

  test("a prime that failed says why in at most 160 characters and leaves the schedule where it was", async () => {
    for (const [message, detail] of [["x".repeat(153), `Error: ${"x".repeat(153)}`], ["x".repeat(154), `Error: ${"x".repeat(153)}…`]] as const) {
      const h = primed([new Error(message)]);
      expect(await h.service.primeNow("Rhia")).toStrictEqual({ status: "failed", cold: false, detail });
      expect(h.service.nextPingAt("Rhia")).toBe(T0 + 1000);
    }
  });

  test("a prime whose cached request is dropped while the ping is out reports the ping and leaves the schedule disarmed", async () => {
    let service!: KeepaliveService;
    service = new KeepaliveService(async () => {
      service.disarm("Rhia");
      return response(2200, 0, OPUS);
    }, () => T0);
    service.arm(rhia(), true);
    expect(await service.primeNow("Rhia")).toStrictEqual({ status: "sent", cold: false, usage: usage(2200, 0) });
    expect(service.nextPingAt("Rhia")).toBeUndefined();
  });

  test("a prime on a halted model sends nothing and gives the halt's reason", async () => {
    const h = harness([], response(0, 14_144, OPUS));
    await haltOpus(h);
    const sent = h.sent.length;
    expect(await h.service.primeNow("Rhia")).toStrictEqual({ status: "skipped", cold: false, reason: "halted", detail: required(h.service.halted).reason });
    expect(h.sent).toHaveLength(sent);
  });

  test("a prime a budget would stop is skipped and names the usage budget", async () => {
    const ledger = freshLedger();
    const db = openLedger(ledger.path);
    db.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
       VALUES (?1, 'Rhia', 'anthropic', 'default', ?2, 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 1, 'pricing_catalog', 5.0)`,
    ).run(new Date(T0).toISOString(), OPUS);
    db.close();
    try {
      const h = harness();
      h.service.arm({ ...rhia(), context: { character: "Rhia", call_type: "message", thinking_enabled: false, ledger: ledger.path, usage: { timezone: "utc", budgets: [{ name: "tiny", period: "month", cost_usd: 1, limit_action: "block", warn_fractions: [], usage_kinds: [] }] } } }, true);
      expect(await h.service.primeNow("Rhia")).toStrictEqual({ status: "skipped", cold: false, reason: "budget", detail: 'usage budget "tiny"' });
      expect(h.sent).toHaveLength(0);
    } finally {
      ledger.cleanup();
    }
  });

  test("a ping on the Claude subscription checks the plan first, and one past a plan limit is skipped and names it", async () => {
    const planLimits: PlanLimitsConfig = {
      five_hour: { warn_fractions: [], limit_fraction: 0.9, limit_action: "block" },
      seven_day: { warn_fractions: [], limit_fraction: 1, limit_action: "block" },
    };
    const skipped = 'plan limit "Claude 5-hour limit"';
    try {
      for (const how of ["now", "tick"] as const) {
        configureClaudePlanLimits({
          home: mkdtempSync(join(tmpdir(), "shore-keepalive-plan-")),
          fetch: () => Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used: 0.95, resets_at: null }, seven_day: null } }),
        });
        const h = harness();
        h.service.arm({ ...rhia(), sdk: "claude_agent", context: { character: "Rhia", call_type: "message", thinking_enabled: false, usage: { timezone: "utc", plan_limits: planLimits } } }, true);
        if (how === "now") {
          expect(await h.service.pingNow("Rhia")).toStrictEqual({ status: "skipped", cold: false, reason: "budget", detail: skipped });
        } else {
          h.clock.advance(10_000);
          await h.service.tick();
          expect(h.events.map((e) => e.detail)).toEqual([`Cache keepalive ping skipped: ${skipped}`]);
        }
        expect(h.sent, how).toHaveLength(0);
      }
    } finally {
      configureClaudePlanLimits();
    }
  });

  test("a service given a ledger writes its pings there, labelled with the window the schedule keeps warm", async () => {
    const ledger = freshLedger();
    try {
      const sent: SidecarRequest[] = [];
      const service = new KeepaliveService(async (req) => {
        sent.push(req);
        return response(2200, 0, OPUS);
      }, () => T0, { ledgerPath: ledger.path });
      service.arm({ ...rhia(), keepalive_interval_ms: 60_000, keepalive_pings: 3 }, true);
      await service.pingNow("Rhia");
      expect([sent[0]?.context?.ledger, sent[0]?.context?.keepalive_window_secs]).toEqual([ledger.path, 180]);
      const db = openLedger(ledger.path, { readonly: true });
      try {
        expect(db.query("SELECT call_type FROM calls").all()).toEqual([{ call_type: "keepalive" }]);
      } finally {
        db.close();
      }
    } finally {
      closeLedgers();
      ledger.cleanup();
    }
  });

  test("a character's interval is the one its cached request asked for, and there is none before it is armed", () => {
    const h = harness();
    expect(h.service.intervalFor("Rhia")).toBeUndefined();
    h.service.arm(rhia());
    expect(h.service.intervalFor("Rhia")).toBe(1000);
  });

  test("a character's halts list its own model's halt first, then the others newest first", async () => {
    const h = harness([], response(0, 14_144, OPUS));
    await haltOpus(h);
    const sonnet = { ...rhia(), model: "claude-sonnet-5", context: { character: "Bea", call_type: "message", thinking_enabled: false } };
    for (let i = 0; i < 2; i += 1) {
      h.service.arm(sonnet, true);
      h.clock.advance(10_000);
      await h.service.tick();
    }
    const [opus, other] = [h.service.haltFor(rhia()), h.service.haltFor(sonnet)];
    expect([opus?.model, other?.model]).toEqual(["anthropic:claude-opus-5", "anthropic:claude-sonnet-5"]);
    expect(h.service.haltsFor("Rhia")).toStrictEqual([required(opus), required(other)]);
    expect(h.service.haltsFor("Bea")).toStrictEqual([required(other), required(opus)]);
    expect(h.service.haltsFor("Cy")).toStrictEqual([required(other), required(opus)]);
  });

  test("forgetting a character's misses makes its next miss the first", async () => {
    const h = harness([], response(0, 14_144, OPUS));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    h.service.forgetMisses("Rhia");
    h.service.forgetMisses("nobody");
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.events.map((e) => e.outcome)).toEqual(["cold", "cold"]);
    expect(h.service.halted).toBeUndefined();
  });

  test("a call that read something after the cached request was dropped forgives no miss", async () => {
    const h = harness([], response(0, 14_144, OPUS));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    h.service.disarm("Rhia");
    h.service.observe("Rhia", OPUS, "message", undefined, usage(5000, 0));
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    await h.service.tick();
    expect(h.service.halted?.character).toBe("Rhia");
  });

  test("a landed ping that wrote a thousand tokens or more rewrote the prefix, and one that wrote less only refreshed it", async () => {
    for (const [written, outcome] of [[1000, "rewrote"], [999, "sent"]] as const) {
      const h = harness([response(2200, written, OPUS)]);
      h.service.arm(rhia(), true);
      h.clock.advance(10_000);
      await h.service.tick();
      expect(h.events.map((e) => e.outcome)).toEqual([outcome]);
    }
  });

  test("the cached prefix is what a call read plus what it wrote", () => {
    expect(cachedPrefixTokens({ cache_read_tokens: 2000, cache_creation_tokens: 300 })).toBe(2300);
  });

  test("a wake refreshes the prefix only when the cached request knows how much it cached and the wake read at least that", () => {
    const cases: [number | undefined, number, boolean][] = [[undefined, 5000, false], [0, 0, false], [1, 1, true]];
    for (const [cached, read, moves] of cases) {
      const h = harness();
      h.service.arm({ ...rhia(), keepalive_interval_ms: 60_000, ...(cached === undefined ? {} : { keepalive_cached_tokens: cached }) }, true);
      h.service.observe("Rhia", OPUS, "message");
      h.clock.advance(30_000);
      h.service.observe("Rhia", OPUS, "wake", undefined, usage(read, 0), ANTHROPIC);
      expect(h.service.nextPingAt("Rhia"), `${String(cached)} cached, ${String(read)} read`).toBe(moves ? T0 + 90_000 : T0 + 60_000);
    }
  });

  test("a wake with no cached request, usage or identity to go on leaves the schedule alone", () => {
    const h = harness();
    h.service.restore("Rhia", { ...KEPT, model: OPUS, interval: 60_000, last_warm_at: T0, last_active_at: T0 });
    h.service.observe("Rhia", OPUS, "wake", undefined, usage(5000, 0), ANTHROPIC);
    expect(h.service.nextPingAt("Rhia")).toBe(T0 + 60_000);
    h.service.arm({ ...rhia(), keepalive_interval_ms: 60_000, keepalive_cached_tokens: 1000 }, true);
    h.clock.advance(30_000);
    h.service.observe("Rhia", OPUS, "wake", undefined, undefined, ANTHROPIC);
    h.service.observe("Rhia", OPUS, "wake", undefined, usage(5000, 0));
    expect(h.service.nextPingAt("Rhia")).toBe(T0 + 60_000);
  });

  test("the keepalive timer ticks every ten seconds unless told otherwise", async () => {
    const h = harness();
    h.service.arm(rhia(), true);
    h.clock.advance(10_000);
    jest.useFakeTimers();
    let timer: { stop: () => void } | undefined;
    try {
      timer = startKeepaliveTimer(h.service);
      jest.advanceTimersByTime(10_000);
    } finally {
      timer?.stop();
      jest.useRealTimers();
    }
    await until(() => h.sent.length === 1, "the ping the tick sends", 2_000);
  });

  test("the keepalive timer doesn't keep the daemon alive, and stopping it clears it", () => {
    const set = spyOn(globalThis, "setInterval");
    const cleared = spyOn(globalThis, "clearInterval");
    try {
      const timer = startKeepaliveTimer(harness().service, 123_457);
      const index = set.mock.calls.findIndex((call) => call[1] === 123_457);
      const handle = set.mock.results[index]?.value as ReturnType<typeof setInterval>;
      expect(handle.hasRef()).toBe(false);
      timer.stop();
      expect(cleared.mock.calls.some(([stopped]) => stopped === handle)).toBe(true);
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });
});

describe("a model whose provider holds the conversation itself", () => {
  const GEMINI = "gemini-4-hydrogen";
  const onAgy = (over: Partial<KeepalivePrefix> = {}): KeepalivePrefix => prefix({ sdk: "agy", provider_key: "google", model: GEMINI, keepalive_interval_ms: 60_000, ...over });

  test("only agy is such a provider, and the reason a ping is skipped says why", () => {
    expect((["agy", "claude_agent", "anthropic", "openai", "gemini"] as const).map(takesPings)).toEqual([false, true, true, true, true]);
    expect(NO_PINGS_DETAIL).toBe("this model's provider holds the conversation itself, so there is no cached request a ping could keep warm");
  });

  test("is armed with no cadence, so a reply schedules no ping and none is ever sent, while the same request on another provider is pinged", async () => {
    for (const [sdk, pinged] of [["agy", false], ["openai", true]] as const) {
      const h = harness();
      h.service.arm(onAgy({ sdk }), true);
      h.service.observe(CHARACTER, GEMINI, "message");
      expect([h.service.intervalFor(CHARACTER), h.service.nextPingAt(CHARACTER)], sdk).toEqual(pinged ? [60_000, T0 + 60_000] : [undefined, undefined]);
      h.clock.advance(61_000);
      await h.service.tick();
      expect([h.sent.length, h.events.map((event) => event.outcome)], sdk).toEqual(pinged ? [1, ["sent"]] : [0, []]);
    }
  });

  test("a schedule restored for it is cleared when it comes due, without a ping, an event or a halt", async () => {
    const h = harness([response(0, 0, GEMINI), response(0, 0, GEMINI)]);
    h.service.arm(onAgy(), true);
    expect(h.service.restore(CHARACTER, { ...KEPT, model: GEMINI, interval: 60_000, last_warm_at: T0, last_active_at: T0 })).toBe(true);
    expect(h.service.nextPingAt(CHARACTER)).toBe(T0 + 60_000);
    h.clock.advance(61_000);
    await h.service.tick();
    expect([h.sent.length, h.events, h.service.nextPingAt(CHARACTER), h.service.halted]).toEqual([0, [], undefined, undefined]);
  });

  test("a ping asked for by hand is skipped with the reason, and nothing is sent", async () => {
    const h = harness();
    h.service.arm(onAgy(), true);
    expect(await h.service.pingNow(CHARACTER)).toStrictEqual({ status: "skipped", cold: false, reason: "no_pings", detail: NO_PINGS_DETAIL });
    expect(h.sent).toEqual([]);
    h.service.arm(onAgy({ sdk: "openai" }), true);
    expect((await h.service.pingNow(CHARACTER)).status).toBe("sent");
  });

  test("a wake on it does not move a schedule, since the wake ran in a session of its own", () => {
    for (const [sdk, moves] of [["agy", false], ["openai", true]] as const) {
      const h = harness();
      h.service.arm(onAgy({ sdk: "openai", keepalive_cached_tokens: 1000 }), true);
      h.service.observe(CHARACTER, GEMINI, "message");
      h.service.arm(onAgy({ sdk, keepalive_cached_tokens: 1000 }), true);
      h.service.restore(CHARACTER, { ...KEPT, model: GEMINI, interval: 60_000, last_warm_at: T0, last_active_at: T0 });
      h.clock.advance(30_000);
      h.service.observe(CHARACTER, GEMINI, "wake", undefined, usage(1000, 0), { sdk, model: GEMINI, provider_key: "google" });
      expect(h.service.nextPingAt(CHARACTER), sdk).toBe(moves ? T0 + 90_000 : T0 + 60_000);
    }
  });
});
