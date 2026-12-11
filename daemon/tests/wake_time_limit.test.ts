import { Texts } from "../src/texts/texts.ts";
import { afterAll, afterEach, expect, jest, test } from "bun:test";
import { join } from "node:path";
import { shellCall } from "./support/self.ts";
import { wakeRecord } from "../src/autonomy/wake_record.ts";
import type { WakeEvent } from "../src/autonomy/wake_log.ts";
import type { Message } from "../src/engine/types.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";
import { eventsForResponse } from "./support/stream.ts";
import { afterFirstChat, type ChatWorld } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";

const ASKING = { texts: new Texts(), user: "User", clock: () => "", length: () => "" };

const MINUTE = 60_000;
const KEY_ENV = "SHORE_WAKE_TIME_LIMIT_KEY";

afterAll(restoreTestEnv);
afterEach(() => { jest.useRealTimers(); });

interface Round {
  minutes: number;
  blocks: GenerateResponse["content_blocks"];
}

type Script = (request: SidecarRequest, wake: number) => Round;

const READ_SOUL: Round["blocks"] = [{ type: "tool_use", id: "read", name: "read", input: { file_path: "SOUL.md" } }];

function sending(text: string, thread?: string): Round["blocks"] {
  return [{ type: "tool_use", id: "send", ...shellCall("send_message", { text, ...(thread === undefined ? {} : { thread }) }) }];
}

function sent(request: SidecarRequest): boolean {
  return request.messages.some((message) => message.content.some((block) => block.type === "tool_use" && block.name === "bash" && JSON.stringify(block.input).includes("shore self send")));
}

function textOf(request: SidecarRequest): string {
  return request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : [])).join("\n");
}

function nudged(request: SidecarRequest): boolean {
  return request.messages.at(-1)?.content.some((block) => block.type === "text" && block.text.startsWith("[System nudge")) === true;
}

function slowProvider(script: Script, seen: SidecarRequest[]): SidecarProvider {
  let wakes = 0;
  const response = (request: SidecarRequest, blocks: Round["blocks"]): GenerateResponse => ({
    model: request.model,
    content: blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
    content_blocks: blocks,
    finish_reason: blocks.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  });
  return {
    generate: async (request) => response(request, [{ type: "text", text: "hello" }]),
    stream: async function* (request, signal) {
      if (request.context?.call_type.startsWith("wake") !== true) {
        yield* eventsForResponse(response(request, [{ type: "text", text: "hello" }]));
        return;
      }
      if (request.context.call_type === "wake") wakes += 1;
      seen.push(structuredClone(request));
      const round = script(request, wakes);
      jest.advanceTimersByTime(round.minutes * MINUTE);
      signal?.throwIfAborted();
      yield* eventsForResponse(response(request, round.blocks));
    },
  };
}

interface OwnTime {
  run: () => Promise<void>;
  log: () => WakeEvent[];
  messages: (thread?: string) => Promise<readonly Message[]>;
}

async function afterOneChat(script: Script, seen: SidecarRequest[], ownTime: (h: OwnTime) => Promise<void>): Promise<void> {
  await afterFirstChat({
    name: "wake-time-limit-own",
    keyEnv: KEY_ENV,
    provider: slowProvider(script, seen),
    tools: ["read", "bash"],
    autonomy: true,
  }, async ({ runtime }) => {
    jest.useFakeTimers();
    try {
      await ownTime({
        run: async () => {
          expect(runtime.autonomy.wakeNow("ada")).toBeDefined();
          await runtime.autonomy.runDue();
        },
        log: () => runtime.autonomy.log("ada", 100),
        messages: async (thread = "main") => (await runtime.registry.getOrCreate("ada", thread)).messages(),
      });
    } finally {
      jest.useRealTimers();
    }
  });
}

