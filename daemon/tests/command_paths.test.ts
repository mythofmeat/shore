import { expect, spyOn, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import * as registry from "../src/commands/registry.ts";
import type { CommandOperationContext } from "../src/commands/registry.ts";
import type { CommandDeps } from "../src/commands/dispatch.ts";
import { loadConfig } from "../src/config/loader.ts";
import { credentialStanding } from "../src/llm/credential_standing.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { dispatchCommand, sessionEmitter } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE, type HandshakeProvider } from "../src/swp/handshake.ts";
import { SessionRouter, type SessionMeta } from "../src/swp/session.ts";
import { afterFirstChat } from "./support/chat_world.ts";
import { eventsForResponse } from "./support/stream.ts";

const KEY_ENV = "SHORE_TEST_COMMAND_PATHS_KEY";

function provider(): SidecarProvider {
  const answer = async (request: SidecarRequest): Promise<GenerateResponse> => await Promise.resolve({
    model: request.model, content: "The lamp is lit.", content_blocks: [{ type: "text", text: "The lamp is lit." }], finish_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
  });
  return { generate: answer, stream: async function* (request: SidecarRequest) { yield* eventsForResponse(await answer(request)); } };
}

type Dispatch = (name: string, args?: unknown, session?: Partial<SessionMeta>) => Promise<ServerMessage>;

function daemonEnv(runtime: ShoreRuntime): Record<string, string> {
  const { config, data, cache, runtime: running } = runtime.config.dirs;
  return { [KEY_ENV]: "fixture-key", SHORE_CONFIG_DIR: config, SHORE_DATA_DIR: data, SHORE_CACHE_DIR: cache, SHORE_RUNTIME_DIR: running };
}

async function world(run: (dispatch: Dispatch, runtime: ShoreRuntime) => Promise<void>, commands: Partial<CommandDeps> = {}, wiring: { router?: SessionRouter; handshake?: HandshakeProvider } = {}): Promise<void> {
  await afterFirstChat({ name: "command-paths", keyEnv: KEY_ENV, provider: provider(), tools: ["read"] }, async ({ runtime }) => {
    const built = buildCommandPathDeps({
      runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), router: wiring.router ?? new SessionRouter(),
      handshake: wiring.handshake ?? DEFAULT_HANDSHAKE, providers: runtime.providers,
      env: daemonEnv(runtime),
    });
    const deps = { ...built, commands: { ...built.commands, ...commands } };
    const dispatch: Dispatch = async (name, args = {}, session = {}) => await dispatchCommand(deps, { name, args }, {
      session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main", ...session },
      rid: "r", kind: "command",
    });
    await run(dispatch, runtime);
  });
}

test("a registered operation's arguments are checked before anything runs", async () => {
  await world(async (dispatch) => {
    expect(await dispatch("status", { nope: 1 })).toEqual({ type: "error", rid: "r", code: "invalid_request", message: "arguments must NOT have additional properties" });
    expect(await dispatch("status", { nope: 1 }, { selectedCharacter: "nobody" }), "before the character is even looked for").toEqual({ type: "error", rid: "r", code: "invalid_request", message: "arguments must NOT have additional properties" });
  });
});

test("listing models runs for the selected character, and for the daemon when none is selected", async () => {
  await world(async (dispatch) => {
    const source = async (selectedCharacter: string | null) => {
      const frame = await dispatch("list_models", {}, { selectedCharacter });
      return frame.type === "command_output" ? (frame.data as { roles: { role: string; source: string }[] }).roles.find((role) => role.role === "chat")?.source : frame.type;
    };
    expect([await source("ada"), await source(null)]).toEqual(["character", "chat.model"]);
  });
});

test("switching character answers with the switch, and a character that doesn't exist is named in the refusal", async () => {
  await world(async (dispatch) => {
    expect(await dispatch("switch_character", { name: "ada" })).toEqual({ type: "command_output", rid: "r", name: "switch_character", data: { character: "ada", changed: false, selected_character: "ada", active_model: null } });
    const away = await dispatch("switch_character", { name: "ada" }, { selectedCharacter: "nobody" });
    expect([away.type, away.type === "command_output" ? (away.data as { character: string }).character : away]).toEqual(["command_output", "ada"]);
    expect(await dispatch("status", {}, { selectedCharacter: "nobody" })).toEqual({ type: "error", rid: "r", code: "invalid_request", message: 'character "nobody" not found (available: ["ada"])' });
  });
});

