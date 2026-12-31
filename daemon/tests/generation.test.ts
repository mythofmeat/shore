import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { MAIN_THREAD, threadDataDir } from "../src/config/dirs.ts";
import { INTERRUPTED_REPLY_NOTE } from "../src/engine/interrupted_note.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";

import { emptyCatalog, NO_CHAT_MODELS_MESSAGE } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { toolResultText, type SidecarProvider, type SidecarRequest, type StreamEvent } from "../src/llm/types.ts";
import { applyIntermediateMessages, generationEngine, OrderedDelivery, runGeneration, type GenerationDeps } from "../src/handler/generation.ts";
import type { ImageUpload } from "../src/protocol/client.ts";
import { AbortError } from "../src/llm/abort.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { countImageBlocks, readLearnedImageSupport } from "../src/llm/image_support.ts";
import { sentPicturesDir } from "../src/storage/sent_pictures.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { sizedImage } from "./support/sized_image.ts";
import { testTmp } from "./support/tmp.ts";
import { createThread } from "../src/engine/threads.ts";
import { recordedTurns, WorkspaceRecorder, workspaceTurnsFor, type WorkspaceTurns } from "../src/tools/workspace_turns.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { outsideConversation, withConversation } from "../src/engine/lifecycle.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import type { AttachmentUploads } from "../src/handler/attachment_uploads.ts";
import { until } from "./support/until.ts";
import * as context from "../src/handler/context.ts";
import * as deferred from "../src/memory/deferred_edits.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { conversationOf, readConversation, writeConversation } from "../src/storage/conversations.ts";
import { askedFor } from "../src/engine/marks.ts";
import { required } from "../src/util/required.ts";
import { shoreLog } from "../src/log.ts";
import type { SelfActions } from "../src/tools/self_actions.ts";
import { testUploads } from "./support/uploads.ts";

afterAll(restoreTestEnv);

const MODEL_KEY_ENV = "SHORE_FIXTURE_API_KEY";

async function loadedConfig(withModel: boolean, tools: string[] = [], kept?: string): Promise<LoadedConfig> {
  const root = kept ?? await mkdtemp(testTmp("shore-gen-"));
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const d of Object.values(dirs)) await mkdir(d, { recursive: true });
  const app = promptedAppConfig();
  app.tools.enabled = tools;
  app.chat.max_retries = 0;
  const models = emptyCatalog();
  if (withModel) {
    models.chat.set("chat.fixture", {
      name: "fixture",
      qualifiedName: "chat.fixture",
      category: "chat",
      providerKey: "anthropic",
      sdk: "anthropic",
      modelId: "claude-fixture",
      apiKeyEnv: MODEL_KEY_ENV,
      maxContextTokens: 200_000,
      maxOutputTokens: 4096,
      maxToolRounds: 4,
    });
    app.chat.model = "fixture";
  }
  return { app, models, providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
}

function deps(config: LoadedConfig, engine: ReturnType<typeof generationEngine>, provider: SidecarProvider, emitted: ServerMessage[]): GenerationDeps {
  return {
    registry: {
      getOrCreate: async () => engine,
      effectiveConfig: () => config,
      listThreads: () => [{ id: "main", created_at: "2026-09-03T00:00:00.000Z" }],
    },
    dataDir: config.dirs.data,
    uploads: testUploads(),
    providers: { anthropic: provider },
    autonomy: {
      ensureState: () => false,
      needsActivityBackfill: () => false,
      backfillActivity: () => {},
      onUserMessage: () => {},
      notifyLastRequest: () => {},
    },
    notifier: { notifyUnread: () => {} } as unknown as GenerationDeps["notifier"],
    diagnostics: { key_fallbacks: { push: () => {} } },
    emitEvent: (m) => emitted.push(m),
    mcpRegistry: { toolDefsFiltered: () => [], call: async () => undefined },
    newlyCrossedUsageBudgetWarnings: async () => [],
    newlyCrossedPlanLimitWarnings: async () => [],
    now: () => "2026-01-01T00:00:00-05:00",
    newMessageId: () => `m_${crypto.randomUUID()}`,
    sleep: async () => {},
  };
}

interface Turn {
  history: Message[];
  regen: boolean;
  events: StreamEvent[];
  tools?: string[];
  toolRound?: ContentBlock[];
  seed?: (turns: WorkspaceTurns) => Promise<void>;
  sideThreads?: string[];
  during?: (turns: WorkspaceTurns) => Promise<void>;
  thread?: string;
  rid?: string;
  sent?: ServerMessage[];
  provider?: SidecarProvider;
  maxRetries?: number;
  twoKeys?: boolean;
  warnOnFallback?: boolean;
  configure?: (config: LoadedConfig) => void;
  adjust?: (generation: GenerationDeps) => void;
  text?: string;
  pictures?: ImageUpload[];
  takesPictures?: boolean;
  accepted?: () => Promise<void>;
  signal?: AbortSignal;
  send?: (frame: ServerMessage) => Promise<void>;
  seen?: SidecarRequest[];
  root?: string;
}

const SPARE_KEY_ENV = "SHORE_FIXTURE_SPARE_API_KEY";

async function runTurn(turn: Turn): Promise<{ error?: string; dataDir: string }> {
  const loaded = await loadedConfig(true, turn.tools, turn.root);
  if (turn.maxRetries !== undefined) loaded.app.chat.max_retries = turn.maxRetries;
  const fixture = loaded.models.chat.get("chat.fixture");
  if (fixture !== undefined && turn.takesPictures !== undefined) fixture.supportsImages = turn.takesPictures;
  const config: LoadedConfig = turn.twoKeys === true
    ? { ...loaded, providers: ProviderRegistry.fromSection({ anthropic: { keys: [{ name: "primary", api_key_env: MODEL_KEY_ENV, warn_on_fallback: turn.warnOnFallback === true }, { name: "spare", api_key_env: SPARE_KEY_ENV }] } }) }
    : loaded;
  turn.configure?.(config);
  setTestEnv(MODEL_KEY_ENV, "fixture-key");
  setTestEnv(SPARE_KEY_ENV, "spare-key");
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "ada system prompt");
  await mkdir(join(config.dirs.data, "ada", "threads", "main"), { recursive: true });
  for (const id of turn.sideThreads ?? []) await createThread(config.dirs.data, "ada", id, "2026-01-01T00:00:00Z");
  const turns = workspaceTurnsFor(config.dirs, "ada");
  await turn.seed?.(turns);
  if (turn.history.length > 0) {
    writeConversation(conversationOf(config.dirs.data, "ada", turn.thread ?? MAIN_THREAD), turn.history.map((m) => `${JSON.stringify(m)}\n`).join(""));
  }

  const provider: SidecarProvider = {
    async *stream(request) {
      turn.seen?.push(request);
      await turn.during?.(turns);
      yield* turn.events;
    },
    generate: () => {
      throw new Error("no turn here generates");
    },
  };
  const round = turn.toolRound;
  if (round !== undefined) {
    provider.streamWithTools = async function* (_req, phase) {
      await turn.during?.(turns);
      await phase.recordTurn("assistant", round);
      for (const block of round) {
        if (block.type === "tool_use") await phase.runTool({ id: block.id, name: block.name, input: block.input });
      }
      yield* turn.events;
    };
  }

  const engine = generationEngine(await ConversationEngine.load("ada", config.dirs.data, undefined, turn.thread ?? MAIN_THREAD));
  try {
    const generation = deps(config, engine, turn.provider ?? provider, []);
    turn.adjust?.(generation);
    await runGeneration(generation, {
      meta: { session: { clientId: 1, sessionId: 1, clientType: "test-client", clientName: "test-1", capabilities: ["streaming"], selectedCharacter: "ada" }, rid: turn.rid ?? null, kind: "message" } as never,
      body: { rid: turn.rid ?? null, text: turn.regen ? "" : turn.text ?? "Leave me a note", stream: true, images: [], image_data: turn.pictures ?? [] },
      regen: turn.regen,
      charName: "ada",
      rid: turn.rid ?? null,
      send: turn.send ?? (async (frame) => { turn.sent?.push(frame); }),
      signal: turn.signal ?? new AbortController().signal,
      ...(turn.accepted === undefined ? {} : { accepted: turn.accepted }),
    });
    return { dataDir: config.dirs.data };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), dataDir: config.dirs.data };
  }
}

async function readBack(dataDir: string): Promise<readonly Message[]> {
  return (await ConversationEngine.load("ada", dataDir, undefined)).messages();
}