test("a wake in home still busy at 25 minutes is told how long it has left, and its wrap-up runs before the 30-minute limit", async () => {
  const seen: SidecarRequest[] = [];
  await afterOneChat(
    (request) => {
      if (nudged(request)) return { minutes: 0.5, blocks: READ_SOUL };
      if (textOf(request).includes("[System nudge")) {
        return sent(request) ? { minutes: 0.5, blocks: [{ type: "text", text: "Done." }] } : { minutes: 0.5, blocks: sending("I'll finish this next time.") };
      }
      return { minutes: 7, blocks: READ_SOUL };
    },
    seen,
    async ({ run, log, messages }) => {
      await run();
      const nudges = seen.filter(nudged);
      expect(nudges).toHaveLength(1);
      expect(textOf(required(nudges[0]))).toContain("about 2 minutes");
      expect((await messages()).at(-1)?.content).toBe("I'll finish this next time.");
      const kinds = log().map((event) => event.kind);
      expect(kinds).toContain("message_sent");
      expect(kinds).not.toContain("timeout");
      expect(kinds).not.toContain("call_failed");
    },
  );
});

test("a wake for home stopped at its 30-minute limit says so in its working and the log and leaves home as it was, and the next wake there is told and shown the same of that thread again, until one finishes", async () => {
  const seen: SidecarRequest[] = [];
  await afterOneChat(
    (_request, wake) => wake === 1
      ? { minutes: 7, blocks: READ_SOUL }
      : { minutes: 0, blocks: [{ type: "text", text: "Done." }] },
    seen,
    async ({ run, log, messages }) => {
      await run();
      expect(log().filter((event) => event.kind === "timeout").map((event) => event.detail)).toEqual(['Wake in "main" reached its limit of 30 minutes and was stopped']);
      expect(log().map((event) => event.kind)).not.toContain("call_failed");
      expect((await messages()).map((message) => [message.role, message.origin, message.content])).toEqual([["user", undefined, "hello"], ["assistant", undefined, "hello"]]);
      expect((await messages("wakes")).at(-1)).toMatchObject({ role: "system", origin: "autonomous", content: "[This wake reached its limit of 30 minutes, and Shore stopped it here.]" });

      await run();
      await run();
      const opening = seen.filter((request) => request.context?.call_type === "wake").map(textOf);
      expect(opening).toHaveLength(3);
      const shownOfHome = (text: string | undefined): string => (text ?? "").slice(0, (text ?? "").indexOf("\n\n["));
      expect(shownOfHome(opening[0])).toStartWith("[wake]\n\nThe last of what was said in this thread:\n\n");
      expect(opening[1]).toStartWith(`${shownOfHome(opening[0])}\n\n[Your last wake here reached its limit of 30 minutes and was stopped at `);
      expect(opening[1]).toContain(", after 4 rounds, before it had finished. Nothing from it was sent to User. Whatever it had already changed with its tools is still in place.]\n\n[User last wrote to you ");
      expect(opening[2]).not.toContain("was stopped");
      expect(shownOfHome(opening[2])).toBe("[wake]\n\nNothing has been said in this thread since your last wake here.");
    },
  );
});

test("a wake stopped at its limit still delivers what it had sent by then, and the next wake there is told it went", async () => {
  const seen: SidecarRequest[] = [];
  await afterOneChat(
    (request, wake) => wake !== 1
      ? { minutes: 0, blocks: [{ type: "text", text: "Done." }] }
      : sent(request) ? { minutes: 7, blocks: READ_SOUL } : { minutes: 7, blocks: sending("Halfway through the log.") },
    seen,
    async ({ run, log, messages }) => {
      await run();
      expect(log().filter((event) => event.kind === "timeout")).toHaveLength(1);
      expect((await messages()).map((message) => [message.role, message.origin, message.content])).toEqual([
        ["user", undefined, "hello"],
        ["assistant", undefined, "hello"],
        ["assistant", "autonomous", "Halfway through the log."],
      ]);
      expect((await messages("wakes")).at(-1)).toMatchObject({ role: "system", origin: "autonomous", content: "[This wake reached its limit of 30 minutes, and Shore stopped it here.]" });
      expect(log().filter((event) => event.kind === "message_sent").map((event) => event.detail)).toEqual(["Autonomous message sent: Halfway through the log."]);

      await run();
      const opening = seen.filter((request) => request.context?.call_type === "wake").map(textOf);
      expect(opening[1]).toContain(", before it had finished. The message it had already written was still sent to User. ");
    },
  );
});

