import { setSystemTime } from "bun:test";
import { printed } from "./self.ts";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../../src/autonomy/registration.ts";
import { type AppConfig } from "../../src/config/app.ts";
import type { LoadedConfig } from "../../src/config/loader.ts";
import { emptyCatalog } from "../../src/config/models.ts";
import { ProviderRegistry } from "../../src/config/providers.ts";
import { Diagnostics } from "../../src/diagnostics.ts";
import type { History } from "../../src/engine/conversation.ts";
import type { ServerMessage } from "../../src/protocol/server.ts";
import type { Message } from "../../src/engine/types.ts";
import { dispatchCommand } from "../../src/handler/commands.ts";
import { buildCommandPathDeps, buildRunGeneration } from "../../src/handler/deps.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest, Usage } from "../../src/llm/types.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../../src/engine/history_store.ts";
import { archiveKey } from "../../src/config/dirs.ts";
import { runCompactionPass } from "../../src/memory/compaction/run.ts";
import { createRuntime, type ShoreRuntime } from "../../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../../src/swp/handshake.ts";
import { SessionRouter } from "../../src/swp/session.ts";
import { eventsForResponse } from "./stream.ts";
import { setTestEnv } from "./env.ts";
import { testTmp } from "./tmp.ts";
import { promptedAppConfig } from "./prompt_list.ts";
import { writes } from "./handover.ts";
import { testUploads } from "./uploads.ts";

export const MINUTE = 60_000;

export const T0 = Date.UTC(2026, 9, 30, 12);

export const KEY_ENV = "SHORE_CHARACTER_TEST_KEY";

export function at(minutes: number): void {
  setSystemTime(new Date(T0 + minutes * MINUTE));
}

export function textOf(request: SidecarRequest): string {
  return request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : [])).join("\n");
}

export interface Script {
  wakes: SidecarRequest[];
  replies: SidecarRequest[];
  calls: string[];
  titles: SidecarRequest[];
  title?: string | Error | undefined;
  held: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  begins?: string | undefined;
  closing: string;
  finishes?: (string | undefined)[];
  aside?: string | undefined;
  again?: number;
  beatHeld?: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  endHeld?: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  beatTool?: { name: string; input: Record<string, unknown> } | undefined;
  replyTool?: { name: string; input: Record<string, unknown> } | undefined;
  replyHeldAfterTool?: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  fails?: Error | undefined;
  usage?: Partial<Usage>;
  cutOff?: boolean;
  cutLate?: PromiseWithResolvers<void> | undefined;
}

async function heldUntilCut(held: { release: PromiseWithResolvers<void> }, script: Script, signal: AbortSignal | undefined): Promise<void> {
  const cut = Promise.withResolvers<void>();
  if (script.cutOff === true) {
    signal?.addEventListener("abort", () => {
      void (script.cutLate?.promise ?? Promise.resolve()).then(() => { cut.reject(new DOMException("The operation was aborted.", "AbortError")); });
    });
  }
  await Promise.race([held.release.promise, cut.promise]);
}