const usage = { input_tokens: 10, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
const timing = { total_ms: 10, time_to_first_token_ms: 2 };
const cutOffByStop = "The reply failed before this tool returned a result.";

describe("workspace turns", () => {
  const question: Message = {
    msg_id: "m_question", role: "user", content: "Leave me a note", images: [],
    content_blocks: [{ type: "text", text: "Leave me a note" }], timestamp: "2026-01-01T10:00:00-05:00",
  };
  const answer: Message = {
    msg_id: "m_answer", role: "assistant", content: "Done.", images: [],
    content_blocks: [{ type: "text", text: "Done." }], timestamp: "2026-01-01T10:00:01-05:00", version: "mv_old",
  };
  const reply: StreamEvent[] = [
    { type: "start", model: "claude-fixture" },
    { type: "text", text: "Here you go." },
    { type: "done", content: "Here you go.", finish_reason: "end_turn", usage, timing },
  ];
  const seedOldNote = async (turns: WorkspaceTurns): Promise<void> => {
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => await writeFile(join(turns.workspace, "note.md"), "from the old reply\n"));
    await recorder.settle("main", "mv_old");
  };

  test("a regenerate undoes the old reply's files before the new reply runs", async () => {
    let sawOldNote: boolean | undefined;
    let workspace = "";
    const run = await runTurn({
      history: [question, answer],
      regen: true,
      events: reply,
      seed: seedOldNote,
      tools: ["bash"],
      toolRound: [{ type: "tool_use", id: "tool_write", name: "bash", input: { command: "printf 'from the new reply' > other.md" } }],
      during: async (turns) => {
        workspace = turns.workspace;
        sawOldNote = existsSync(join(turns.workspace, "note.md"));
      },
    });
    expect(run.error).toBeUndefined();
    expect(sawOldNote).toBe(false);
    expect(existsSync(join(workspace, "note.md"))).toBe(false);
    expect(existsSync(join(workspace, "other.md"))).toBe(true);
    const turns = workspaceTurnsFor({ config: join(run.dataDir, "..", "config"), cache: join(run.dataDir, "..", "cache") }, "ada");
    const version = String((await readBack(run.dataDir)).filter((message) => message.role === "assistant").at(-1)?.version);
    expect(await recordedTurns(turns, "main", ["mv_old", version])).toEqual(["mv_old", version]);
  });

  test("a regenerate that fails puts the old reply's files back", async () => {
    let workspace = "";
    const run = await runTurn({
      history: [question, answer],
      regen: true,
      events: reply,
      seed: seedOldNote,
      during: async (turns) => {
        workspace = turns.workspace;
        throw new Error("provider down");
      },
    });
    expect(run.error).toContain("provider down");
    expect(readFileSync(join(workspace, "note.md"), "utf8")).toBe("from the old reply\n");
    expect((await readBack(run.dataDir)).map((message) => message.msg_id)).toEqual(["m_question", "m_answer"]);
  });
});