interface RingOptions {
  maxToolRounds?: number;
  wrapUpRounds?: number;
  started?: (world: ChatWorld) => void;
}

async function wokenInRing(script: Script, seen: SidecarRequest[], limitMs: number | undefined, after: (world: ChatWorld) => Promise<void>, options: RingOptions = {}): Promise<void> {
  const { maxToolRounds, wrapUpRounds } = options;
  await afterFirstChat({
    name: "wake-time-limit",
    keyEnv: KEY_ENV,
    provider: slowProvider(script, seen),
    tools: ["read", "bash"],
    autonomy: true,
    ...(maxToolRounds === undefined ? {} : { model: { maxToolRounds } }),
    ...(wrapUpRounds === undefined ? {} : { tune: (app) => { app.wakes.max_wrap_up_rounds = wrapUpRounds; } }),
  }, async (world) => {
    await world.runtime.registry.createThread("ada", "ring");
    options.started?.(world);
    jest.useFakeTimers();
    try {
      world.runtime.autonomy.wakeFor("ada", { name: "show", reason: "The show.", at: Date.now(), file: "show.md", thread: "ring", limitMs });
      await world.runtime.autonomy.runDue();
      await after(world);
    } finally {
      jest.useRealTimers();
    }
  });
}

async function endOf(world: ChatWorld, thread: string): Promise<[role: string, origin: string, content: string][]> {
  const kept = await world.runtime.registry.getOrCreate("ada", thread);
  return kept.messages().slice(-2).map((message) => [message.role, message.origin ?? "", message.content.startsWith("[") ? message.content : "…"]);
}

async function ringEnd(world: ChatWorld): Promise<[role: string, origin: string, content: string][]> {
  return await endOf(world, "ring");
}

test("a wake for a thread runs to the limit its schedule set, is warned a quarter of an hour before, and can finish inside it", async () => {
  const seen: SidecarRequest[] = [];
  await wokenInRing(
    (request) => sent(request)
      ? { minutes: 1, blocks: [{ type: "text", text: "Stopped at the second act." }] }
      : textOf(request).includes("[System nudge") ? { minutes: 1, blocks: sending("More tomorrow.") } : { minutes: 22, blocks: READ_SOUL },
    seen,
    120 * MINUTE,
    async (world) => {
      expect(seen).toHaveLength(7);
      expect(seen.map((request) => request.max_tool_rounds)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
      expect(textOf(required(seen[0]))).toContain("This wake can run for up to 2 hours. After 105 minutes, you will get a nudge to wrap up");
      expect(seen.map(nudged)).toEqual([false, false, false, false, false, true, false]);
      expect(textOf(required(seen[5]))).toEndWith(
        "[System nudge: this wake stops in about 10 minutes or after 3 more rounds, counting this one, whichever comes first. " +
        "Wrap up now. Your next wake starts fresh, so whatever it will need has to be in a file before this one stops, " +
        "and nothing reaches User unless you send it.]",
      );
      expect(await ringEnd(world)).toEqual([["assistant", "autonomous", "…"]]);
      expect((await endOf(world, "wakes")).map(([role, origin, content]) => [role, origin, content.slice(0, 20)])).toEqual([
        ["user", "", "…"],
        ["assistant", "", "…"],
      ]);
      expect((await world.runtime.registry.getOrCreate("ada", "ring")).messages().at(-1)?.content).toBe("More tomorrow.");
      expect(world.runtime.autonomy.log("ada", 100).map((event) => event.kind)).not.toContain("timeout");
      expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.detail.startsWith("Wrap-up")).map((event) => event.detail)).toEqual(["Wrap-up nudge on round 5, with about 10 minutes left"]);
    },
  );
});