test("a command that can do without a character is refused for one that doesn't exist, except in a browser, whose character may have been deleted since", async () => {
  await world(async (dispatch) => {
    const refusal: ServerMessage = { type: "error", rid: "r", code: "invalid_request", message: 'character "nobody" not found (available: ["ada"])' };
    for (const name of ["config", "usage", "discover_operations"]) {
      expect([name, await dispatch(name, {}, { selectedCharacter: "nobody", clientType: "http" })]).toEqual([name, refusal]);
      expect([name, (await dispatch(name, {}, { selectedCharacter: "nobody", clientType: "web" })).type]).toEqual([name, "command_output"]);
    }
    expect(await dispatch("status", {}, { selectedCharacter: "nobody", clientType: "web" })).toEqual(refusal);
  });
});

test("switching character can open one of its threads straight away; a thread it lacks is refused, and a history that won't load puts the session back where it was", async () => {
  const router = new SessionRouter();
  const sent: ServerMessage[] = [];
  router.registerSession({ id: 1, clientType: "test", clientName: "test", capabilities: [], character: "bo", thread: "notes" }, async (message) => { await Promise.resolve(); sent.push(message); });
  const asked: [string | null, string | null | undefined][] = [];
  let locked = false;
  const handshake: HandshakeProvider = {
    ...DEFAULT_HANDSHAKE,
    history: async (selectedCharacter, selectedThread) => {
      await Promise.resolve();
      asked.push([selectedCharacter, selectedThread]);
      if (locked) throw new Error("the history is locked");
      return { messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter, selectedThread: selectedThread ?? null, revision: 0 };
    },
  };
  await world(async (dispatch, runtime) => {
    await runtime.registry.createThread("ada", "garden");
    const where = () => [router.characterFor(1), router.threadFor(1)];
    const opened = await dispatch("switch_character", { name: "ada", thread: "garden" }, { selectedCharacter: null });
    expect([opened.type, where(), asked, sent.map((message) => message.type === "history" ? [message.selected_character, message.selected_thread] : message.type)]).toEqual([
      "command_output", ["ada", "garden"], [["ada", "garden"]], [["ada", "garden"]],
    ]);

    router.setSelectedCharacter(1, "bo");
    router.setSelectedThread(1, "notes");
    expect(await dispatch("switch_character", { name: "ada", thread: "nowhere" }, { selectedCharacter: null })).toEqual({ type: "error", rid: "r", code: "not_found", message: "Thread not found: nowhere" });
    locked = true;
    expect(await dispatch("switch_character", { name: "ada", thread: "garden" }, { selectedCharacter: null })).toMatchObject({ type: "error", message: "the history is locked" });
    expect(where()).toEqual(["bo", "notes"]);
    locked = false;
    await dispatch("switch_character", { name: "ada" }, { selectedCharacter: null });
    expect([where(), asked.at(-1)]).toEqual([["ada", null], ["ada", undefined]]);
  }, {}, { router, handshake });
});

test("a conversation that won't open fails as the daemon's own error, unless the command can do without a character", async () => {
  await world(async (dispatch, runtime) => {
    const opening = spyOn(runtime.registry, "getOrCreate").mockImplementation(async () => { await Promise.resolve(); throw new Error("the history is locked"); });
    try {
      expect(await dispatch("status")).toEqual({ type: "error", rid: "r", code: "internal_error", message: "the history is locked" });
      expect((await dispatch("usage")).type).toBe("command_output");
    } finally { opening.mockRestore(); }
  });
});

test("a result that breaks its operation's contract is refused, with a character or without", async () => {
  await world(async (dispatch) => {
    const running = spyOn(registry, "runRegisteredOperation").mockImplementation(async () => await Promise.resolve({ bogus: true } as never));
    try {
      for (const [name, selectedCharacter] of [["status", "ada"], ["list_providers", null]] as const) {
        const frame = await dispatch(name, {}, { selectedCharacter });
        expect([frame.type, frame.type === "error" && frame.message.startsWith(`Invalid result for ${name}`)]).toEqual(["error", true]);
      }
    } finally { running.mockRestore(); }
  });
});