export function scriptedProvider(script: Script): SidecarProvider {
  const respond = (request: SidecarRequest, blocks: GenerateResponse["content_blocks"], finish?: string): GenerateResponse => ({
    model: request.model,
    content: blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
    content_blocks: blocks,
    finish_reason: finish ?? (blocks.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn"),
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, ...script.usage },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  });
  return {
    generate: async (request) => {
      script.calls.push(request.context?.call_type ?? "");
      return respond(request, [{ type: "text", text: "hello" }]);
    },
    stream: async function* (request, signal) {
      script.calls.push(request.context?.call_type ?? "");
      if (request.context?.call_type.startsWith("wake") !== true) {
        if (request.context?.call_type === "message") script.replies.push(structuredClone(request));
        if (request.context?.call_type === "label") script.titles.push(structuredClone(request));
        if (request.context?.call_type === "label" && script.title !== undefined) {
          if (script.title instanceof Error) throw script.title;
          yield* eventsForResponse(respond(request, [{ type: "text", text: script.title }]));
          return;
        }
        const after = script.replyHeldAfterTool;
        if (after !== undefined && request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true) {
          script.replyHeldAfterTool = undefined;
          after.started.resolve();
          await after.release.promise;
        }
        const held = script.held;
        if (held !== undefined) {
          script.held = undefined;
          if (script.begins !== undefined) {
            yield { type: "start", model: request.model };
            yield { type: "text", text: script.begins };
          }
          held.started.resolve();
          await heldUntilCut(held, script, signal);
        }
        const replyTool = script.replyTool;
        script.replyTool = undefined;
        if (replyTool !== undefined) {
          yield* eventsForResponse(respond(request, [{ type: "tool_use", id: "reply-tool", name: replyTool.name, input: replyTool.input }]));
          return;
        }
        yield* eventsForResponse(respond(request, [{ type: "text", text: `reply to: ${textOf(request).split("\n").at(-1) ?? ""}` }]));
        return;
      }
      script.wakes.push(structuredClone(request));
      const fails = script.fails;
      script.fails = undefined;
      if (fails !== undefined) throw fails;
      const resultsIn = request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true;
      const beat = script.beatHeld;
      if (beat !== undefined && !resultsIn) {
        script.beatHeld = undefined;
        beat.started.resolve();
        await heldUntilCut(beat, script, signal);
      }
      if (resultsIn && (script.again ?? 0) > 0) {
        script.again = (script.again ?? 0) - 1;
        yield* eventsForResponse(respond(request, [{ type: "tool_use", id: `again-${String(script.wakes.length)}`, name: "read", input: { file_path: "SOUL.md" } }]));
        return;
      }
      const end = script.endHeld;
      if (end !== undefined && resultsIn) {
        script.endHeld = undefined;
        end.started.resolve();
        await heldUntilCut(end, script, signal);
      }
      const beatTool = resultsIn ? undefined : script.beatTool;
      if (beatTool !== undefined) {
        script.beatTool = undefined;
        yield* eventsForResponse(respond(request, [{ type: "tool_use", id: `tool-${String(script.wakes.length)}`, name: beatTool.name, input: beatTool.input }]));
        return;
      }
      yield* eventsForResponse(respond(request, resultsIn
        ? [
            { type: "thinking", thinking: "She asked about the lamp, so I'll tell her.", signature: "sig-1" },
            { type: "text", text: script.closing },
          ]
        : [
            ...(script.aside === undefined ? [] : [{ type: "text" as const, text: script.aside }]),
            { type: "tool_use", id: `read-${String(script.wakes.length)}`, name: "read", input: { file_path: "SOUL.md" } },
          ], resultsIn ? script.finishes?.shift() : undefined));
    },
  };
}

export interface Emitted {
  thread: string;
  msg: Message;
}

export interface Harness {
  runtime: ShoreRuntime;
  script: Script;
  data: string;
  workspace: string;
  emitted: Emitted[];
  say: (text: string, thread?: string) => Promise<void>;
  regenerate: (thread: string) => Promise<void>;
  ring: (minutes: number) => Promise<void>;
  thread: (id: string) => Promise<readonly Message[]>;
  shown: (thread: string, match: (message: Message) => boolean) => Promise<void>;
  heard: (thread: string) => boolean;
  events: ServerMessage[];
  fromReplies: ServerMessage[];
  command: (name: string, args: Record<string, unknown>, thread?: string) => Promise<ServerMessage>;
}