test("a tool round is kept as it is made, and a call that a stopped reply left unanswered has an error as its result", async () => {
  const stop = new AbortController();
  const call: ContentBlock[] = [{ type: "tool_use", id: "tool_interrupted", name: "activity", input: {} }];
  const run = await runTurn({
    history: [],
    regen: false,
    tools: ["*"],
    events: [],
    signal: stop.signal,
    provider: {
      async *stream() {
        yield* [];
        throw new Error("a tool reply streams with its tools");
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
      async *streamWithTools(_request, phase) {
        yield { type: "start", model: "claude-fixture" };
        await phase.recordTurn("assistant", call);
        stop.abort(new Error("stopped by the user"));
        throw new Error("stopped");
      },
    },
  });

  expect(run.error).toBeDefined();
  const raw = readConversation(conversationOf(run.dataDir, "ada", MAIN_THREAD)) ?? "";
  const durable = raw.trim().split("\n").map((line) => JSON.parse(line) as Message);
  expect(durable.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  expect(durable[1]?.content_blocks).toEqual(call);
  expect(durable[2]?.content_blocks).toEqual([{ type: "tool_result", tool_use_id: "tool_interrupted", content: cutOffByStop, is_error: true }]);
  const attempt = durable[1]?.attempt ?? "";
  expect(askedFor({ data: run.dataDir, character: "ada", thread: MAIN_THREAD }, [attempt])).toEqual(new Map([[attempt, "first"]]));

  const restarted = await ConversationEngine.load("ada", run.dataDir, undefined);
  expect(await restarted.recoverInterruptedToolLoop("the daemon was restarted")).toBe(0);
});

test("a reply stopped while a command runs keeps the results it has, and the next message carries one for the call it cut off too", async () => {
  const root = await mkdtemp(testTmp("shore-gen-stop-"));
  const calls: StreamEvent[] = [
    { type: "start", model: "claude-fixture" },
    { type: "tool_use", id: "tool_quick", name: "bash", input: { command: "echo watered" } },
    { type: "tool_use", id: "tool_slow", name: "bash", input: { command: "echo Bed 3; touch started; exec sleep 30" } },
    { type: "done", content: "", finish_reason: "tool_use", usage, timing },
  ];
  const stop = new AbortController();
  const sent: ServerMessage[] = [];
  const stopped = runTurn({ history: [], regen: false, tools: ["bash"], events: calls, root, signal: stop.signal, sent });
  await until(() => existsSync(join(root, "config", "characters", "ada", "workspace", "started")), "the slow command to start");
  await until(() => sent.some((frame) => frame.type === "tool_result" && frame.tool_id === "tool_quick"), "the quick command's result");
  stop.abort(new Error("stopped by the user"));
  expect((await stopped).error).toBeDefined();

  const seen: SidecarRequest[] = [];
  const words: StreamEvent[] = [{ type: "text", text: "Bed 3 is next." }, { type: "done", content: "Bed 3 is next.", finish_reason: "end_turn", usage, timing }];
  expect((await runTurn({ history: [], regen: false, tools: ["bash"], events: words, root, seen, text: "And now?" })).error).toBeUndefined();
  const results = seen[0]?.messages.flatMap((message) => message.content.flatMap((block) => block.type === "tool_result" ? [[block.tool_use_id, toolResultText(block.content), block.is_error]] : []));
  expect(results).toEqual([["tool_quick", expect.stringContaining("watered"), false], ["tool_slow", cutOffByStop, true]]);
});

test("a reply that reaches max_output_tokens is kept as far as it got, and a call it was still writing is shown as cut off, never runs and isn't sent with the next message", async () => {
  const root = await mkdtemp(testTmp("shore-gen-limit-"));
  const seen: SidecarRequest[] = [];
  const cut = (text: string, writing: StreamEvent[]): StreamEvent[] => [
    { type: "start", model: "claude-fixture" }, { type: "text", text }, ...writing,
    { type: "done", content: text, finish_reason: "max_tokens", usage, timing },
  ];
  const long = await runTurn({ history: [], regen: false, tools: ["bash"], root, seen, events: cut("First the south bed, then", []) });
  const calling = await runTurn({ history: [], regen: false, tools: ["bash"], root, seen, text: "Go on", events: cut("Let me look.", [
    { type: "tool_input", id: "tool_cut", name: "bash", text: '{"command":"cat beds.md' },
    { type: "tool_use", id: "tool_cut", name: "bash", input: {}, input_error: "Unterminated string", input_length: 23 },
  ]) });
  expect([long.error, calling.error, seen.length]).toEqual([undefined, undefined, 2]);
  expect((await readBack(join(root, "data"))).map((message) => [message.role, message.content_blocks, message.cut_off, message.failed])).toEqual([
    ["user", [{ type: "text", text: "Leave me a note" }], undefined, undefined],
    ["assistant", [{ type: "text", text: "First the south bed, then" }], undefined, undefined],
    ["user", [{ type: "text", text: "Go on" }], undefined, undefined],
    ["assistant", [{ type: "text", text: "Let me look." }], [{ name: "bash", input: { command: "cat beds.md" } }], undefined],
  ]);

  await runTurn({ history: [], regen: false, tools: ["bash"], root, seen, text: "And now?", events: cut("Bed 3.", []) });
  const next = JSON.stringify(seen[2]?.messages);
  expect([next.includes("Let me look."), next.includes("beds.md"), next.includes("tool_cut")]).toEqual([true, false, false]);
});

test("a finished call that its reply never came to run, at max_output_tokens or past max_tool_rounds, is shown as cut off and leaves no call without a result in the next message", async () => {
  const call = (id: string, path: string): StreamEvent[] => [
    { type: "tool_input", id, name: "read", text: JSON.stringify({ file_path: path }) },
    { type: "tool_use", id, name: "read", input: { file_path: path } },
  ];
  const half: StreamEvent[] = [
    { type: "tool_input", id: "tool_half", name: "read", text: '{"file_path":"be' },
    { type: "tool_use", id: "tool_half", name: "read", input: {}, input_error: "Unterminated string", input_length: 16 },
  ];
  const round = (finish_reason: string, content: string, ...events: StreamEvent[]): StreamEvent[] => [
    { type: "start", model: "claude-fixture" }, ...(content === "" ? [] : [{ type: "text" as const, text: content }]), ...events,
    { type: "done", content, finish_reason, usage, timing },
  ];
  const after = async (rounds: StreamEvent[][]) => {
    const root = await mkdtemp(testTmp("shore-gen-never-ran-"));
    const seen: SidecarRequest[] = [];
    const kept: unknown[] = [];
    const script = [...rounds, round("end_turn", "Bed 3.")];
    const turn = async (text: string) => await runTurn({
      history: [], regen: false, tools: ["read"], root, events: [], text,
      provider: {
        async *stream(request) { seen.push(structuredClone(request)); yield* script.shift() ?? []; },
        generate: () => { throw new Error("no turn here generates"); },
      },
      configure: (config) => { required(config.models.chat.get("chat.fixture")).maxToolRounds = 1; },
      adjust: (generation) => { generation.autonomy.notifyLastRequest = (_character, request) => { kept.push(request.messages); }; },
    });
    expect((await turn("Look at the beds")).error).toBeUndefined();
    const reply = (await readBack(join(root, "data"))).findLast((message) => message.role === "assistant");
    expect((await turn("And now?")).error).toBeUndefined();
    const open = (messages: unknown): string[] => {
      const blocks = (messages as { content: ContentBlock[] }[]).flatMap((message) => message.content);
      const answered = blocks.flatMap((block) => block.type === "tool_result" ? [block.tool_use_id] : []);
      return blocks.flatMap((block) => block.type === "tool_use" && !answered.includes(block.id) ? [block.id] : []);
    };
    return { blocks: reply?.content_blocks, cut: reply?.cut_off, open: [...open(kept[0]), ...open(seen.at(-1)?.messages)], ran: JSON.stringify(seen.at(-1)?.messages).includes("tool_ran") };
  };
  const first = { name: "read", input: { file_path: "beds.md" } };
  const words = [{ type: "text", text: "Let me look." }];
  expect(await after([round("max_tokens", "Let me look.", ...call("tool_whole", "beds.md"), ...half)]))
    .toMatchObject({ blocks: words, cut: [first, { name: "read", input: { file_path: "be" } }], open: [], ran: false });
  expect(await after([round("max_tokens", "Let me look.", ...call("tool_whole", "beds.md"))])).toMatchObject({ blocks: words, cut: [first], open: [] });
  expect(await after([round("tool_use", "First this.", ...call("tool_ran", "SOUL.md")), round("tool_use", "Let me look.", ...call("tool_whole", "beds.md"))]))
    .toMatchObject({ blocks: words, cut: [first], open: [], ran: true });
  expect(await after([round("tool_use", "First this.", ...call("tool_ran", "SOUL.md")), round("max_tokens", "", ...call("tool_whole", "beds.md"))]))
    .toMatchObject({ blocks: [], cut: [first], open: [], ran: true });
});

test("a reply that a change to its thread cuts off ends for that reason, whatever its provider makes of it, before the change is made", async () => {
  const root = await mkdtemp(testTmp("shore-gen-rewrite-"));
  let change: Promise<string[]> | undefined;
  const run = await runTurn({
    history: [], regen: false, events: [], root,
    provider: {
      async *stream(_request, signal) {
        yield { type: "start", model: "claude-fixture" };
        yield { type: "text", text: "Water the" };
        change = outsideConversation(async () => await withConversation(threadDataDir(join(root, "data"), "ada", MAIN_THREAD), "rewrite", async () => (await readBack(join(root, "data"))).map((message) => message.content)));
        expect(signal?.aborted).toBe(true);
        throw new AbortError();
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
    },
  });
  expect(run.error).toBe("Conversation was rewritten");
  expect(await change).toEqual(["Leave me a note"]);
});

test("a stopped reply ends as stopped when the result of the call it cut off can't be kept, and that is logged", async () => {
  const stop = new AbortController();
  const warned: unknown[][] = [];
  const run = await runTurn({
    history: [], regen: false, tools: ["*"], events: [], signal: stop.signal,
    provider: {
      async *stream() {
        yield* [];
        throw new Error("a tool reply streams with its tools");
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
      async *streamWithTools(_request, phase) {
        yield { type: "start", model: "claude-fixture" };
        await phase.recordTurn("assistant", [{ type: "tool_use", id: "tool_interrupted", name: "activity", input: {} }]);
        stop.abort(new Error("stopped by the user"));
        throw new Error("stopped");
      },
    },
    adjust: (generation) => {
      const registry = generation.registry;
      generation.registry = { ...registry, getOrCreate: async (name, thread) => {
        const engine = await registry.getOrCreate(name, thread);
        return { ...engine, appendMessage: async (message) => {
          if (message.content_blocks.some((block) => block.type === "tool_result")) throw new Error("the disk is full");
          await engine.appendMessage(message);
        } };
      } };
      generation.log = { warn: (...args) => { warned.push(args); } };
    },
  });
  expect(run.error).toBe("stopped by the user");
  expect((await readBack(run.dataDir)).map((message) => message.role)).toEqual(["user", "assistant"]);
  expect(warned).toEqual([["could not keep what a failed reply had streamed", { error: "the disk is full" }]]);
});

test("a regenerate stopped after its tools ran keeps the reply it was to replace beside the rounds it had made", async () => {
  const question: Message = {
    msg_id: "m_question", role: "user", content: "Leave me a note", images: [],
    content_blocks: [{ type: "text", text: "Leave me a note" }], timestamp: "2026-01-01T10:00:00-05:00",
  };
  const answer: Message = {
    msg_id: "m_answer", role: "assistant", content: "Done.", images: [],
    content_blocks: [{ type: "text", text: "Done." }], timestamp: "2026-01-01T10:00:01-05:00", attempt: "at_answer",
  };
  const stop = new AbortController();
  const look: ContentBlock[] = [{ type: "tool_use", id: "tool_look", name: "activity", input: {} }];
  const seen: ContentBlock[] = [{ type: "tool_result", tool_use_id: "tool_look", content: "quiet" }];
  const again: ContentBlock[] = [{ type: "tool_use", id: "tool_again", name: "activity", input: {} }];
  const run = await runTurn({
    history: [question, answer],
    regen: true,
    tools: ["*"],
    events: [],
    signal: stop.signal,
    provider: {
      async *stream() {
        yield* [];
        throw new Error("a tool reply streams with its tools");
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
      async *streamWithTools(_request, phase) {
        yield { type: "start", model: "claude-fixture" };
        await phase.recordTurn("assistant", look);
        await phase.recordTurn("user", seen);
        await phase.recordTurn("assistant", again);
        stop.abort(new Error("stopped by the user"));
        throw new Error("stopped");
      },
    },
  });

  expect(run.error).toBeDefined();
  const raw = readConversation(conversationOf(run.dataDir, "ada", MAIN_THREAD)) ?? "";
  const durable = raw.trim().split("\n").map((line) => JSON.parse(line) as Message);
  expect(durable.map((message) => [message.role, message.content_blocks])).toEqual([
    ["user", question.content_blocks], ["assistant", look], ["user", seen], ["assistant", again],
    ["user", [{ type: "tool_result", tool_use_id: "tool_again", content: cutOffByStop, is_error: true }]],
  ]);
  expect(durable[1]?.alternatives).toBeUndefined();
  const latest = durable[3];
  expect([latest?.alt_index, latest?.alt_count]).toEqual([1, 2]);
  expect(latest?.alternatives?.map((alternative) => [alternative.content, alternative.attempt])).toEqual([["Done.", "at_answer"], ["", latest?.attempt]]);
  const attempt = latest?.attempt ?? "";
  expect(askedFor({ data: run.dataDir, character: "ada", thread: MAIN_THREAD }, [attempt])).toEqual(new Map([[attempt, "reroll"]]));

  const restarted = await ConversationEngine.load("ada", run.dataDir, undefined);
  await restarted.selectAlt(latest?.msg_id ?? "", 0);
  expect(restarted.messages().map((message) => [message.role, message.content])).toEqual([["user", "Leave me a note"], ["assistant", "Done."]]);
});

describe("a reply in a thread that has more than the user's message and its answer", () => {
  const said = (msg_id: string, role: Message["role"], words: string): Message => ({
    msg_id, role, content: words, images: [], content_blocks: [{ type: "text", text: words }], timestamp: "2026-01-01T10:00:00-05:00",
  });
  const asked = said("m_asked", "user", "Which bed is dry?");
  const answered = said("m_answered", "assistant", "The south bed.");
  const instruction = said("m_instruction", "system", "Answer in one line.");
  const cutOff: Message[] = [
    { ...said("m_looked", "assistant", "Let me look."), content_blocks: [{ type: "text", text: "Let me look." }, { type: "tool_use", id: "tool_look", name: "read", input: { path: "beds.md" } }] },
    { ...said("m_found", "user", ""), content_blocks: [{ type: "tool_result", tool_use_id: "tool_look", content: "bed 3" }] },
    said("m_cut", "system", INTERRUPTED_REPLY_NOTE),
  ];
  const calling: StreamEvent[] = [
    { type: "text", text: "Checking." },
    { type: "tool_use", id: "tool_new", name: "bash", input: { command: "echo dry" } },
    { type: "done", content: "Checking.", finish_reason: "tool_use", usage, timing },
  ];
  const blocks = (message: Pick<Message, "content_blocks">): string[] => message.content_blocks.map((block) => block.type === "text" ? block.text : block.type);

  async function replying(history: Message[], { regen, usesTool = false, fails = false, stops = false }: { regen: boolean; usesTool?: boolean; fails?: boolean; stops?: boolean }) {
    const requests: string[][] = [];
    const stop = new AbortController();
    const sent: ServerMessage[] = [];
    const run = await runTurn({
      history, regen, text: "", tools: ["bash"], events: [], sent, signal: stop.signal,
      provider: {
        async *stream(request) {
          requests.push(request.messages.flatMap((message) => blocks({ content_blocks: message.content })));
          if (usesTool && requests.length === 1) { yield* calling; return; }
          yield { type: "text", text: "Bed 3." };
          if (fails) throw new Error("the model went away");
          if (stops) {
            stop.abort(new Error("stopped by the user"));
            throw new AbortError();
          }
          yield { type: "done", content: "Bed 3.", finish_reason: "end_turn", usage, timing };
        },
        generate: () => { throw new Error("no turn here generates"); },
      },
    });
    const messages = await readBack(run.dataDir);
    return { error: run.error, request: requests[0], kept: messages.map((message) => history.some((each) => each.msg_id === message.msg_id) ? message.msg_id : blocks(message)), messages, sent };
  }

  test("asked for again is sent what the first one was and takes its place, with an instruction added since kept after it, tools or not", async () => {
    const plain = await replying([asked, answered, instruction], { regen: true });
    expect([plain.error, plain.request, plain.kept]).toEqual([undefined, ["Which bed is dry?"], ["m_asked", ["Bed 3."], "m_instruction"]]);
    expect(plain.messages[1]?.alternatives?.map((alternative) => alternative.content)).toEqual(["The south bed.", "Bed 3."]);
    expect(plain.sent.flatMap((frame) => frame.type === "stream_start" ? [frame.replaces] : [])).toEqual([["m_answered", "m_instruction"]]);
    expect(plain.sent.flatMap((frame) => frame.type === "stream_end" ? [frame.msg_id] : [])).toEqual([plain.messages[1]?.msg_id]);

    const looking = await replying([asked, answered, instruction], { regen: true, usesTool: true });
    expect(looking.kept).toEqual(["m_asked", ["Checking.", "tool_use"], ["tool_result"], ["Bed 3."], "m_instruction"]);
    const failing = await replying([asked, answered, instruction], { regen: true, usesTool: true, fails: true });
    expect([failing.error, failing.kept]).toEqual(["the model went away", ["m_asked", ["Checking.", "tool_use"], ["tool_result"], ["Bed 3."], "m_instruction"]]);
  });

  test("stopped while it is writing keeps the tool calls it had made and their results but none of the words after them, and one asked for again that had made none leaves the earlier response as the only one", async () => {
    const looking = await replying([asked], { regen: false, usesTool: true, stops: true });
    expect([looking.error, looking.kept]).toEqual(["stopped by the user", ["m_asked", ["Checking.", "tool_use"], ["tool_result"]]]);
    const again = await replying([asked, answered, instruction], { regen: true, stops: true });
    expect([again.error, again.kept]).toEqual(["stopped by the user", ["m_asked", "m_answered", "m_instruction"]]);
    expect([again.messages[1]?.content, again.messages[1]?.alternatives?.length ?? 0]).toEqual(["The south bed.", 0]);
  });

  test("asked for when there was none is sent the instruction that follows the user's message, and comes after it", async () => {
    const run = await replying([asked, instruction], { regen: true, usesTool: true });
    expect([run.request, run.kept]).toEqual([["Which bed is dry?", "Answer in one line."], ["m_asked", "m_instruction", ["Checking.", "tool_use"], ["tool_result"], ["Bed 3."]]]);
    const again = await replying([asked, instruction, answered], { regen: true });
    expect([again.request, again.kept]).toEqual([["Which bed is dry?", "Answer in one line."], ["m_asked", "m_instruction", ["Bed 3."]]]);
  });

  test("that goes on from one a restart cut off comes after what was kept of that one, with the tools it uses and also when it fails", async () => {
    const whole = ["Which bed is dry?", "Let me look.", "tool_use", "tool_result", INTERRUPTED_REPLY_NOTE];
    const kept = ["m_asked", "m_looked", "m_found", "m_cut"];
    const plain = await replying([asked, ...cutOff], { regen: false });
    expect([plain.request, plain.kept]).toEqual([whole, [...kept, ["Bed 3."]]]);
    const looking = await replying([asked, ...cutOff], { regen: false, usesTool: true });
    expect([looking.request, looking.kept]).toEqual([whole, [...kept, ["Checking.", "tool_use"], ["tool_result"], ["Bed 3."]]]);
    const failing = await replying([asked, ...cutOff], { regen: false, usesTool: true, fails: true });
    expect([failing.error, failing.kept]).toEqual(["the model went away", [...kept, ["Checking.", "tool_use"], ["tool_result"], ["Bed 3."]]]);
  });

  test("asked for again after going on from one a restart cut off replaces all of it, and the words of both parts are kept as the earlier response", async () => {
    const run = await replying([asked, ...cutOff, answered, instruction], { regen: true });
    expect([run.request, run.kept]).toEqual([["Which bed is dry?"], ["m_asked", ["Bed 3."], "m_instruction"]]);
    expect(run.messages[1]?.alternatives?.map((alternative) => alternative.content)).toEqual(["Let me look.\nThe south bed.", "Bed 3."]);
  });
});

describe("a reply that fails partway", () => {
  const question: Message = {
    msg_id: "m_question", role: "user", content: "Leave me a note", images: [],
    content_blocks: [{ type: "text", text: "Leave me a note" }], timestamp: "2026-01-01T10:00:00-05:00",
  };
  const answer: Message = {
    msg_id: "m_answer", role: "assistant", content: "Done.", images: [],
    content_blocks: [{ type: "text", text: "Done." }], timestamp: "2026-01-01T10:00:01-05:00", attempt: "at_answer",
  };
  const failure = (message: string): StreamEvent => ({ type: "error", message, usage, timing, cause: new Error(message) });
  const halfway = (thinking: string, text: string): StreamEvent[] => [
    { type: "start", model: "claude-fixture" },
    { type: "thinking", text: thinking },
    { type: "text", text: "  " },
    { type: "text", text },
    failure("the model went away"),
  ];
  const emitted = (into: ServerMessage[]) => (generation: GenerationDeps): void => {
    generation.emitEvent = (message) => { into.push(message); };
  };

  test("is kept in its thread, marked failed with why, holding the thinking and words it had streamed, as a reply that is seen", async () => {
    const events: ServerMessage[] = [];
    const run = await runTurn({ history: [], regen: false, events: halfway("pondering", "Half of"), adjust: emitted(events) });
    expect(run.error).toContain("the model went away");
    const [, kept] = await readBack(run.dataDir);
    expect(kept).toMatchObject({
      role: "assistant",
      content: "Half of",
      content_blocks: [{ type: "thinking", thinking: "pondering" }, { type: "text", text: "  Half of" }],
      provider_key: "anthropic",
      model: "claude-fixture",
      failed: "the model went away",
      timestamp: "2026-01-01T00:00:00-05:00",
    });
    expect(kept?.attempt).toStartWith("at_");
    expect(askedFor({ data: run.dataDir, character: "ada", thread: MAIN_THREAD }, [kept?.attempt ?? ""])).toEqual(new Map([[kept?.attempt ?? "", "first"]]));
    const told = events.flatMap((event) => event.type === "new_message" ? [[event.origin, event.content, event.failed]] : []);
    expect(told).toStrictEqual([["user_input", "Leave me a note", undefined], ["assistant_reply", "Half of", "the model went away"]]);
  });

  test("is kept with the call it was still writing, which the next message never carries, even when that call is all there was", async () => {
    const writing: StreamEvent[] = [{ type: "tool_input", id: "t1", name: "bash", text: '{"command":"echo MARKER' }];
    const events: ServerMessage[] = [];
    const run = await runTurn({ history: [], regen: false, events: [{ type: "start", model: "claude-fixture" }, { type: "text", text: "Now." }, ...writing, failure("the model went away")], adjust: emitted(events) });
    const [, kept] = await readBack(run.dataDir);
    const cut_off = [{ name: "bash", input: { command: "echo MARKER" } }];
    expect(kept).toMatchObject({ content: "Now.", content_blocks: [{ type: "text", text: "Now." }], failed: "the model went away", cut_off });
    expect(events.flatMap((event) => event.type === "new_message" && event.origin === "assistant_reply" ? [event.cut_off] : [])).toEqual([cut_off]);

    const only = await runTurn({ history: [], regen: false, events: [{ type: "start", model: "claude-fixture" }, ...writing, failure("the model went away")] });
    const history = await readBack(only.dataDir);
    expect(history[1]).toMatchObject({ content: "", content_blocks: [], failed: "the model went away", cut_off });
    const seen: SidecarRequest[] = [];
    await runTurn({ history: [...history], regen: false, seen, events: [{ type: "start", model: "claude-fixture" }, { type: "done", content: "Again.", finish_reason: "end_turn", usage, timing }] });
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).toContain("Leave me a note");
    expect(JSON.stringify(seen)).not.toContain("MARKER");
  });

  test("because its call couldn't be recorded was never asked of the model, and says so and where the record should be", async () => {
    const seen: SidecarRequest[] = [];
    const blocker = join(await mkdtemp(testTmp("shore-no-ledger-")), "not-a-folder");
    await writeFile(blocker, "");
    const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const ledgerPath = join(blocker, "shore.db");
      const run = await runTurn({ history: [], regen: false, events: halfway("pondering", "Half of"), seen, adjust: (generation) => { generation.ledgerPath = ledgerPath; } });
      expect([run.error, seen.length]).toEqual([`refusing LLM call because the usage ledger is unavailable: ${ledgerPath}`, 0]);
      expect((await readBack(run.dataDir)).map((message) => [message.role, message.content])).toEqual([["user", "Leave me a note"]]);
    } finally {
      errors.mockRestore();
    }
  });

  test("that had streamed nothing, or was stopped, keeps nothing of itself", async () => {
    const nothing = await runTurn({ history: [], regen: false, events: [{ type: "start", model: "claude-fixture" }, failure("refused")] });
    expect(nothing.error).toContain("refused");
    expect((await readBack(nothing.dataDir)).map((message) => message.role)).toEqual(["user"]);

    const stop = new AbortController();
    const stopped = await runTurn({
      history: [], regen: false, signal: stop.signal,
      events: [{ type: "start", model: "claude-fixture" }, { type: "text", text: "Half of" }, failure("stopped")],
      during: async () => { stop.abort(new Error("stopped by the user")); },
    });
    expect(stopped.error).toBeDefined();
    expect((await readBack(stopped.dataDir)).map((message) => message.role)).toEqual(["user"]);
  });

  test("asked for again is kept as a new attempt beside the reply it was to replace, and the next attempt goes beside it in turn", async () => {
    const failed = await runTurn({ history: [question, answer], regen: true, events: halfway("again", "Second") });
    expect(failed.error).toContain("the model went away");
    const [, kept] = await readBack(failed.dataDir);
    expect([kept?.content, kept?.failed, kept?.alt_index, kept?.alt_count]).toEqual(["Second", "the model went away", 1, 2]);
    expect(kept?.alternatives?.map((alternative) => [alternative.content, alternative.failed])).toEqual([["Done.", undefined], ["Second", kept?.failed]]);

    const after = await runTurn({ history: [question, required(kept)], regen: true, events: [
      { type: "start", model: "claude-fixture" },
      { type: "text", text: "Third." },
      { type: "done", content: "Third.", finish_reason: "end_turn", usage, timing },
    ] });
    expect(after.error).toBeUndefined();
    const [, landed] = await readBack(after.dataDir);
    expect(landed?.failed).toBeUndefined();
    expect(landed?.alternatives?.map((alternative) => [alternative.content, alternative.failed])).toEqual([["Done.", undefined], ["Second", kept?.failed], ["Third.", undefined]]);
  });

  test("after its tools ran keeps their rounds, answers a call that never returned, and holds only what it streamed after the last round", async () => {
    const thinking: ContentBlock = { type: "thinking", thinking: "first look" };
    const call: ContentBlock = { type: "tool_use", id: "tool_read", name: "read", input: { file_path: "SOUL.md" } };
    const hanging: ContentBlock = { type: "tool_use", id: "tool_hanging", name: "read", input: { file_path: "NOTES.md" } };
    const provider: SidecarProvider = {
      async *stream() {
        yield* [];
        throw new Error("a tool reply streams with its tools");
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
      async *streamWithTools(_request, phase) {
        yield { type: "start", model: "claude-fixture" };
        yield { type: "thinking", text: "first look" };
        yield { type: "tool_use", id: "tool_read", name: "read", input: { file_path: "SOUL.md" } };
        await phase.recordTurn("assistant", [thinking, call]);
        await phase.recordTurn("user", [{ type: "tool_result", tool_use_id: "tool_read", content: "ada system prompt" }]);
        yield { type: "thinking", text: "and then" };
        yield { type: "tool_use", id: "tool_hanging", name: "read", input: { file_path: "NOTES.md" } };
        await phase.recordTurn("assistant", [{ type: "thinking", thinking: "and then" }, hanging]);
        yield { type: "thinking", text: "still waiting" };
        yield { type: "tool_use", id: "tool_never_kept", name: "read", input: {} };
        yield { type: "text", text: "Hm" };
        yield failure("agy went silent");
      },
    };
    const run = await runTurn({ history: [], regen: false, events: [], tools: ["read"], provider });
    expect(run.error).toContain("agy went silent");
    const thread = await readBack(run.dataDir);
    expect(thread.map((message) => [message.role, message.content_blocks.map((block) => block.type)])).toEqual([
      ["user", ["text"]],
      ["assistant", ["thinking", "tool_use"]],
      ["user", ["tool_result"]],
      ["assistant", ["thinking", "tool_use"]],
      ["user", ["tool_result"]],
      ["assistant", ["thinking", "text"]],
    ]);
    expect(thread[4]?.content_blocks).toEqual([{ type: "tool_result", tool_use_id: "tool_hanging", content: "The reply failed before this tool returned a result.", is_error: true }]);
    expect(thread[5]?.content_blocks).toEqual([{ type: "thinking", thinking: "still waiting" }, { type: "text", text: "Hm" }]);
    expect(thread[5]?.failed).toBe("agy went silent");
  });

  test("right after a round, with nothing streamed since, is still kept as failed", async () => {
    const run = await runTurn({
      history: [], regen: false, tools: ["read"],
      toolRound: [{ type: "tool_use", id: "tool_read", name: "read", input: { file_path: "SOUL.md" } }],
      events: [{ type: "start", model: "claude-fixture" }, failure("the model went away")],
    });
    expect(run.error).toContain("the model went away");
    const thread = await readBack(run.dataDir);
    expect(thread.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect([thread[3]?.content_blocks, thread[3]?.failed]).toEqual([[], "the model went away"]);
  });

  test("that can't be kept is still reported for why it failed, and what went wrong keeping it is logged", async () => {
    const warned: unknown[][] = [];
    const run = await runTurn({
      history: [], regen: false, events: halfway("pondering", "Half of"),
      adjust: (generation) => {
        const registry = generation.registry;
        generation.registry = { ...registry, getOrCreate: async (name, thread) => {
          const engine = await registry.getOrCreate(name, thread);
          return { ...engine, appendMessage: async (message) => {
            if (message.failed !== undefined) throw new Error("the disk is full");
            await engine.appendMessage(message);
          } };
        } };
        generation.log = { warn: (...args) => { warned.push(args); } };
      },
    });
    expect(run.error).toContain("the model went away");
    expect((await readBack(run.dataDir)).map((message) => message.role)).toEqual(["user"]);
    expect(warned).toEqual([["could not keep what a failed reply had streamed", { error: "the disk is full" }]]);
  });
});

test("a turn with no model configured leaves the conversation untouched", async () => {
  const config = await loadedConfig(false);
  await mkdir(join(config.dirs.data, "ada"), { recursive: true });
  const engine = generationEngine(await ConversationEngine.load("ada", config.dirs.data, undefined));
  const unreachable = () => {
    throw new Error("a turn with no model must not reach a provider");
  };
  const emitted: ServerMessage[] = [];
  const sent: ServerMessage[] = [];

  const run = runGeneration(deps(config, engine, { stream: unreachable, generate: unreachable }, emitted), {
    meta: { session: { sessionId: 1 } } as never,
    body: { rid: null, text: "hello", stream: true, images: [], image_data: [] },
    regen: false,
    charName: "ada",
    rid: null,
    send: async (m) => {
      sent.push(m);
    },
    signal: new AbortController().signal,
  });

  expect(await outcomeOf(run)).toThrow(NO_CHAT_MODELS_MESSAGE);
  expect(readConversation(conversationOf(config.dirs.data, "ada", MAIN_THREAD))).toBeUndefined();
  expect(engine.messages()).toEqual([]);
  expect(emitted).toEqual([]);
  expect(sent).toEqual([]);
});

test("a reply is offered Shore's tools that are on and the MCP tools the registry hands over, held to the model's max_tool_rounds, and with neither the request carries no tools and nothing is set up for them", async () => {
  const offered = async (tools: string[], mcp: { name: string; description: string; input_schema: Record<string, unknown> }[], capped = true): Promise<{ tools: string[] | undefined; setUps: number; rounds: number | undefined }> => {
    const config = await loadedConfig(true, tools);
    const model = config.models.chat.get("chat.fixture");
    if (model !== undefined && !capped) delete model.maxToolRounds;
    setTestEnv(MODEL_KEY_ENV, "fixture-key");
    const workspace = join(config.dirs.config, "characters", "ada", "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "SOUL.md"), "ada system prompt");
    await mkdir(join(config.dirs.data, "ada", "threads", "main"), { recursive: true });
    const events: StreamEvent[] = [
      { type: "start", model: "claude-fixture" },
      { type: "text", text: "Hello." },
      { type: "done", content: "Hello.", finish_reason: "end_turn", usage, timing },
    ];
    const seen: SidecarRequest[] = [];
    const provider: SidecarProvider = {
      async *stream(request) { seen.push(request); yield* events; },
      async *streamWithTools(request) { seen.push(request); yield* events; },
      generate: () => { throw new Error("no turn here generates"); },
    };
    const engine = generationEngine(await ConversationEngine.load("ada", config.dirs.data, undefined));
    let setUps = 0;
    await runGeneration({
      ...deps(config, engine, provider, []),
      mcpRegistry: { toolDefsFiltered: () => mcp, call: async () => undefined },
      tools: () => { setUps += 1; return {}; },
    }, {
      meta: { session: { clientId: 1, sessionId: 1, clientType: "test-client", clientName: "test-1", capabilities: ["streaming"], selectedCharacter: "ada" }, rid: null, kind: "message" } as never,
      body: { rid: null, text: "hello", stream: true, images: [], image_data: [] },
      regen: false,
      charName: "ada",
      rid: null,
      send: async () => {},
      signal: new AbortController().signal,
    });
    return { tools: seen[0]?.tools?.map((tool) => tool.name), setUps, rounds: seen[0]?.max_tool_rounds };
  };
  const find = { name: "mcp__search__find", description: "finds", input_schema: { type: "object", properties: {} } };
  expect(await offered([], [])).toEqual({ tools: undefined, setUps: 0, rounds: undefined });
  expect(await offered([], [find])).toEqual({ tools: ["mcp__search__find"], setUps: 1, rounds: 4 });
  expect(await offered(["read"], [])).toEqual({ tools: ["read"], setUps: 1, rounds: 4 });
  expect(await offered(["read"], [find])).toEqual({ tools: ["read", "mcp__search__find"], setUps: 1, rounds: 4 });
  expect(await offered(["read"], [], false)).toEqual({ tools: ["read"], setUps: 1, rounds: undefined });
});

describe("a reply's turn", () => {
  const answered: StreamEvent[] = [
    { type: "start", model: "claude-fixture" },
    { type: "text", text: "Here you go." },
    { type: "done", content: "Here you go.", finish_reason: "end_turn", usage, timing },
  ];

  test("its frames, its tools' frames and the turn its tools are handed carry the id of the request that asked for it", async () => {
    const sent: ServerMessage[] = [];
    const handed: (string | undefined)[] = [];
    const run = await runTurn({
      history: [], regen: false, rid: "r-1", sent, events: answered,
      tools: ["read"],
      toolRound: [{ type: "tool_use", id: "tool_read", name: "read", input: { file_path: "SOUL.md" } }],
      adjust: (generation) => { generation.tools = (_character, turn) => { handed.push(turn.rid); return {}; }; },
    });
    expect(run.error).toBeUndefined();
    const tagged = sent.flatMap((frame) => "rid" in frame ? [[frame.type, frame.rid]] : []);
    expect(tagged).toContainEqual(["tool_call", "r-1"]);
    expect(tagged).toContainEqual(["stream_chunk", "r-1"]);
    expect(tagged.filter(([, rid]) => rid !== "r-1")).toEqual([]);
    expect(handed).toEqual(["r-1"]);
  });

  test("one that fails in a way worth another try waits out the backoff before trying again", async () => {
    let calls = 0;
    const waits: number[] = [];
    const run = await runTurn({
      history: [], regen: false, events: [], maxRetries: 1,
      provider: {
        async *stream() {
          calls += 1;
          if (calls === 1) throw new Error("overloaded_error");
          yield* answered;
        },
        generate: () => {
          throw new Error("no turn here generates");
        },
      },
      adjust: (generation) => { generation.sleep = async (ms) => { waits.push(ms); }; },
    });
    expect(run.error).toBeUndefined();
    expect([calls, waits.length]).toEqual([2, 1]);
  });

  test("while it waits the user is told why and for how many seconds, never less than one", async () => {
    const exact = spyOn(Math, "random").mockReturnValue(0);
    try {
      const told = async (backoffMs: number, rid?: string) => {
        const sent: ServerMessage[] = [];
        let calls = 0;
        await runTurn({
          history: [], regen: false, events: [], maxRetries: 1, sent, ...(rid === undefined ? {} : { rid }),
          configure: (config) => { config.app.chat.retry_backoff = ConfigDuration.fromMillis(backoffMs); },
          provider: {
            async *stream() {
              calls += 1;
              if (calls === 1) throw new Error("overloaded_error");
              yield* answered;
            },
            generate: () => { throw new Error("no turn here generates"); },
          },
        });
        return sent.filter((frame) => frame.type === "provider_warning");
      };
      const warning = (seconds: number) => ({ type: "provider_warning" as const, message: `Temporary error (overloaded_error). Retrying in ${String(seconds)}s…` });
      expect(await told(1_500, "r-1")).toEqual([{ ...warning(2), rid: "r-1" }]);
      expect(await told(20)).toStrictEqual([warning(1)]);
    } finally {
      exact.mockRestore();
    }
  });

  test("its tools work in the thread the reply is in", async () => {
    const handed: (string | undefined)[] = [];
    const from: string[] = [];
    const run = await runTurn({
      history: [], regen: false, thread: "ring", events: answered, sideThreads: ["ring", "garden"],
      tools: ["bash"],
      toolRound: [{ type: "tool_use", id: "tool_hand", name: "bash", input: { command: "shore self reminder list" } }],
      adjust: (generation) => {
        generation.tools = (_character, turn) => {
          handed.push(turn.thread);
          return { self: (_name, thread) => { from.push(thread); return { reminders: () => [] } as unknown as SelfActions; } };
        };
      },
    });
    expect(run.error).toBeUndefined();
    expect(handed).toEqual(["ring"]);
    expect(from).toEqual(["ring"]);
  });

  test("a round its first key started before refusing the call is not kept when the spare key answers", async () => {
    let calls = 0;
    const run = await runTurn({
      history: [], regen: false, events: [], tools: ["read"], twoKeys: true,
      provider: {
        async *stream() {
          yield* [];
          throw new Error("a tool reply streams with its tools");
        },
        generate: () => {
          throw new Error("no turn here generates");
        },
        async *streamWithTools(_request, phase) {
          calls += 1;
          if (calls === 1) {
            await phase.recordTurn("assistant", [{ type: "tool_use", id: "tool_lost", name: "read", input: { file_path: "SOUL.md" } }]);
            throw { kind: "http_status", status: 401, body: "unauthorized" };
          }
          yield* answered;
        },
      },
    });
    expect([run.error, calls]).toEqual([undefined, 2]);
    expect((await readBack(run.dataDir)).map((message) => [message.role, message.content])).toEqual([["user", "Leave me a note"], ["assistant", "Here you go."]]);
  });

  test("a key refused for the spare one is noted for diagnostics with its status and the request's id, and the user is told only when the key asks to be", async () => {
    const fallBack = async (warnOnFallback: boolean): Promise<{ noted: unknown[]; warnings: ServerMessage[] }> => {
      const noted: unknown[] = [];
      const sent: ServerMessage[] = [];
      let calls = 0;
      const run = await runTurn({
        history: [], regen: false, rid: "r-7", events: [], twoKeys: true, warnOnFallback, sent,
        provider: {
          async *stream() {
            calls += 1;
            if (calls === 1) throw { kind: "http_status", status: 401, body: "unauthorized" };
            yield* answered;
          },
          generate: () => {
            throw new Error("no turn here generates");
          },
        },
        adjust: (generation) => { generation.diagnostics = { key_fallbacks: { push: (entry) => { noted.push(entry); } } }; },
      });
      expect(run.error).toBeUndefined();
      return { noted, warnings: sent.filter((frame) => frame.type === "provider_fallback_warning") };
    };

    const quiet = await fallBack(false);
    const [{ timestamp, ...noted } = {}] = quiet.noted as Record<string, unknown>[];
    expect(Number.isNaN(Date.parse(String(timestamp)))).toBe(false);
    expect([noted, quiet.noted.length]).toStrictEqual([{
      rid: "r-7", provider: "anthropic", model: "chat.fixture", character: "ada",
      from_key: "primary", to_key: "spare", kind: "invalid_key", status: 401, reason: "HTTP 401",
    }, 1]);
    expect(quiet.warnings).toEqual([]);

    const warned = await fallBack(true);
    expect(warned.warnings).toStrictEqual([{
      type: "provider_fallback_warning", rid: "r-7", provider: "anthropic", from_key: "primary", to_key: "spare",
      kind: "invalid_key", status: 401, message: "anthropic key \"primary\" was rejected. Continuing with fallback key \"spare\".",
    }]);
  });

  test("what the call is told about itself carries the request's id when there is one, the model's reasoning effort, off when its thinking is turned off, and where cache forensics go when they are on", async () => {
    let cache = "";
    const contextOf = async (turn: Partial<Turn>, effort?: string, forensics = false): Promise<SidecarRequest["context"]> => {
      const seen: SidecarRequest[] = [];
      const run = await runTurn({
        history: [], regen: false, events: answered, seen, ...turn,
        configure: (config) => {
          cache = config.dirs.cache;
          config.app.daemon.cache_forensics = forensics;
          const fixture = config.models.chat.get("chat.fixture");
          if (fixture !== undefined && effort !== undefined) fixture.reasoningEffort = effort;
        },
      });
      expect(run.error).toBeUndefined();
      return seen[0]?.context;
    };

    const plain = await contextOf({});
    expect(["rid" in (plain ?? {}), "forensics_dir" in (plain ?? {}), plain?.reasoning_effort]).toEqual([false, false, undefined]);

    const asked = await contextOf({ rid: "r-3" }, "off", true);
    expect([asked?.rid, asked?.reasoning_effort, asked?.forensics_dir]).toEqual(["r-3", "off", cache]);
    expect((await contextOf({}, "high"))?.reasoning_effort).toBe("high");
  });
});

describe("the frames of a reply", () => {
  const warning = (message: string): ServerMessage => ({ type: "provider_warning", rid: null, message });

  test("go out in the order they were sent, each send settling once its frame is out, and a failure to deliver names the first frame that was lost", async () => {
    const delivered: string[] = [];
    const delivery = new OrderedDelivery(async (frame) => {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      if (frame.type !== "provider_warning") return;
      if (frame.message.startsWith("lost")) throw new Error(frame.message);
      delivered.push(frame.message);
    });

    await delivery.send(warning("first"));
    expect(delivered).toEqual(["first"]);

    void delivery.send(warning("lost one"));
    void delivery.send(warning("lost two"));
    void delivery.send(warning("last"));
    const failure = await delivery.flush().then(() => undefined, (error: unknown) => error as Error);
    expect(failure?.message).toBe("failed to deliver one or more generation frames");
    expect((failure?.cause as Error | undefined)?.message).toBe("lost one");
    expect(delivered).toEqual(["first", "last"]);
  });
});

describe("the rounds a reply's tools ran", () => {
  const call: ContentBlock[] = [{ type: "tool_use", id: "tool_read", name: "read", input: {} }];
  const result: ContentBlock[] = [{ type: "tool_result", tool_use_id: "tool_read", content: "ok" }];
  const round: Message[] = [
    { msg_id: "m_call", role: "assistant", content: "", images: [], content_blocks: call, timestamp: "2026-01-01T00:00:00Z" },
    { msg_id: "m_result", role: "user", content: "", images: [], content_blocks: result, timestamp: "2026-01-01T00:00:01Z" },
  ];
  const request = (providerKey?: string): SidecarRequest => ({
    sdk: "anthropic", model: "claude-fixture", api_key: "k", messages: [], max_tokens: 10,
    ...(providerKey === undefined ? {} : { provider_key: providerKey }),
  } as unknown as SidecarRequest);

  test("are added to the request it was sent as, with the key it went to and the model that answered when either is known", () => {
    const named = request("anthropic");
    applyIntermediateMessages(named, round, "claude-answered");
    expect(named.messages).toStrictEqual([
      { role: "assistant", content: call, provider_key: "anthropic", model: "claude-answered" },
      { role: "user", content: result, provider_key: "anthropic", model: "claude-answered" },
    ]);

    const bare = request();
    applyIntermediateMessages(bare, round, "");
    expect(bare.messages).toStrictEqual([
      { role: "assistant", content: call },
      { role: "user", content: result },
    ]);
  });
});

describe("what a reply checks before it runs and leaves behind after", () => {
  const answered: StreamEvent[] = [
    { type: "start", model: "claude-fixture" },
    { type: "text", text: "Here you go." },
    { type: "done", content: "Here you go.", finish_reason: "end_turn", usage, timing },
  ];
  const question: Message = {
    msg_id: "m_question", role: "user", content: "Leave me a note", images: [],
    content_blocks: [{ type: "text", text: "Leave me a note" }], timestamp: "2025-12-31T10:00:00-05:00",
  };
  const answer: Message = {
    msg_id: "m_answer", role: "assistant", content: "Done.", images: [],
    content_blocks: [{ type: "text", text: "Done." }], timestamp: "2025-12-31T10:00:01-05:00", version: "mv_old",
  };
  const read: ContentBlock[] = [{ type: "tool_use", id: "tool_read", name: "read", input: { file_path: "SOUL.md" } }];
  const NOT_SENT = "chat.fixture does not accept images, so the attachment was not sent. Switch to a vision-capable model and send again.";
  const lamp = async (): Promise<ImageUpload> => ({ filename: "lamp.png", mime_type: "image/png", data: (await sizedImage(8, 8)).toString("base64") });
  const turnsDown = (): SidecarProvider => ({
    async *stream() {
      yield* [];
      throw new Error("this model does not support image input");
    },
    generate: () => {
      throw new Error("no turn here generates");
    },
  });
  const learned = (dataDir: string): boolean | undefined => readLearnedImageSupport(join(dataDir, "..", "cache"), "anthropic")["claude-fixture"];

  test("the one who sent a message is told once it is kept", async () => {
    let told = 0;
    const run = await runTurn({ history: [], regen: false, events: answered, accepted: async () => { told += 1; } });
    expect(run.error).toBeUndefined();
    expect(told).toBe(1);
  });

  test("a model said not to take pictures refuses a message with one before anything is kept, takes a message without, and one said to take them is sent them and told it may be", async () => {
    const refused = await runTurn({ history: [], regen: false, events: answered, takesPictures: false, pictures: [await lamp()] });
    expect(refused.error).toBe(NOT_SENT);
    expect(await readBack(refused.dataDir)).toEqual([]);

    const plain = await runTurn({ history: [], regen: false, events: answered, takesPictures: false });
    expect(plain.error).toBeUndefined();

    const seen: SidecarRequest[] = [];
    const taken = await runTurn({ history: [], regen: false, events: answered, takesPictures: true, pictures: [await lamp()], seen });
    expect(taken.error).toBeUndefined();
    expect(seen.map((request) => request.supports_images)).toEqual([true]);
    expect((await readBack(taken.dataDir)).map((message) => [message.role, message.images.length])).toEqual([["user", 1], ["assistant", 0]]);
  });

  test("a picture the user sends goes at the size and in the format that images.upload asks for", async () => {
    const seen: SidecarRequest[] = [];
    const run = await runTurn({
      history: [], regen: false, events: answered, takesPictures: true, seen,
      pictures: [{ filename: "bed.png", mime_type: "image/png", data: (await sizedImage(2000, 1000)).toString("base64") }],
      configure: (config) => { Object.assign(config.app.images.upload, { format: "webp", max_edge: 1000 }); },
    });
    expect(run.error).toBeUndefined();
    const sent = seen.flatMap((request) => request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "image" ? [block.source] : [])));
    const shown = await Promise.all(sent.map(async ({ media_type, data }) => {
      const { width, height, format } = await new Bun.Image(Buffer.from(data, "base64")).metadata();
      return [media_type, format, width, height];
    }));
    expect(shown).toEqual([["image/webp", "webp", 1000, 500]]);
  });

  test("a message waits for the files sent apart from it before its reply begins, so meanwhile its thread is free, and lets go of them afterwards", async () => {
    const root = await mkdtemp(testTmp("shore-gen-"));
    const thread = join(root, "data", "ada", "threads", "main");
    const uploads = testUploads();
    const [picture, notes] = [crypto.randomUUID(), crypto.randomUUID()];
    const taken: string[] = [];
    const run = runTurn({
      root, history: [], regen: false, events: answered, takesPictures: true,
      pictures: [{ filename: "lamp.png", upload: picture }, { filename: "notes.txt", upload: notes }],
      adjust: (generation) => { generation.uploads = { take: async (...from) => { taken.push(from[2]); return await uploads.take(...from); }, discard: async (...from) => { await uploads.discard(...from); } }; },
    });
    const lampPng = await sizedImage(8, 8);
    await uploads.receive("session-1", picture, new Blob([lampPng]).stream());
    await until(() => taken.length === 2, "the message to wait for its second file");
    expect(await withConversation(threadDataDir(join(root, "data"), "ada", "main"), "update", () => Promise.resolve("edited"))).toBe("edited");
    expect(existsSync(join(thread, "reply_running.json"))).toBe(false);
    await uploads.receive("session-1", notes, new Blob(["words"]).stream());
    expect((await run).error).toBeUndefined();
    const [sent] = await readBack(join(root, "data"));
    expect(sent?.images.map(({ name, sha256, file }) => [name, sha256, file])).toEqual([["lamp.png", sha256Hex(lampPng), undefined], ["notes.txt", sha256Hex(Buffer.from("words")), true]]);
    expect(readdirSync(uploads.directory)).toEqual([]);
  });

  test("a message whose file doesn't arrive, or that is stopped or whose thread is archived meanwhile, isn't kept, and lets go of what did arrive", async () => {
    const [here, missing] = [crypto.randomUUID(), crypto.randomUUID()];
    const pictures = [{ filename: "here.txt", upload: here }, { filename: "missing.txt", upload: missing }];
    const attempt = async (meanwhile: (uploads: AttachmentUploads, turn: { archived: boolean; stop: AbortController }) => unknown) => {
      const uploads = testUploads();
      const turn = { archived: false, stop: new AbortController() };
      const run = runTurn({
        history: [], regen: false, events: answered, pictures, signal: turn.stop.signal,
        adjust: (generation) => {
          generation.uploads = uploads;
          generation.registry.listThreads = () => [{ id: "main", created_at: "2026-09-03T00:00:00.000Z", ...(turn.archived ? { archived: "2026-09-04T00:00:00.000Z" } : {}) }];
        },
      });
      await uploads.receive("session-1", here, new Blob(["words"]).stream());
      await meanwhile(uploads, turn);
      const { error, dataDir } = await run;
      expect([await readBack(dataDir), readdirSync(uploads.directory)]).toEqual([[], []]);
      return error;
    };
    const cut = new ReadableStream<Uint8Array>({ pull: (controller) => { controller.error(Object.assign(new Error("closed"), { name: "AbortError" })); } });
    expect(await attempt(async (uploads) => { await rejectionOf(uploads.receive("session-1", missing, cut)); })).toBe("Upload of missing.txt failed: connection lost");
    expect(await attempt((_uploads, { stop }) => { stop.abort(); })).toBe("The operation was aborted.");
    expect(await attempt(async (uploads, turn) => { turn.archived = true; await uploads.receive("session-1", missing, new Blob(["late"]).stream()); })).toContain("archived");
  });

  test("a model that turns pictures down when sent one is remembered as taking none, whatever it was said to take, and the sender is told the picture wasn't sent", async () => {
    const unknown = await runTurn({ history: [], regen: false, events: [], provider: turnsDown(), pictures: [await lamp()] });
    expect(unknown.error).toBe(NOT_SENT);
    expect(learned(unknown.dataDir)).toBe(false);

    const declared = await runTurn({ history: [], regen: false, events: [], provider: turnsDown(), takesPictures: true, pictures: [await lamp()] });
    expect(declared.error).toBe(NOT_SENT);
  });

  test("a model that turns a picture down while it has its tools is remembered as taking none too", async () => {
    const run = await runTurn({
      history: [], regen: false, events: [], tools: ["read"], pictures: [await lamp()],
      provider: {
        async *stream() {
          yield* [];
          throw new Error("a tool reply streams with its tools");
        },
        generate: () => {
          throw new Error("no turn here generates");
        },
        async *streamWithTools() {
          yield* [];
          throw new Error("this model does not support image input");
        },
      },
    });
    expect(run.error).toBe(NOT_SENT);
    expect(learned(run.dataDir)).toBe(false);
  });

  test("a model that turns a picture down while it has its tools is asked again without it, and its reply is kept", async () => {
    const asked: number[] = [];
    const sent: ServerMessage[] = [];
    const run = await runTurn({
      history: [], regen: false, events: [], tools: ["read"], pictures: [await lamp()], sent,
      provider: {
        stream: () => { throw new Error("a tool reply streams with its tools"); },
        generate: () => { throw new Error("no turn here generates"); },
        async *streamWithTools(request) {
          asked.push(countImageBlocks(request.messages));
          if (asked.length === 1) throw new Error("this model does not support image input");
          yield* answered;
        },
      },
    });
    expect([run.error, asked, learned(run.dataDir)]).toEqual([undefined, [1, 0], false]);
    expect(sent.flatMap((frame) => frame.type === "provider_warning" ? [frame.message] : [])).toEqual(["anthropic/claude-fixture does not accept images; 1 image(s) omitted from this request. Original images remain in conversation history."]);
    expect((await readBack(run.dataDir)).map((message) => [message.role, message.images.length])).toEqual([["user", 1], ["assistant", 0]]);
  });

  test("a model that turns a picture down though its provider lists it as taking them is sent no other: the next one is refused before anything is kept, and a message without one says what the model takes", async () => {
    const root = await mkdtemp(testTmp("shore-gen-"));
    await writeCache(cachePath(join(root, "cache"), "anthropic"), {
      version: CACHE_VERSION, provider_key: "anthropic", fetched_at: "2026-01-01T00:00:00Z",
      models: [{ provider_key: "anthropic", model_id: "claude-seer", sdk: "anthropic", supports_images: true, discovered_at: "2026-01-01T00:00:00Z" }],
    });
    const listed = (config: LoadedConfig): void => {
      config.providers = ProviderRegistry.fromSection({ anthropic: { api_key_env: MODEL_KEY_ENV, discover: true } });
      config.app.chat.model = "anthropic:claude-seer";
    };
    const notSent = NOT_SENT.replace("chat.fixture", "anthropic:claude-seer");
    const first = await runTurn({ root, history: [], regen: false, events: [], configure: listed, provider: turnsDown(), pictures: [await lamp()] });
    expect(first.error).toBe(notSent);
    const kept = await readBack(first.dataDir);

    const seen: SidecarRequest[] = [];
    const next = await runTurn({ root, history: [], regen: false, events: answered, configure: listed, pictures: [await lamp()], seen });
    expect([next.error, seen, await readBack(next.dataDir)]).toEqual([notSent, [], kept]);
    const plain = await runTurn({ root, history: [], regen: false, events: answered, configure: listed, seen });
    expect([plain.error, seen.map((request) => request.supports_images)]).toEqual([undefined, [false]]);
  });

  test("a request says nothing of pictures when nothing says whether its model takes them", async () => {
    const seen: SidecarRequest[] = [];
    const run = await runTurn({ history: [], regen: false, events: answered, seen });
    expect([run.error, seen.map((request) => "supports_images" in request)]).toEqual([undefined, [false]]);
  });

  test("a reply asked for again says which messages it takes the place of, and isn't taken for the user arriving after a pause", async () => {
    const sent: ServerMessage[] = [];
    const refreshed = spyOn(deferred, "applyDeferredEdits");
    const run = await runTurn({ history: [question, answer], regen: true, events: answered, sent });
    expect(run.error).toBeUndefined();
    expect(sent.flatMap((frame) => frame.type === "stream_start" ? [[frame.regen, frame.replaces]] : [])).toEqual([[true, ["m_answer"]]]);
    expect(refreshed).not.toHaveBeenCalled();
    refreshed.mockRestore();
  });

  test("a new message is told to the character's keepalive as the user's, and one asked for again isn't", async () => {
    const heard: string[] = [];
    const adjust = (generation: GenerationDeps): void => { generation.autonomy.onUserMessage = (character) => { heard.push(character); }; };
    await runTurn({ history: [], regen: false, events: answered, adjust });
    expect(heard).toEqual(["ada"]);
    await runTurn({ history: [question, answer], regen: true, events: answered, adjust });
    expect(heard).toEqual(["ada"]);
  });

  test("a side thread's files are read afresh for a message after a long pause there, and not for a reply asked for to what is already there", async () => {
    const pause = async (history: Message[], text?: string): Promise<number> => {
      const refreshed = spyOn(deferred, "applyDeferredEdits");
      const run = await runTurn({ history, regen: false, thread: "ring", events: answered, ...(text === undefined ? {} : { text }) });
      const times = refreshed.mock.calls.length;
      refreshed.mockRestore();
      expect(run.error).toBeUndefined();
      return times;
    };
    expect(await pause([question, answer])).toBe(1);
    expect(await pause([question], "")).toBe(0);
    const failed = spyOn(context, "tellPromptChanges").mockRejectedValue(new Error("disk gone"));
    try {
      expect(await pause([question, answer]), "nor when what changed can't be told").toBe(0);
    } finally {
      failed.mockRestore();
    }
  });

  test("a thread's files are read afresh once the pause there is as long as the cache lasts, whichever thread it is, and not for its first message", async () => {
    const refreshes = async (history: Message[], thread: string, now: string): Promise<number> => {
      const refreshed = spyOn(deferred, "applyDeferredEdits");
      const run = await runTurn({
        history, regen: false, thread, events: answered, sideThreads: ["ring"],
        adjust: (generation) => { generation.now = () => now; },
      });
      const times = refreshed.mock.calls.length;
      refreshed.mockRestore();
      expect(run.error).toBeUndefined();
      return times;
    };
    const hourAfterAnswer = "2025-12-31T11:00:01-05:00";
    expect(await refreshes([question, answer], "ring", hourAfterAnswer)).toBe(1);
    expect(await refreshes([question, answer], "ring", "2025-12-31T11:00:00-05:00")).toBe(0);
    expect(await refreshes([], "ring", hourAfterAnswer)).toBe(0);
    expect(await refreshes([question, answer], "main", hourAfterAnswer)).toBe(1);
  });

  test("a reply stopped while it was using a tool keeps none of the round it was on", async () => {
    const stop = new AbortController();
    const provider: SidecarProvider = {
      async *stream() {
        yield* [];
        throw new Error("a tool reply streams with its tools");
      },
      async *streamWithTools(_request, phase) {
        stop.abort(new Error("stopped by the user"));
        await phase.recordTurn("assistant", read);
        yield* answered;
      },
      generate: () => {
        throw new Error("no turn here generates");
      },
    };
    const run = await runTurn({ history: [], regen: false, events: [], tools: ["read"], provider, signal: stop.signal });
    expect(run.error).toBeDefined();
    expect((await readBack(run.dataDir)).map((message) => message.role)).toEqual(["user"]);
  });

  test("a reply stopped before it was kept isn't kept, even when the model had already answered, and no picture in it is put with the ones sent", async () => {
    const shows: StreamEvent[] = [
      { type: "start", model: "claude-fixture" },
      { type: "text", text: "The lamp: ![[lamp.png]]" },
      { type: "done", content: "The lamp: ![[lamp.png]]", finish_reason: "end_turn", usage, timing },
    ];
    const sent = (dataDir: string): number => existsSync(sentPicturesDir(dataDir, "ada")) ? readdirSync(sentPicturesDir(dataDir, "ada")).length : 0;
    const drawn = async (turns: WorkspaceTurns): Promise<void> => { await writeFile(join(turns.workspace, "lamp.png"), await sizedImage(8, 8)); };

    const kept = await runTurn({ history: [], regen: false, events: shows, seed: drawn });
    expect(kept.error).toBeUndefined();
    expect(sent(kept.dataDir)).toBe(1);

    const stop = new AbortController();
    const run = await runTurn({ history: [], regen: false, events: shows, seed: drawn, signal: stop.signal, during: async () => { stop.abort(new Error("stopped by the user")); } });
    expect(run.error).toBeDefined();
    expect((await readBack(run.dataDir)).map((message) => message.role)).toEqual(["user"]);
    expect(sent(run.dataDir)).toBe(0);
  });

  test("what a reply leaves for keeping its cache warm holds the round its tool was called in and the id of the request that asked for it, and the user is notified of what it said", async () => {
    const kept: Record<string, unknown>[] = [];
    const told: unknown[][] = [];
    const run = await runTurn({
      history: [], regen: false, rid: "r-1", events: answered, tools: ["read"], toolRound: read,
      adjust: (generation) => {
        generation.autonomy = { ...generation.autonomy, notifyLastRequest: (_character, request) => { kept.push(request as unknown as Record<string, unknown>); } };
        generation.notifier = { notifyUnread: (...args: unknown[]) => { told.push(args); } } as unknown as GenerationDeps["notifier"];
      },
    });
    expect(run.error).toBeUndefined();
    expect(kept.map((request) => request["rid"])).toEqual(["r-1"]);
    const sentOn = kept[0]?.["messages"] as { role: string; content: { type: string }[] }[];
    expect(sentOn.map((message) => [message.role, message.content.map((block) => block.type)])).toEqual([
      ["user", ["text"]],
      ["assistant", ["tool_use"]],
      ["assistant", ["text"]],
    ]);
    expect(told).toEqual([[["message_complete"], { character: "ada", thread: "main", body: "Here you go." }]]);
  });

  test("a reply whose last frame can't be delivered fails there, kept as it is", async () => {
    const run = await runTurn({
      history: [], regen: false, events: answered,
      send: async (frame) => {
        if (frame.type === "stream_end") throw new Error("the client went away");
      },
    });
    expect(run.error).toBe("failed to deliver one or more generation frames");
    expect((await readBack(run.dataDir)).map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  test("a reply that fails with nothing of it kept, after a tool had already changed a file, is over only once Shore has finished looking at what the tool changed", async () => {
    const root = await mkdtemp(testTmp("shore-gen-"));
    const workspace = join(root, "config", "characters", "ada", "workspace");
    const run = CharacterWorkspace.prototype.run.bind(new CharacterWorkspace(workspace));
    const held = Promise.withResolvers<void>();
    let holding = false;
    let running = 0;
    const watched = spyOn(CharacterWorkspace.prototype, "run").mockImplementation(async (command, args, options) => {
      running += 1;
      try {
        if (command === "git" && !holding && existsSync(join(workspace, "note.md"))) {
          holding = true;
          await Promise.race([held.promise, new Promise<void>((resolve) => { setTimeout(resolve, 1_000); })]);
        }
        return await run(command, args, options);
      } finally {
        running -= 1;
      }
    });
    try {
      const failed = await runTurn({
        root, history: [], regen: false, events: [], tools: ["bash"],
        provider: {
          async *stream() {
            yield* [];
            throw new Error("a tool reply streams with its tools");
          },
          generate: () => {
            throw new Error("no turn here generates");
          },
          async *streamWithTools(_request, phase) {
            yield* [];
            await phase.runTool({ id: "tool_write", name: "bash", input: { command: "printf 'half done' > note.md" } });
            throw new Error("provider down");
          },
        },
      });
      expect(failed.error).toContain("provider down");
      expect([holding, running]).toEqual([true, 0]);
      expect(readFileSync(join(workspace, "note.md"), "utf8")).toBe("half done");
      expect((await readBack(failed.dataDir)).map((message) => message.role)).toEqual(["user"]);
    } finally {
      held.resolve();
      await until(() => running === 0, "what Shore was still looking at to finish");
      watched.mockRestore();
    }
  });

  test("a reply that lands puts away what Shore kept to undo a reply that is no longer in the thread", async () => {
    const run = await runTurn({
      history: [question, answer], regen: false, events: answered,
      seed: async (turns) => {
        const recorder = new WorkspaceRecorder(turns);
        await recorder.track(async () => await writeFile(join(turns.workspace, "gone.md"), "from a reply since deleted\n"));
        await recorder.settle("main", "mv_gone");
        expect(await recordedTurns(turns, "main", ["mv_gone"])).toEqual(["mv_gone"]);
      },
    });
    expect(run.error).toBeUndefined();
    const turns = workspaceTurnsFor({ config: join(run.dataDir, "..", "config"), cache: join(run.dataDir, "..", "cache") }, "ada");
    expect(await recordedTurns(turns, "main", ["mv_gone"])).toEqual([]);
  });
});