test("an archive command is handed its device as owner and the session's archive limits, and a command without a character the daemon's environment", async () => {
  await world(async (dispatch, runtime) => {
    const handed: CommandOperationContext[] = [];
    const running = spyOn(registry, "runRegisteredOperation").mockImplementation((_name, context) => { handed.push(context); throw new Error("stop here"); });
    try {
      await dispatch("export_character", { character: "ada" }, { owner: "device-1", archiveLimits: { bytes: 5, entries: 2 } });
      await dispatch("export_character", { character: "ada" });
      await dispatch("list_providers", {}, { selectedCharacter: null });
    } finally { running.mockRestore(); }
    expect(handed.slice(0, 2).map((context) => [context.deps.archive?.owner, context.deps.archive?.limits])).toEqual([["device-1", { bytes: 5, entries: 2 }], ["session-1", undefined]]);
    expect(handed.at(-1)?.session.env).toEqual(daemonEnv(runtime));
  });
});

test("a provider command checks keys with the fetch it is given and dates what it learns by the clock it is given", async () => {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : input.toString());
    return await Promise.resolve(Response.json({ data: [{ id: "claude-fixture" }] }));
  }) as typeof fetch;
  const at = Date.UTC(2026, 10, 27, 9, 0, 0);
  await world(async (dispatch) => {
    expect((await dispatch("list_providers", {}, { selectedCharacter: null })).type).toBe("command_output");
    expect((await dispatch("add_provider", { name: "openrouter" }, { selectedCharacter: null })).type).toBe("command_output");
    const added = await dispatch("add_credential", { provider: "openrouter", name: "work", secret: "sk-or-v1-0123456789abcdefWXYZ" }, { selectedCharacter: null });
    expect([added.type, asked.length > 0, credentialStanding("openrouter", "work")?.checked_at]).toEqual(["command_output", true, new Date(at).toISOString()]);
  }, { fetchImpl, now: () => at });
});

test("a frame a command sends while it runs reaches its session with the request's id where the frame can carry one, and as it was otherwise", () => {
  const delivered: [number, ServerMessage][] = [];
  const router = { sendToSession: async (sessionId: number, frame: ServerMessage) => { delivered.push([sessionId, frame]); } };
  const output: ServerMessage = { type: "command_output", rid: null, name: "status", data: {} };
  const warning: ServerMessage = { type: "provider_warning", rid: null, message: "slow" };
  sessionEmitter(router, 7, "r-1")(output);
  sessionEmitter(router, 7, "r-1")(warning);
  sessionEmitter(router, 8, undefined)(output);
  expect(delivered).toStrictEqual([[7, { ...output, rid: "r-1" }], [7, warning], [8, output]]);
});

test("setting a value for a character with a config of its own says what it was and is for that character, who keeps the rest of that config, and one that can't work there is taken back", async () => {
  await world(async (dispatch, runtime) => {
    const main = join(runtime.config.dirs.config, "config.toml");
    const own = join(runtime.config.dirs.config, "characters", "ada", "config.toml");
    await writeFile(main, "[chat]\nmax_retries = 2\n\n[tools]\nmax_result_chars = 10000\n");
    await writeFile(own, "[chat]\nmax_retries = 3\n\n[compaction]\nkeep_recent_turns = 7\n\n[images]\nmax_bytes = 2000000\n");
    runtime.registry.setGlobalConfig(loadConfig(main, { env: daemonEnv(runtime), onWarn: () => {} }));
    const inUse = (character?: string) => {
      const { app } = character === undefined ? runtime.registry.globalConfig() : runtime.registry.effectiveConfig(character);
      return [app.chat.max_retries, app.tools.max_result_chars, app.compaction.keep_recent_turns];
    };
    const theirs = inUse()[2];
    expect(await dispatch("config", { key: "chat.max_retries", value: "5" })).toMatchObject({ type: "command_output", data: { previous: 3, value: 5, file: own } });
    expect([inUse("ada"), inUse()]).toEqual([[5, 10_000, 7], [2, 10_000, theirs]]);
    expect(await dispatch("config", { key: "tools.max_result_chars", value: "20000" })).toMatchObject({ type: "command_output", data: { previous: 10_000, value: 20_000, file: main } });
    expect([inUse("ada"), inUse()]).toEqual([[5, 20_000, 7], [2, 20_000, theirs]]);

    const before = await readFile(own, "utf8");
    const refused = await dispatch("config", { key: "images.max_bytes", value: "0" });
    expect(refused).toMatchObject({ type: "error", code: "invalid_request" });
    expect(refused.type === "error" && refused.message).toMatch(/^images\.max_bytes = 0 was rejected: .*it must be from 1 to 3750000/);
    expect(await readFile(own, "utf8")).toBe(before);
    expect(inUse("ada")).toEqual([5, 20_000, 7]);
  });
});
