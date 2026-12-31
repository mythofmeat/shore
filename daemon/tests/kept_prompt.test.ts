import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { characterDataDir } from "../src/config/dirs.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { keepSnapshotFile, KEPT_PROMPTS, readPromptSnapshot } from "../src/memory/deferred_edits.ts";
import type { ThreadPromptView } from "../src/protocol/operations.ts";
import { startRuntimeClocks } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { required } from "../src/util/required.ts";
import { afterFirstChat, type ChatWorld } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { eventsForResponse } from "./support/stream.ts";

const NOW = Date.parse("2026-11-27T10:00:00Z");
const HOUR = 3_600_000;
const KEY = "SHORE_TEST_KEPT_PROMPT_KEY";

afterEach(() => {
  setSystemTime();
  restoreTestEnv();
});

interface Claude extends ChatWorld {
  sent: SidecarRequest[];
  system: () => string;
  last: () => string;
  shown: () => Promise<ThreadPromptView>;
  command: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  remember: (text: string) => Promise<void>;
}

const textsOf = (request: SidecarRequest): string[] => request.messages.map((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n\n"));

async function onClaude(run: (world: Claude) => Promise<void>, first = "claude-opus-5-5", tools: string[] = [], keptWarm = false): Promise<void> {
  const sent: SidecarRequest[] = [];
  const respond = (request: SidecarRequest): GenerateResponse => {
    sent.push(structuredClone(request));
    return {
      model: request.model, content: "Noted.", content_blocks: [{ type: "thinking", thinking: "hm", signature: `sig-${String(sent.length)}` }, { type: "text", text: "Noted." }], finish_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: keptWarm ? 4096 : 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    };
  };
  const provider: SidecarProvider = { generate: async (request) => respond(request), stream: async function* (request) { yield* eventsForResponse(respond(request)); } };
  setSystemTime(new Date(NOW));
  await afterFirstChat({
    name: "kept-prompt", keyEnv: KEY, provider, tools, models: ["fixture", "opus-5-6"],
    model: { modelId: first, ...(keptWarm ? { cacheKeepalive: { kind: "every", interval: ConfigDuration.fromSecs(55 * 60) }, cacheKeepalivePings: 3 } : {}) },
    ...(keptWarm ? { started: (runtime) => startRuntimeClocks(runtime).stop } : {}),
    tune: (app) => { app.prompt.unshift({ file: "older.md", model: "opus-5-5|fixture" }, { file: "newer.md", model: "opus-5-6" }); },
    prepare: async (workspace) => {
      const config = join(workspace, "..", "..", "..");
      await writeFile(join(config, "older.md"), "Written for the older model.");
      await writeFile(join(config, "newer.md"), "Written for the newer model.");
      await writeFile(join(workspace, "MEMORY.md"), "# Beans\nSown on the 20th.\n# Lamp\nTrimmed.");
    },
  }, async (world) => {
    const deps = buildCommandPathDeps({
      runtime: world.runtime, autonomy: new TurnAutonomyBridge(world.runtime.autonomy), diagnostics: new Diagnostics(), router: new SessionRouter(),
      handshake: DEFAULT_HANDSHAKE, providers: world.runtime.providers, env: { [KEY]: "fixture-key" },
    });
    const command = async (name: string, args: Record<string, unknown>) => {
      const frame = await dispatchCommand(deps, { name, args }, {
        session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main" },
        rid: name, kind: "command",
      });
      expect(frame).toMatchObject({ type: "command_output", name });
      return (frame as { data: unknown }).data;
    };
    await run({
      ...world, sent, command,
      system: () => (sent.at(-1)?.system ?? []).map(({ text }) => text).join("\n\n"),
      last: () => textsOf(required(sent.at(-1))).at(-1) ?? "",
      shown: async () => await command("thread_prompt", { name: "main" }) as ThreadPromptView,
      remember: async (text) => { await writeFile(join(world.workspace, "MEMORY.md"), text); },
    });
  });
}

const continues = (earlier: SidecarRequest | undefined, later: SidecarRequest | undefined): boolean =>
  JSON.stringify(later?.messages.slice(0, earlier?.messages.length)) === JSON.stringify(earlier?.messages) && JSON.stringify(later?.system) === JSON.stringify(earlier?.system);

const partsOf = (view: ThreadPromptView) => view.parts.map(({ label, text }) => ({ label, text }));

const keptIn = (world: ChatWorld): string[] => [...readPromptSnapshot(characterDataDir(world.config.dirs.data, "ada"), "main").keys()].filter((name) => name.startsWith(KEPT_PROMPTS));

describe("a thread on a Claude model", () => {
  test("has its prompt kept once, with its first message, and is told what changed after a pause from that first one on", async () => {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      await onClaude(async (world) => {
        expect(keptIn(world)).toEqual([`${KEPT_PROMPTS}anthropic`]);
        const engine = await world.runtime.registry.getOrCreate("ada", "main");
        await engine.deleteMessages(engine.messages().slice(1).map((message) => message.msg_id));
        expect(engine.messages()).toHaveLength(1);
        await world.remember("# Beans\nPicked today.\n# Lamp\nTrimmed.");
        await world.runtime.registry.createThread("ada", "aside", { label: "Lamp oil" });
        setSystemTime(new Date(NOW + 2 * HOUR));
        await world.say("back");
        expect(world.last(), "a thread made since isn't told of").not.toContain("recent_threads:");
        expect(world.last()).not.toContain("Lamp oil");
        expect(world.last()).toContain("- Sown on the 20th.\n+ Picked today.");
        expect(keptIn(world)).toHaveLength(1);
      });
      expect(warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("could not keep"))).toEqual([]);
    } finally {
      warned.mockRestore();
    }
  });

  test("keeps the prompt it started with when it moves to another Claude model, while a new thread gets that model's own", async () => {
    await onClaude(async ({ runtime, say, sent, system }) => {
      expect(system()).toContain("Written for the older model.");
      await runtime.registry.setThreadModel("ada", "main", "chat.opus-5-6");
      await say("still there?");
      expect(sent.at(-1)?.model).toBe("claude-opus-5-6");
      expect(continues(sent.at(-2), sent.at(-1))).toBe(true);

      await runtime.registry.createThread("ada", "fresh", { chat_model: "chat.opus-5-6" });
      await say("hello", "fresh");
      expect(system()).toContain("Written for the newer model.");
      expect(system()).not.toContain("Written for the older model.");
    });
  });

  test("keeps it after a long pause too, and is told once, with the next message, which lines of its files changed", async () => {
    await onClaude(async ({ say, sent, last, remember }) => {
      await remember("# Beans\nPicked today.\n# Lamp\nTrimmed.");
      await say("a moment later");
      expect(last()).not.toContain("Picked today.");

      setSystemTime(new Date(NOW + 2 * HOUR));
      await say("back");
      expect(last()).toMatch(/^\[2 hours later · [^\]]*\]\n\n\[Changes since your system prompt was written \("-" removed, "\+" added\):\n\nMEMORY\.md:\n {2}# Beans\n- Sown on the 20th\.\n\+ Picked today\.\]\n\nback$/);
      expect(continues(sent.at(-2), sent.at(-1))).toBe(true);

      await say("and now?");
      expect(last()).toBe("and now?");
      expect(continues(sent.at(-2), sent.at(-1))).toBe(true);

      setSystemTime(new Date(NOW + 5 * HOUR));
      await say("back again");
      expect(last()).toMatch(/^\[3 hours later · [^\]]*\]\n\nback again$/);

      await remember("# Beans\nPicked today.\n# Lamp\nLit.");
      setSystemTime(new Date(NOW + 8 * HOUR));
      await say("evening");
      expect(last()).toContain("MEMORY.md:\n  # Lamp\n- Trimmed.\n+ Lit.]");
      expect(last()).not.toContain("Picked today.");
      expect(continues(sent[0], sent.at(-1))).toBe(true);
    });
  });

  test("is told again when the message that told it is gone", async () => {
    await onClaude(async ({ runtime, say, last, remember }) => {
      await remember("# Beans\nPicked today.\n# Lamp\nTrimmed.");
      setSystemTime(new Date(NOW + 2 * HOUR));
      await say("back");
      const engine = await runtime.registry.getOrCreate("ada", "main");
      await engine.deleteMessages(engine.messages().slice(-2).map((message) => message.msg_id));
      await say("back, once more");
      expect(last()).toContain("- Sown on the 20th.\n+ Picked today.]\n\nback, once more");
    });
  });

  test("is sent nothing that its prompt doesn't show, with tools and without, in a new thread and in one whose prompt was kept while Shore still added blocks of its own at the end", async () => {
    for (const tools of [[], ["bash", "read"]]) {
      await onClaude(async ({ config, say, sent, shown }) => {
        const shell = tools.length > 0 ? ["shell", "text_before_tools"] : [];
        const system = () => (sent.at(-1)?.system ?? []).map(({ label, text }) => ({ label, text }));
        expect(partsOf(await shown())).toEqual(system());
        expect(system().map(({ label }) => label).slice(-2).filter((label) => shell.includes(label ?? ""))).toEqual(shell);

        const data = characterDataDir(config.dirs.data, "ada");
        const name = `${KEPT_PROMPTS}anthropic`;
        const kept = JSON.parse(required(readPromptSnapshot(data, "main").get(name))) as { parts: unknown[] };
        keepSnapshotFile(data, "main", name, JSON.stringify({ ...kept, parts: kept.parts.slice(0, 1), extra: [{ label: "shell", text: "The shell as it was." }] }));
        await say("still there?");
        expect(system().map(({ label }) => label)).toEqual(["older.md", "shell"]);
        expect(partsOf(await shown())).toEqual(system());
      }, "claude-opus-5-5", tools);
    }
  });

  test("shows the prompt it really sends, marks what has changed since, and gets a new one when it is refreshed", async () => {
    await onClaude(async ({ runtime, say, shown, system, remember, command, last }) => {
      await runtime.registry.setThreadModel("ada", "main", "chat.opus-5-6");
      await remember("# Beans\nPicked today.");
      setSystemTime(new Date(NOW + 2 * HOUR));
      const marks = (view: ThreadPromptView) => view.parts.flatMap(({ label, changed }) => changed ? [label] : []);
      const before = await shown();
      expect([before.kept, marks(before)]).toEqual([true, ["older.md", "MEMORY.md"]]);
      await say("back");
      expect((await shown()).parts.map(({ text }) => text).join("\n\n")).toBe(system());

      await command("thread_prompt_refresh", { name: "main" });
      const fresh = await shown();
      expect(marks(fresh)).toEqual([]);
      await say("and now?");
      expect(system()).toContain("Written for the newer model.");
      expect(system()).toContain("Picked today.");
      expect(last()).toBe("and now?");
    });
  });
});