export async function withCharacter(run: (h: Harness) => Promise<void>, configure?: (app: AppConfig) => void, kept?: string): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  if (kept === undefined) at(0);
  const root = kept ?? await mkdtemp(testTmp("shore-character-"));
  const app = promptedAppConfig();
  app.chat.model = "fixture";
  app.chat.max_retries = 0;
  app.tools.enabled = ["read", "bash"];
  app.wakes.enabled = true;
  configure?.(app);
  const models = emptyCatalog();
  for (const name of ["fixture", "pinned"]) {
    models.chat.set(`chat.${name}`, {
      name, qualifiedName: `chat.${name}`, category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: `claude-${name}`, apiKeyEnv: KEY_ENV,
      maxContextTokens: 200_000, maxOutputTokens: 4096,
    });
  }
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  const script: Script = { wakes: [], replies: [], calls: [], titles: [], held: undefined, closing: "Done." };
  const emitted: Emitted[] = [];
  const histories: History[] = [];
  const events: ServerMessage[] = [];
  const fromReplies: ServerMessage[] = [];
  const waiting: { thread: string; match: (message: Message) => boolean; resolve: () => void }[] = [];
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({
    config, providers: { anthropic: scriptedProvider(script) }, env,
    emitEvent: (event) => { events.push(event); },
    emit: (_character, _revision, msg, thread) => { emitted.push({ thread, msg: structuredClone(msg) }); },
    onHistory: (history) => {
      histories.push(history);
      for (const waiter of waiting) if (history.selected_thread === waiter.thread && history.messages.some(waiter.match)) waiter.resolve();
    },
  });
  try {
    const autonomy = new TurnAutonomyBridge(runtime.autonomy);
    const reply = buildRunGeneration({
      runtime, providers: runtime.providers, autonomy, diagnostics: new Diagnostics(), env, uploads: testUploads(), emitEvent: (event) => { fromReplies.push(event); },
    });
    runtime.wakeWith({
      wake: async (character, thread, text) => {
        await reply({
          meta: {
            session: { sessionId: 0, clientId: 0, clientType: "wake", clientName: "wake", capabilities: [], selectedCharacter: character, selectedThread: thread },
            rid: null, kind: "message",
          },
          body: { rid: null, text, stream: true, images: [], image_data: [], autonomous: true },
          charName: character, regen: false, rid: null, signal: new AbortController().signal, send: async () => {},
        });
        return { kind: "over" };
      },
      failed: () => {},
    });
    await run({
      runtime,
      script,
      data: config.dirs.data,
      workspace,
      emitted,
      heard: (thread) => histories.some((history) => history.selected_thread === thread),
      events,
      fromReplies,
      shown: async (thread, match) => {
        if (histories.some((history) => history.selected_thread === thread && history.messages.some(match))) return;
        const { promise, resolve } = Promise.withResolvers<void>();
        waiting.push({ thread, match, resolve });
        await promise;
      },
      say: async (text, thread = "main") => {
        await reply({
          meta: {
            session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: thread },
            rid: text, kind: "message",
          },
          body: { rid: text, text, stream: true, images: [], image_data: [] },
          charName: "ada", regen: false, rid: text, signal: new AbortController().signal, send: async () => {},
        });
        await autonomy.settled("ada");
      },
      regenerate: async (thread) => {
        await reply({
          meta: {
            session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: thread },
            rid: "again", kind: "message",
          },
          body: { rid: "again", text: "", stream: true, images: [], image_data: [] },
          charName: "ada", regen: true, rid: "again", signal: new AbortController().signal, send: async () => {},
        });
        await autonomy.settled("ada");
      },
      ring: async (minutes) => {
        at(minutes);
        await runtime.autonomy.runDue();
      },
      thread: async (id) => (await runtime.registry.getOrCreate("ada", id)).messages(),
      command: async (name, args, thread = "main") => await dispatchCommand(buildCommandPathDeps({
        runtime, autonomy, diagnostics: new Diagnostics(), router: new SessionRouter(),
        handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env, emitEvent: (event) => { events.push(event); },
      }), { name, args }, {
        session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: thread },
        rid: name,
        kind: "command",
      }),
    });
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

export async function repliedAt(minutes: number, script: Script, send: () => Promise<void>): Promise<void> {
  const held = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  script.held = held;
  const replying = send();
  await held.started.promise;
  at(minutes);
  held.release.resolve();
  await replying;
}

export function archivedIn(data: string, thread = "main"): number {
  const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    return store.entries(archiveKey("ada", thread)).length;
  } finally {
    store.close();
  }
}

export function times(text: string, part: string): number {
  return text.split(part).length - 1;
}

export function hold(): { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } {
  return { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
}

export function lastToolResult(messages: readonly Message[]): { text: unknown; failed: boolean } | undefined {
  const block = messages.flatMap((message) => message.content_blocks).findLast((each) => each.type === "tool_result");
  return block?.type === "tool_result" ? { text: typeof block.content === "string" ? printed(block.content) : block.content, failed: block.is_error === true } : undefined;
}

export function turnsOf(request: SidecarRequest | undefined): [role: string, text: string][] {
  return (request?.messages ?? []).map((message) => [message.role, message.content.map((block) => block.type === "text" ? block.text : `<${block.type}>`).join("|")]);
}

export const SOUL_READ = "SOUL.md: lines 1–1\n1\tAda\nEnd of file.";

export function stored(messages: readonly Message[]): [role: string, origin: string, content: string][] {
  return messages.map((message) => [message.role, message.origin ?? "", message.content.endsWith(SOUL_READ) ? "<SOUL.md>" : message.content]);
}

export function keepNothing(app: AppConfig): void {
  app.compaction.keep_recent_turns = 0;
}

export async function compactByHand(runtime: ShoreRuntime, thread: string): Promise<void> {
  await runCompactionPass("ada", { config: runtime.config, handover: writes() }, { thread });
}