test("a wake stopped at its limit that had sent to another thread delivers it there, and is kept as a wake that sent something", async () => {
  const seen: SidecarRequest[] = [];
  await wokenInRing(
    (request) => sent(request) ? { minutes: 27, blocks: READ_SOUL } : { minutes: 1, blocks: sending("Still at the second act.", "main") },
    seen,
    120 * MINUTE,
    async (world) => {
      expect((await world.runtime.registry.getOrCreate("ada", "main")).messages().at(-1)).toMatchObject({ role: "assistant", origin: "autonomous", content: "Still at the second act." });
      expect(await ringEnd(world)).toEqual([]);
      expect((await endOf(world, "wakes")).at(-1)).toEqual(["system", "autonomous", "[This wake reached its limit of 2 hours, and Shore stopped it here.]"]);
      expect(wakeRecord(join(world.config.dirs.data, "ada"), "ring").stopped).toMatchObject({ why: "time", sent: true });
    },
  );
});

test("a wake for a thread still busy at its limit is stopped, its working and the log say so, and the thread is left as it was", async () => {
  const seen: SidecarRequest[] = [];
  await wokenInRing(
    () => ({ minutes: 27, blocks: READ_SOUL }),
    seen,
    120 * MINUTE,
    async (world) => {
      expect(seen.map(nudged)).toEqual([false, false, false, false, true]);
      expect(await ringEnd(world)).toEqual([]);
      expect((await endOf(world, "wakes")).map(([role, origin, content]) => [role, origin, content.slice(0, 20)])).toEqual([
        ["system", "autonomous", "[System nudge: this "],
        ["system", "autonomous", "[This wake reached i"],
      ]);
      expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
        ["tick_fired", 'Woken in "ring" by trigger "show"'],
        ["timeout", 'Wake in "ring" reached its limit of 2 hours and was stopped'],
      ]);
      expect(wakeRecord(join(world.config.dirs.data, "ada"), "ring").stopped).toMatchObject({ why: "time", sent: false });
    },
  );
});

test("a wake for a thread that keeps using tools past its rounds is stopped, and without a limit of its own it gets half an hour", async () => {
  const seen: SidecarRequest[] = [];
  await wokenInRing(
    () => ({ minutes: 1, blocks: READ_SOUL }),
    seen,
    undefined,
    async (world) => {
      expect(textOf(required(seen[0]))).toContain("This wake can run for up to 30 minutes. After 25 minutes, or after 2 rounds of tool use if that comes first, you will get a nudge to wrap up");
      expect(seen.map(nudged)).toEqual([false, false, true, false, false]);
      expect(await ringEnd(world)).toEqual([]);
      expect(await endOf(world, "wakes")).toEqual([
        ["user", "", "…"],
        ["system", "autonomous", "[This wake used up its rounds of tool use, and Shore stopped it here.]"],
      ]);
      expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.kind === "timeout").map((event) => event.detail)).toEqual([
        'Wake in "ring" used up its rounds and was stopped',
      ]);
    },
    { maxToolRounds: 2 },
  );
});