test("a long pause that keepalive has bridged leaves a thread's prompt as it was, on any model, with nothing added to the message, and that is what is shown before it is sent", async () => {
  for (const model of ["claude-opus-5-5", "fixture"]) {
    await onClaude(async ({ runtime, say, sent, system, last, remember, shown }) => {
      await remember("# Beans\nPicked today.");
      for (const minutes of [55, 110]) {
        setSystemTime(new Date(NOW + minutes * 60_000));
        await runtime.keepalive.tick();
      }
      expect(sent.map((request) => request.context?.call_type)).toEqual(["message", "keepalive", "keepalive"]);
      setSystemTime(new Date(NOW + 2 * HOUR));
      const before = await shown();
      await say("back");
      expect(system()).toContain("Sown on the 20th.");
      expect(system()).not.toContain("Picked today.");
      expect(before.parts.map(({ text }) => text).join("\n\n")).toBe(system());
      expect(last()).toMatch(/^\[2 hours later · [^\]]*\]\n\nback$/);
    }, model, [], true);
  }
});

test("compacting a thread gives its next message the files of its prompt as they are now, on any model", async () => {
  for (const model of ["claude-opus-5-5", "fixture"]) {
    await onClaude(async ({ say, system, last, remember, command }) => {
      await remember("# Beans\nPicked today.");
      await say("a moment later");
      expect(system()).toContain("Sown on the 20th.");
      await command("compact", { keep_turns: 1, handover: false });
      await say("and now?");
      expect(system()).toContain("Picked today.");
      expect(system()).not.toContain("Sown on the 20th.");
      expect(last()).toBe("and now?");
    }, model);
  }
});

test("a thread on any other model still has its prompt refreshed by a long pause, with nothing added to the message", async () => {
  await onClaude(async (world) => {
    const { say, system, last, remember, shown } = world;
    await remember("# Beans\nPicked today.");
    setSystemTime(new Date(NOW + 2 * HOUR));
    await say("back");
    expect(system()).toContain("Picked today.");
    expect(last()).toMatch(/^\[2 hours later · [^\]]*\]\n\nback$/);
    expect([(await shown()).kept, keptIn(world)]).toEqual([undefined, []]);
  }, "fixture");
});