test("a wake inside a sealed thread that runs out of rounds is told so in that thread, where its working is kept", async () => {
  const seen: SidecarRequest[] = [];
  await afterFirstChat({
    name: "wake-time-limit",
    keyEnv: KEY_ENV,
    provider: slowProvider(() => ({ minutes: 1, blocks: READ_SOUL }), seen),
    tools: ["read", "bash"],
    autonomy: true,
    model: { maxToolRounds: 2 },
  }, async (world) => {
    await world.runtime.registry.sealThread("ada", { id: "gift", label: "Something for you", unsealAt: Date.now() + 24 * 60 * 60_000 });
    jest.useFakeTimers();
    try {
      expect(world.runtime.autonomy.requestWake("ada", { text: "Make it.", from: "main", thread: "gift", fromWake: false, limitMs: 30 * 60_000 }, ASKING)).toHaveProperty("wake");
      await world.runtime.autonomy.runDue();
      const gift = (await world.runtime.registry.sealedEngine("ada", "gift"))?.messages() ?? [];
      expect(gift.at(-1)).toMatchObject({ role: "system", origin: "autonomous", content: "[This wake used up its rounds of tool use, and Shore stopped it here.]" });
      expect(world.runtime.registry.listThreads("ada").map((record) => record.id)).not.toContain("wakes");
    } finally {
      jest.useRealTimers();
    }
  });
});

test("a schedule handed to a wake as it runs out of rounds isn't lost with the wake: it isn't written into the thread or the working, and it wakes the character there again", async () => {
  for (const [wrapUpRounds, lastCall] of [[3, 5], [0, 2]] as const) {
    const seen: SidecarRequest[] = [];
    let ring: ChatWorld | undefined;
    await wokenInRing(
      () => {
        if (seen.length === lastCall) {
          expect(ring?.runtime.autonomy.wakeFor("ada", { name: "encore", reason: "The encore.", at: Date.now(), file: "encore.md", thread: "ring" })).toBe("handed");
        }
        return { minutes: 1, blocks: READ_SOUL };
      },
      seen,
      undefined,
      async (world) => {
        expect(seen).toHaveLength(lastCall);
        expect(seen.map((request) => request.max_tool_rounds)).toEqual(seen.map(() => lastCall));
        expect(seen.map(textOf).join("\n")).not.toContain("encore");
        expect((await world.runtime.registry.getOrCreate("ada", "ring")).messages()).toEqual([]);
        const working = (await world.runtime.registry.getOrCreate("ada", "wakes")).messages();
        expect(working.filter((message) => message.content.includes("encore"))).toEqual([]);
        expect(working.at(-1)?.content).toBe("[This wake used up its rounds of tool use, and Shore stopped it here.]");

        await world.runtime.autonomy.runDue();
        expect(seen.length).toBeGreaterThan(lastCall);
        expect(textOf(required(seen[lastCall]))).toContain('[Your schedule "encore" came due at ');
        expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").map((event) => event.detail)).toEqual([
          'Woken in "ring" by trigger "show"',
          'Woken in "ring" by trigger "encore"',
        ]);
      },
      { maxToolRounds: 2, wrapUpRounds, started: (world) => { ring = world; } },
    );
  }
});

test("a schedule shown to a wake in a step that its time limit then cuts off wakes the character there again", async () => {
  const seen: SidecarRequest[] = [];
  let ring: ChatWorld | undefined;
  await wokenInRing(
    () => {
      if (seen.length === 1) {
        expect(ring?.runtime.autonomy.wakeFor("ada", { name: "encore", reason: "The encore.", at: Date.now(), file: "encore.md", thread: "ring" })).toBe("handed");
        return { minutes: 1, blocks: READ_SOUL };
      }
      return seen.length === 2 ? { minutes: 40, blocks: READ_SOUL } : { minutes: 1, blocks: [{ type: "text", text: "Done." }] };
    },
    seen,
    undefined,
    async (world) => {
      expect(seen).toHaveLength(2);
      expect(textOf(required(seen[1]))).toContain('[Your schedule "encore" came due at ');
      expect(world.runtime.autonomy.log("ada", 100).map((event) => event.kind)).toContain("timeout");

      await world.runtime.autonomy.runDue();
      expect(seen).toHaveLength(3);
      expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").map((event) => event.detail)).toEqual([
        'Woken in "ring" by trigger "show"',
        'Woken in "ring" by trigger "encore"',
      ]);
      await world.runtime.autonomy.runDue();
      expect(seen).toHaveLength(3);
    },
    { started: (world) => { ring = world; } },
  );
});

test("a wake is nudged the moment its wrap-up time begins, and one that uses up its wrap-up rounds, or is allowed none, is stopped as out of time", async () => {
  const seen: SidecarRequest[] = [];
  await wokenInRing(
    () => ({ minutes: seen.length <= 3 ? 35 : 1, blocks: READ_SOUL }),
    seen,
    120 * MINUTE,
    async (world) => {
      expect(seen.map(nudged)).toEqual([false, false, false, true, false, false]);
      expect(textOf(required(seen[3]))).toContain("[System nudge: this wake stops in about 15 minutes or after 3 more rounds, counting this one, whichever comes first.");
      expect((await endOf(world, "wakes")).at(-1)).toEqual(["system", "autonomous", "[This wake reached its limit of 2 hours, and Shore stopped it here.]"]);
    },
  );

  const unwarned: SidecarRequest[] = [];
  await wokenInRing(
    () => ({ minutes: 35, blocks: READ_SOUL }),
    unwarned,
    120 * MINUTE,
    async (world) => {
      expect(unwarned.map(nudged)).toEqual([false, false, false]);
      expect((await endOf(world, "wakes")).at(-1)).toEqual(["system", "autonomous", "[This wake reached its limit of 2 hours, and Shore stopped it here.]"]);
    },
    { wrapUpRounds: 0 },
  );
});

test("a schedule that comes due once a wake has been told to wrap up isn't handed to it and gets a wake of its own, while word that the user wrote still reaches it", async () => {
  const seen: SidecarRequest[] = [];
  let ring: ChatWorld | undefined;
  const fire = (name: string): unknown => ring?.runtime.autonomy.wakeFor("ada", { name, reason: `The ${name}.`, at: Date.now(), file: `${name}.md`, thread: "ring" });
  const lastTurn = (request: SidecarRequest | undefined): string =>
    request?.messages.at(-1)?.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n") ?? "";
  await wokenInRing(
    () => {
      if (seen.length === 1) expect(fire("overture")).toBe("handed");
      if (seen.length === 2) expect(fire("encore")).toBe("handed");
      if (seen.length === 3) expect(fire("curtain")).toBe("handed");
      if (seen.length === 4) ring?.runtime.autonomy.onUserActivityElsewhere("ada", Date.now());
      return { minutes: 1, blocks: READ_SOUL };
    },
    seen,
    undefined,
    async (world) => {
      expect(seen.map(nudged)).toEqual([false, false, true, false, false]);
      expect(lastTurn(seen[1])).toContain('[Your schedule "overture" came due at ');
      const told = seen.map(textOf).join("\n");
      expect(told).not.toContain("encore");
      expect(told).not.toContain("curtain");
      expect(lastTurn(seen[3])).not.toContain("has just written to you");
      expect(lastTurn(seen[4])).toContain("User has just written to you");

      await world.runtime.autonomy.runDue();
      expect(seen.length).toBeGreaterThan(5);
      expect(required(seen[5]).messages).toHaveLength(1);
      const opener = lastTurn(seen[5]);
      expect(opener).toStartWith("[wake]\n\nNothing has been said in this thread yet.\n\n[Your last wake here used up its rounds of tool use and was stopped at ");
      expect(opener).toContain(", after 5 rounds, before it had finished. Nothing from it was sent to User. Whatever it had already changed with its tools is still in place.]\n\n[User last wrote to you ");
      expect(opener).toContain('[Your schedule "encore" came due at ');
      expect(opener).toContain('[Your schedule "curtain" came due at ');
      expect(opener).not.toContain("overture");
      expect(world.runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").map((event) => event.detail)).toEqual([
        'Woken in "ring" by trigger "show"',
        'Woken in "ring" by trigger "encore", "curtain"',
      ]);
    },
    { maxToolRounds: 2, started: (world) => { ring = world; } },
  );
});
