import { required } from "../src/util/required.ts";

import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { createServer } from "node:net";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { exitIfStillRunning, startDaemon, type DaemonOptions, type RunningDaemon } from "../src/daemon/run.ts";
import { StartupError } from "../src/daemon/startup.ts";
import { Database } from "bun:sqlite";
import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { buildMessageHandlerDeps } from "../src/handler/deps.ts";
import type { MessageHandlerDeps } from "../src/handler/router.ts";
import { DEFAULT_HANDSHAKE, type Logger } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { Server, type LocalPeer } from "../src/swp/server.ts";
import { decodeClientMessage } from "../src/swp/framing.ts";
import { DATA_DIRECTORY_LEASE_FILE } from "../src/daemon/data_directory_lease.ts";
import type { InstanceInfo } from "../src/daemon/instances.ts";
import type { SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { writeReminders } from "../src/engine/reminders.ts";
import { readThreadsIndex, threadActivityNow } from "../src/engine/threads.ts";
import { shoreLog } from "../src/log.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { resolveShoreDirs, threadDataDir } from "../src/config/dirs.ts";
import { OutdatedDatabaseError } from "../src/storage/database.ts";
import * as runtimeModule from "../src/runtime.ts";
import * as turnModule from "../src/handler/turn.ts";
import { outcomeOf } from "./support/outcome.ts";
import { handlesUnder } from "./support/handles.ts";
import { until, untilAsync } from "./support/until.ts";
import { BrowserSocket } from "./support/browser.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";
import { signedInCli } from "./support/signed_in.ts";
import { HALTED_MESSAGE } from "../src/halt.ts";
import { testUploads } from "./support/uploads.ts";
import { sizedImage } from "./support/sized_image.ts";
import { MULTIMODAL_TOOL_RESULTS } from "../src/swp/content_projection.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import { imageBlobDir } from "../src/storage/image_blobs.ts";
import type { ServerMessage } from "../src/protocol/server.ts";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) {
    daemon.stop();
    await daemon.done;
  }
});


interface Layout {
  root: string;
  configPath: string;
  instancesPath: string;
  env: NodeJS.ProcessEnv;
}

async function layout(config = "", characters: readonly string[] = ["ada"]): Promise<Layout> {
  const root = await mkdtemp(join(tmpdir(), "shore-daemon-"));
  const configDir = join(root, "config");
  await mkdir(configDir, { recursive: true });
  const configPath = join(configDir, "shore.toml");
  await writeFile(configPath, config);
  for (const name of characters) {
    const workspace = join(configDir, "characters", name, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "SOUL.md"), `# ${name}\n`);
  }
  return {
    root,
    configPath,
    instancesPath: join(root, "instances.json"),
    env: {
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_RUNTIME_DIR: join(root, "runtime"),
      HOME: root,
      SHORE_TEST_KEY: "sk-test",
    },
  };
}

async function start(
  place: Layout,
  extraArgv: readonly string[] = [],
  providers: Partial<Record<string, SidecarProvider>> = {},
  watchConfig = true,
): Promise<RunningDaemon> {
  const daemon = await startDaemon({
    argv: ["--config", place.configPath, "--addr", "127.0.0.1:0", ...extraArgv],
    env: place.env,
    providers,
    instancesPath: place.instancesPath,
    watchConfig,
  });
  running.push(daemon);
  return daemon;
}

const MODEL_CONFIG =
  "[chat]\nmodel = \"anthropic:claude-opus-4-8\"\n" +
  `[providers.anthropic]\napi_key_env = "SHORE_TEST_KEY"\n` + PROMPT_LIST_TOML;

function scriptedProvider(text: string): SidecarProvider {
  return {
    async *stream(req: SidecarRequest) {
      yield { type: "start", model: req.model };
      yield { type: "text", text };
      yield {
        type: "done",
        content: text,
        finish_reason: "end_turn",
        usage: {
          input_tokens: 4,
          output_tokens: 2,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        timing: { total_ms: 1, time_to_first_token_ms: 1 },
      };
    },
    generate: () => {
      throw new Error("this test never calls generate");
    },
  } as unknown as SidecarProvider;
}

const refusal = (): Error => Object.assign(new Error("the model went away"), { status: 400 });

async function notifying(place: Awaited<ReturnType<typeof layout>>, config = ""): Promise<() => Promise<string[]>> {
  const [script, notified] = [join(place.root, "notify.sh"), join(place.root, "notified")];
  await writeFile(script, `printf '%s: %s\\n' "$1" "$2" >> '${notified}'\n`);
  await writeFile(place.configPath, `${MODEL_CONFIG}[notifications]\nvia = "command"\ncommand = ["sh", "${script}", "{title}", "{body}"]\nevents = ["message_complete", "error"]\n${config}`);
  return async () => existsSync(notified) ? (await readFile(notified, "utf8")).trim().split("\n").sort() : [];
}

function heldProvider(
  held: Promise<void>,
  text: string,
  onSettled: () => void,
): SidecarProvider {
  return {
    async *stream(req: SidecarRequest) {
      try {
        yield { type: "start", model: req.model };
        await held;
        yield { type: "text", text };
        yield {
          type: "done",
          content: text,
          finish_reason: "end_turn",
          usage: {
            input_tokens: 4,
            output_tokens: 2,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
          },
          timing: { total_ms: 1, time_to_first_token_ms: 1 },
        };
      } finally {
        onSettled();
      }
    },
    generate: () => {
      throw new Error("this test never calls generate");
    },
  } as unknown as SidecarProvider;
}

async function instances(place: Layout): Promise<InstanceInfo[]> {
  return JSON.parse(await readFile(place.instancesPath, "utf8")) as InstanceInfo[];
}

class Client {
  readonly frames: Record<string, unknown>[] = [];

  private constructor(readonly peer: LocalPeer) {}

  static async open(daemon: RunningDaemon, selected: string | null, capabilities: string[] = []): Promise<Client> {
    const peer = await daemon.server.attachLocal({ clientType: "tui", clientName: "test", capabilities, character: selected });
    const client = new Client(peer);
    void (async () => { for await (const frame of peer.events()) client.frames.push(frame); })();
    return client;
  }

  send(message: unknown): void {
    void this.peer.send(decodeClientMessage(message));
  }

  async awaitFrame(type: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find((frame) => frame["type"] === type);
      if (found !== undefined) return found;
      if (Date.now() > deadline) {
        throw new Error(
          `no ${type} frame within ${timeoutMs}ms; saw ${JSON.stringify(
            this.frames.map((f) => f["type"]),
          )}`,
        );
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  }

  close(): void {
    void this.peer.detach();
  }
}

async function runCommand(client: Client, name: string, args: unknown): Promise<Record<string, unknown>> {
  client.frames.length = 0;
  client.send({ type: "command", name, args });
  return await client.awaitFrame("command_output");
}

async function answer(client: Client, name: string, args: unknown): Promise<Record<string, unknown>> {
  client.frames.length = 0;
  client.send({ type: "command", name, args });
  await until(() => client.frames.some((frame) => frame["type"] === "command_output" || frame["type"] === "error"), `an answer to ${name}`);
  return required(client.frames.find((frame) => frame["type"] === "command_output" || frame["type"] === "error"));
}

async function finishTurn(client: Client, text: string): Promise<void> {
  client.frames.length = 0;
  client.send({ type: "message", rid: text, text, stream: true, images: [] });
  await client.awaitFrame("request_finished");
}

describe("archiving a conversation", () => {
  const homeArrival = (client: Client): Record<string, unknown> | undefined =>
    client.frames.find((frame) => frame["type"] === "history" && frame["selected_thread"] === "main");

  const heard = (client: Client, content: string): boolean =>
    client.frames.some((frame) => frame["type"] === "new_message" && frame["content"] === content);

  test("moves everyone viewing it home, where they see the reply running and their next message lands in sight", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: heldProvider(held, "hello back", () => {}) });
    const archiver = await Client.open(daemon, "ada");
    const viewer = await Client.open(daemon, "ada", ["request-lifecycle"]);
    const atHome = await Client.open(daemon, "ada");
    const elsewhere = await Client.open(daemon, "ada");
    const clients = [archiver, viewer, atHome, elsewhere];
    try {
      for (const client of clients) await client.awaitFrame("history");
      await runCommand(archiver, "create_thread", { name: "side" });
      await runCommand(archiver, "create_thread", { name: "other" });
      await runCommand(archiver, "switch_thread", { name: "side" });
      await runCommand(viewer, "switch_thread", { name: "side" });
      await runCommand(elsewhere, "switch_thread", { name: "other" });
      atHome.send({ type: "message", text: "hi", stream: true, images: [] });
      await atHome.awaitFrame("stream_start");
      for (const client of clients) client.frames.length = 0;

      archiver.send({ type: "command", rid: "archive", name: "archive_thread", args: { name: "side" } });

      const reply = await archiver.awaitFrame("command_output");
      expect((reply["data"] as { current: string })["current"]).toBe("main");
      for (const client of clients) expect(await client.awaitFrame("threads_changed")).toMatchObject({ character: "ada", thread: "side" });
      for (const moved of [archiver, viewer]) {
        await until(() => homeArrival(moved) !== undefined, "a viewer of the archived thread being told it moved home");
        const arrival = required(homeArrival(moved));
        expect((arrival["messages"] as { content: string }[]).map((message) => message.content)).toEqual(["hi"]);
        expect(await moved.awaitFrame("stream_start")).toBeDefined();
      }
      expect(homeArrival(archiver)?.["rid"]).toBe("archive");
      expect(homeArrival(viewer)?.["rid"]).toBeUndefined();
      expect(elsewhere.frames.filter((frame) => frame["type"] === "history")).toEqual([]);

      release();
      await until(() => heard(viewer, "hello back"), "the moved viewer hearing the reply");

      await finishTurn(viewer, "typed after archiving");
      expect(heard(viewer, "typed after archiving")).toBe(true);
      await until(() => heard(archiver, "typed after archiving"), "the other moved viewer seeing that message");
      const home = await daemon.runtime.registry.getOrCreate("ada");
      expect(home.historySnapshot({}).messages.map((message) => message.content)).toEqual(["hi", "hello back", "typed after archiving", "hello back"]);
      expect(await runCommand(elsewhere, "list_threads", {})).toMatchObject({ data: { current: "other" } });
      expect(daemon.runtime.registry.listThreads("ada").map((thread) => [thread.id, thread.archived !== undefined]).sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([["main", false], ["other", false], ["side", true]]);
    } finally {
      release();
      for (const client of clients) client.close();
    }
  });

  test("stops a reply that is being written in it, which isn't a failed one, so nobody is notified and nothing is left of the thread's folder", async () => {
    const place = await layout();
    const notified = await notifying(place);
    const untilStopped = {
      ...scriptedProvider(""),
      async *stream(req: SidecarRequest, signal?: AbortSignal) {
        yield { type: "start", model: req.model };
        await new Promise((_resolve, reject) => { signal?.addEventListener("abort", () => { reject(signal.reason as Error); }, { once: true }); });
      },
    } as unknown as SidecarProvider;
    const daemon = await start(place, [], { anthropic: untilStopped });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      await runCommand(client, "create_thread", { name: "side" });
      await runCommand(client, "switch_thread", { name: "side" });
      client.send({ type: "message", rid: "cut off", text: "hi", stream: true, images: [] });
      await client.awaitFrame("stream_start");
      const folder = threadDataDir(daemon.runtime.config.dirs.data, "ada", "side");
      expect(existsSync(folder)).toBe(true);
      await runCommand(client, "archive_thread", { name: "side" });
      await until(() => client.frames.some((frame) => frame["type"] === "request_finished" && frame["rid"] === "cut off"), "the reply being stopped");
      await daemon.shutdown();
      expect([await notified(), existsSync(folder)]).toEqual([[], false]);
    } finally {
      client.close();
    }
  });

  test("a running daemon labels the segment a compaction makes", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("Lamp talk") });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      await finishTurn(client, "hi");
      await runCommand(client, "compact", { keep_turns: 0 });
      const label = async (): Promise<unknown> => {
        const listed = await runCommand(client, "segments", {}) as { data?: { segments?: { label: string | null }[] } };
        return listed.data?.segments?.[0]?.label;
      };
      await untilAsync(async () => await label() === "Lamp talk", "the new segment to be labelled");
    } finally {
      client.close();
    }
  });

  test("stops paying to keep the archived thread warm, and leaves another thread's cache slot alone", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("hello back") });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    const { keepalive } = daemon.runtime;
    try {
      await client.awaitFrame("history");
      await runCommand(client, "set_model_setting", { key: "cache_keepalive", value: "55m" });
      await finishTurn(client, "hi");
      expect(keepalive.warmThread("ada")).toBe("main");
      expect(keepalive.nextPingAt("ada")).toBeDefined();

      await runCommand(client, "create_thread", { name: "unwatched" });
      await runCommand(client, "archive_thread", { name: "unwatched" });
      expect(keepalive.warmThread("ada")).toBe("main");
      expect(keepalive.nextPingAt("ada")).toBeDefined();

      await runCommand(client, "create_thread", { name: "side" });
      await runCommand(client, "switch_thread", { name: "side" });
      await until(() => keepalive.warmThread("ada") === "side", "the side thread to get the cache slot");
      await finishTurn(client, "over here");
      expect(keepalive.warmThread("ada")).toBe("side");
      expect(keepalive.nextPingAt("ada")).toBeDefined();

      await runCommand(client, "archive_thread", { name: "side" });
      await until(() => keepalive.warmThread("ada") === "main", "home to get the cache slot back");
      expect(keepalive.nextPingAt("ada")).toBeUndefined();

      await runCommand(client, "create_thread", { name: "brief" });
      await runCommand(client, "switch_thread", { name: "brief" });
      await runCommand(client, "archive_thread", { name: "brief" });
      await Bun.sleep(400);
      await until(() => keepalive.warmThread("ada") === "main", "home to keep the slot after a thread archived before its rebuild ran");
    } finally {
      client.close();
    }
  });
});

describe("what a client gets", () => {
  test("hello names the characters actually on disk, the one it would serve, and the daemon's version, but only to someone signed in", async () => {
    const place = await layout("", ["ada", "nova"]);
    const daemon = await start(place);
    const origin = required(daemon.web).origin;
    const asked = await fetch(`${origin}/api/hello?character=nova`, { headers: { authorization: `Bearer ${await signedInCli(origin)}` } });
    const hello = await asked.json() as { characters: { name: string }[]; selected_character?: string; selected_thread?: string; server_version: string };
    expect(hello.characters.map((c) => c.name).sort()).toEqual(["ada", "nova"]);
    expect([hello.selected_character, hello.selected_thread, hello.server_version]).toEqual(["nova", "main", asked.headers.get("shore-version") ?? ""]);
    const none = await (await fetch(`${origin}/api/hello?character=nobody`, { headers: { authorization: `Bearer ${await signedInCli(origin)}` } })).json() as Record<string, unknown>;
    expect(["selected_character" in none, "selected_thread" in none]).toEqual([false, false]);
    const stranger = await fetch(`${origin}/api/hello`, { headers: { authorization: "Bearer guess" } });
    expect(stranger.status).toBe(401);
    expect(stranger.headers.get("shore-version")).toBe(hello.server_version);
  });

  test("a character's pictures that an older daemon left open to everyone are the daemon's alone once it has started", async () => {
    const place = await layout("", ["ada"]);
    const folder = join(place.env.XDG_CACHE_HOME ?? "", "shore", "characters", "ada");
    await mkdir(join(folder, "images"), { recursive: true });
    await chmod(folder, 0o755);

    await start(place);

    expect((await stat(folder)).mode & 0o777).toBe(0o700);
  });

  test("a command is answered, so the handler was draining before the accept", async () => {
    const place = await layout("", ["ada", "nova"]);
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    try {
      client.send({ type: "command", name: "list_characters" });

      const output = await client.awaitFrame("command_output");
      expect(JSON.stringify(output)).toContain("nova");
    } finally {
      client.close();
    }
  });

  test("switching character answers with that character's conversation", async () => {
    const place = await layout("", ["ada", "nova"]);
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    try {
      expect((await client.awaitFrame("history"))["selected_character"]).toBe("ada");
      client.frames.length = 0;

      client.send({ type: "command", name: "switch_character", args: { name: "nova" } });

      const history = await client.awaitFrame("history");
      expect(history["selected_character"]).toBe("nova");
    } finally {
      client.close();
    }
  });

  test("a turn streams to the client and lands in the conversation", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("hello back") });
    const client = await Client.open(daemon, "ada");
    try {
      client.frames.length = 0;

      client.send({ type: "message", text: "hi", stream: true, images: [] });

      await client.awaitFrame("stream_start");
      const end = await client.awaitFrame("stream_end");
      expect(JSON.stringify(end)).toContain("hello back");
      expect(await client.awaitFrame("new_message")).toBeDefined();

      const engine = await daemon.runtime.registry.getOrCreate("ada");
      const messages = engine.historySnapshot({}).messages;
      expect(messages.map((m) => m.content)).toEqual(["hi", "hello back"]);
    } finally {
      client.close();
    }
  });

  test("a reminder going off wakes the character in a new thread of its own, and its reply lands there", async () => {
    const place = await layout(`${MODEL_CONFIG}\n[wakes]\nenabled = true\n`);
    const daemon = await start(place, [], { anthropic: scriptedProvider("The sky is clear.") });
    const now = Date.now();
    writeReminders(daemon.runtime.config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(now - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(now - 3_600_000).toISOString(), created_by: "character" }] });
    await daemon.runtime.reminders.ring("ada", now);
    const engine = await daemon.runtime.registry.getOrCreate("ada", "look-at-the-sky");
    expect(engine.messages().map((message) => [message.role, message.origin ?? null, message.role === "assistant" ? message.content : null])).toEqual([["user", "autonomous", null], ["assistant", null, "The sky is clear."]]);
  });

  test("a reply that fails notifies the user when either of the two events it counts as is chosen, and also when none is", async () => {
    const place = await layout("", ["ada", "bea", "cy"]);
    const notified = await notifying(place);
    await writeFile(place.configPath, (await readFile(place.configPath, "utf8")).replace(/^events = .*\n/mu, ""));
    for (const [name, event] of [["ada", "message_complete"], ["bea", "error"]] as const) await writeFile(join(place.root, "config", "characters", name, "config.toml"), `[notifications]\nevents = ["${event}"]\n`);
    const daemon = await start(place, [], { anthropic: { ...scriptedProvider(""), stream: () => { throw refusal(); } } });
    for (const name of ["ada", "bea", "cy"]) {
      const client = await Client.open(daemon, name, ["request-lifecycle"]);
      await client.awaitFrame("history");
      await finishTurn(client, "hi");
      client.close();
    }
    await daemon.shutdown();
    expect(await notified()).toEqual(["ada", "bea", "cy"].map((name) => `main · ${name}: Response failed: HTTP 400: the model went away`));
  });

  test("a wake that fails notifies the user of why, under the name of its thread, only the first time it is tried", async () => {
    const place = await layout();
    const notified = await notifying(place, "\n[wakes]\nenabled = true\n");
    let tries = 0;
    const daemon = await start(place, [], { anthropic: { ...scriptedProvider(""), stream: () => { tries += 1; throw refusal(); } } });
    const { config, reminders } = daemon.runtime;
    const now = Date.now();
    writeReminders(config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(now - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(now - 3_600_000).toISOString(), created_by: "character" }] });
    for (const later of [0, 3_600_000]) await reminders.ring("ada", now + later);
    await daemon.shutdown();
    expect([tries, await notified()]).toEqual([2, ["Look at the sky · ada: Response failed: HTTP 400: the model went away"]]);
  });

  test("a wake that runs out of time before the model has answered notifies the user as one that fails does, and is listed among the errors", async () => {
    const place = await layout();
    const notified = await notifying(place, '\n[wakes]\nenabled = true\ntime_limit = "1s"\n');
    const daemon = await start(place, [], { anthropic: {
      ...scriptedProvider(""),
      async *stream(request: SidecarRequest, signal?: AbortSignal) {
        yield { type: "start", model: request.model };
        await new Promise((_resolve, reject) => { signal?.addEventListener("abort", () => { reject(new DOMException("stopped", "AbortError")); }); });
      },
    } });
    const client = await Client.open(daemon, "ada");
    try {
      await client.awaitFrame("history");
      const now = Date.now();
      writeReminders(daemon.runtime.config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(now - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(now - 3_600_000).toISOString(), created_by: "character", every: "1d" }] });
      await daemon.runtime.reminders.ring("ada", now);
      expect((await runCommand(client, "error_log", {}))["data"]).toMatchObject({ errors: { count: 1, recent: [{ error_type: "wake", message: "Timed out before the character responded", context: "ada/look-at-the-sky" }] } });
    } finally {
      client.close();
    }
    await daemon.shutdown();
    expect(await notified()).toEqual(["Look at the sky · ada: Response failed: Timed out before the character responded"]);
  });

  test("a reply that fails and a wake that does are listed among the errors until the daemon restarts, with where and why, and one that was stopped isn't", async () => {
    const place = await layout(`${MODEL_CONFIG}\n[wakes]\nenabled = true\n`);
    const nothing = { errors: { count: 0, recent: [] }, key_fallbacks: { count: 0, recent: [] } };
    const daemon = await start(place, [], { anthropic: {
      ...scriptedProvider(""),
      async *stream(request: SidecarRequest, signal?: AbortSignal) {
        yield { type: "start", model: request.model };
        if (!JSON.stringify(request.messages.at(-1)).includes("take your time")) throw refusal();
        await new Promise((_resolve, reject) => { signal?.addEventListener("abort", () => { reject(new DOMException("stopped", "AbortError")); }); });
      },
    } });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      const listed = async () => (await runCommand(client, "error_log", {}))["data"];
      expect(await listed()).toEqual(nothing);
      client.send({ type: "message", rid: "stopped", text: "take your time", stream: true, images: [] });
      await client.awaitFrame("stream_start");
      client.send({ type: "cancel", rid: "stopped" });
      await client.awaitFrame("request_finished");
      await finishTurn(client, "hi");
      const now = Date.now();
      writeReminders(daemon.runtime.config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(now - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(now - 3_600_000).toISOString(), created_by: "character" }] });
      await daemon.runtime.reminders.ring("ada", now);
      expect(await listed()).toMatchObject({ errors: { count: 2, recent: [
        { error_type: "reply", message: "HTTP 400: the model went away", context: "ada/main" },
        { error_type: "wake", message: "HTTP 400: the model went away", context: "ada/look-at-the-sky" },
      ] } });
    } finally {
      client.close();
    }
    daemon.stop();
    await daemon.done;
    const later = await Client.open(await start(place, [], { anthropic: scriptedProvider("") }), "ada");
    try {
      await later.awaitFrame("history");
      expect((await runCommand(later, "error_log", {}))["data"]).toEqual(nothing);
    } finally {
      later.close();
    }
  });

  test("status says which model answers for the character, how many turns and tokens its conversation holds, what they used, and at which hour the user wrote", async () => {
    const daemon = await start(await layout(MODEL_CONFIG), [], { anthropic: scriptedProvider("hello back") });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      const hours = [new Date().getHours()];
      for (const text of ["hi", "and again"]) await finishTurn(client, text);
      hours.push(new Date().getHours());
      const data = (await runCommand(client, "status", {}))["data"] as { context_tokens: number; activity: { hour_histogram: number[] } };
      expect(data).toMatchObject({ character: "ada", active_model: "anthropic:claude-opus-4-8", turn_count: 2, tokens: { input: 8, output: 4, cache_read: 0, cache_write: 0 } });
      expect(data.context_tokens).toBeGreaterThan(0);
      const wrote = data.activity.hour_histogram.flatMap((share, hour) => share > 0 ? [hour] : []);
      expect([wrote.length > 0, wrote.every((hour) => hours.includes(hour))]).toEqual([true, true]);
    } finally {
      client.close();
    }
  });

  test("a key that was refused is listed with the one used instead, until the daemon restarts", async () => {
    const keys = ["primary", "spare"].map((name) => `[[providers.anthropic.keys]]\nname = "${name}"\napi_key_env = "SHORE_TEST_${name.toUpperCase()}_KEY"\n`).join("");
    const place = await layout(MODEL_CONFIG.replace('api_key_env = "SHORE_TEST_KEY"\n', keys));
    Object.assign(place.env, { SHORE_TEST_PRIMARY_KEY: "sk-primary", SHORE_TEST_SPARE_KEY: "sk-spare" });
    const answering = scriptedProvider("hello back");
    const provider = { ...answering, async *stream(request: SidecarRequest) {
      if (request.api_key === "sk-primary") throw Object.assign(new Error("unauthorized"), { status: 401 });
      yield* answering.stream(request);
    } } as SidecarProvider;
    const fallbacks = async (daemon: RunningDaemon, said: string | undefined): Promise<unknown> => {
      const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
      try {
        await client.awaitFrame("history");
        if (said !== undefined) await finishTurn(client, said);
        return ((await runCommand(client, "error_log", {}))["data"] as { key_fallbacks: unknown }).key_fallbacks;
      } finally {
        client.close();
      }
    };
    const daemon = await start(place, [], { anthropic: provider });
    expect(await fallbacks(daemon, "hi")).toMatchObject({ count: 1, recent: [{ provider: "anthropic", from_key: "primary", to_key: "spare", character: "ada", status: 401 }] });
    daemon.stop();
    await daemon.done;
    expect(await fallbacks(await start(place, [], { anthropic: provider }), undefined)).toEqual({ count: 0, recent: [] });
  });

  test("a message in another thread leaves the reply under way in the first alone, and both are written at the same time", async () => {
    const place = await layout(MODEL_CONFIG);
    let release = (): void => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const writing: string[] = [];
    const daemon = await start(place, [], { anthropic: {
      ...scriptedProvider(""),
      async *stream(request: SidecarRequest) {
        const about = JSON.stringify(request.messages.at(-1)).includes("the roof") ? "the roof" : "the garden";
        writing.push(about);
        await held;
        yield* scriptedProvider(`About ${about}.`).stream(request);
      },
    } });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      await runCommand(client, "create_thread", { name: "garden" });
      await runCommand(client, "switch_thread", { name: "main" });
      client.send({ type: "message", rid: "first", text: "How is the roof?", stream: true, images: [] });
      await until(() => writing.length === 1, "the first reply to be under way");
      await runCommand(client, "switch_thread", { name: "garden" });
      client.send({ type: "message", rid: "second", text: "How is the garden?", stream: true, images: [] });
      await until(() => writing.length === 2, "the second reply to be under way beside the first");
      release();
      await until(() => client.frames.filter((frame) => frame["type"] === "request_finished").length === 2, "both replies to end");
      const said = async (thread: string): Promise<string[]> => (await daemon.runtime.registry.getOrCreate("ada", thread)).historySnapshot({}).messages.map((message) => message.content);
      expect([await said("main"), await said("garden")]).toEqual([["How is the roof?", "About the roof."], ["How is the garden?", "About the garden."]]);
    } finally {
      release();
      client.close();
    }
  });

  test("a chat turn is recorded in the call store", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("hello back") });
    const client = await Client.open(daemon, "ada");
    try {
      client.send({ type: "message", text: "hi", stream: true, images: [] });
      await client.awaitFrame("stream_end");

      const store = daemon.runtime.callStore;
      expect(store).toBeDefined();
      expect(required(store).callCount()).toBe(1);
      expect(required(required(store).queryCalls({ limit: 1 })[0]).character).toBe("ada");
    } finally {
      client.close();
    }
  });

  test("a conversation change is pushed to everyone connected", async () => {
    const place = await layout();
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    try {
      expect((await client.awaitFrame("history"))["messages"]).toEqual([]);
      client.frames.length = 0;

      const engine = await daemon.runtime.registry.getOrCreate("ada");
      await engine.appendMessage({
        msg_id: "m_test",
        role: "user",
        content: "hello",
        images: [],
        content_blocks: [],
        timestamp: new Date().toISOString(),
      });

      const history = await client.awaitFrame("history");
      expect((history["messages"] as { content: string }[]).at(-1)?.content).toBe("hello");
    } finally {
      client.close();
    }
  });
});

describe("a browser opening a thread", () => {
  test("is given links for its pictures and avatars, which the daemon answers from the thread, its compacted segments and the character", async () => {
    const place = await layout();
    const [face, open, kept] = await Promise.all([8, 9, 10].map((size) => sizedImage(size, size))) as [Buffer, Buffer, Buffer];
    await writeFile(join(place.root, "config", "characters", "ada", "avatar.png"), face);
    const daemon = await start(place);
    const origin = required(daemon.web).origin;
    const { code } = await (await fetch(`${origin}/api/login-code`, { method: "POST", headers: { authorization: `Bearer ${await signedInCli(origin)}` } })).json() as { code: string };
    const cookie = (await fetch(`${origin}/api/login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code }) }))
      .headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const { registry } = daemon.runtime;
    const thread = "soup";
    await registry.createThread("ada", thread);
    await (await registry.getOrCreate("ada", thread)).appendMessage({
      msg_id: "m_test", role: "user", content: "", images: [], timestamp: new Date().toISOString(),
      content_blocks: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: open.toString("base64") } }],
    });
    const blobs = imageBlobDir(registry.globalConfig().dirs.cache, `ada/${thread}`);
    await mkdir(blobs, { recursive: true });
    const keptFile = `${sha256Hex(kept)}.png`;
    await writeFile(join(blobs, keptFile), kept);

    const browser = new BrowserSocket(origin, cookie);
    try {
      await browser.attach("ada", thread, [MULTIMODAL_TOOL_RESULTS]);
      const hello = await browser.frame("hello") as Extract<ServerMessage, { type: "hello" }>;
      const history = await browser.frame("history") as Extract<ServerMessage, { type: "history" }>;
      const block = history.messages[0]?.content_blocks[1];
      const get = async (path: string | undefined) => {
        const found = await fetch(`${origin}${required(path)}`, { headers: { cookie } });
        return found.ok ? sha256Hex(new Uint8Array(await found.arrayBuffer())) : found.status;
      };
      const link = block?.type === "image" ? required(block.source.url) : "";
      expect(await get(link)).toBe(sha256Hex(open));
      expect(await get(hello.characters.find((character) => character.name === "ada")?.avatar?.url)).toBe(sha256Hex(face));
      const folder = dirname(link);
      expect(await get(`${folder}/${keptFile}`)).toBe(sha256Hex(kept));
      expect(await get(`${folder}/${"0".repeat(64)}.png`)).toBe(404);
      const opened = spyOn(registry, "getOrCreate");
      try {
        expect(await get(`/api/threads/ada/nowhere/pictures/${basename(link)}`)).toBe(404);
        expect(await get(`/api/threads/nobody/${thread}/pictures/${basename(link)}`)).toBe(404);
        expect(opened, "a thread that isn't there is never opened").not.toHaveBeenCalled();
      } finally { opened.mockRestore(); }
      expect(await get(`/api/avatars/nobody/${sha256Hex(face)}`)).toBe(404);
    } finally { await browser.close(); }
  });
});

describe("hot reload", () => {
  async function untilAdopted(check: () => boolean, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("the config was never adopted");
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    }
  }

  test("a reload that is told to takes an edited prompt file of the config folder into a thread on a Claude model, which otherwise keeps the prompt it started with", async () => {
    const place = await layout(`${MODEL_CONFIG}\n[[prompt]]\nfile = "house.md"\n`);
    const house = join(place.root, "config", "house.md");
    await writeFile(house, "House, first.");
    const systems: string[] = [];
    const daemon = await start(place, [], { anthropic: {
      ...scriptedProvider(""),
      stream: (request: SidecarRequest) => { systems.push(JSON.stringify(request.system)); return scriptedProvider("Hello.").stream(request); },
    } });
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      await finishTurn(client, "hi");
      await writeFile(house, "House, second.");
      await finishTurn(client, "still there?");
      const reload = async (args: object) => (await runCommand(client, "config_reload", args))["data"];
      expect(await reload({})).toMatchObject({ applied: false, changed_prompt_files: ["house.md"] });
      expect(await reload({ apply: true, refresh_prompts: true })).toMatchObject({ applied: true, changed_prompt_files: ["house.md"], prompts_refreshed: true });
      await finishTurn(client, "and now?");
      expect(systems.map((system) => /House, (first|second)/.exec(system)?.[1])).toEqual(["first", "first", "second"]);
      expect(await reload({})).toMatchObject({ changed_prompt_files: [] });
    } finally {
      client.close();
    }
  });

  test("a client showing a thread is sent it again once a changed config is taken up, with the model that counts now", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    try {
      expect(await client.awaitFrame("history")).toMatchObject({ config: { active_model: "anthropic:claude-opus-4-8" } });
      await runCommand(client, "create_thread", { name: "garden" });
      await runCommand(client, "switch_thread", { name: "garden" });
      client.frames.length = 0;
      await writeFile(place.configPath, MODEL_CONFIG.replace("claude-opus-4-8", "claude-sonnet-4-6"));
      const shown = () => client.frames.filter((frame) => frame["type"] === "history").map((frame) => [frame["selected_thread"], (frame["config"] as { active_model: string }).active_model]);
      await until(() => shown().some(([thread, model]) => thread === "garden" && model === "anthropic:claude-sonnet-4-6"), "the thread being sent again with the new model");
    } finally {
      client.close();
    }
  });

  test("a config that will not parse changes nothing", async () => {
    const place = await layout();
    const daemon = await start(place);
    await writeFile(place.configPath, `[tools]\nmax_result_chars = 4242\n`);
    await untilAdopted(
      () => daemon.runtime.registry.globalConfig().app.tools.max_result_chars === 4242,
    );
    const client = await Client.open(daemon, "ada");
    try {

      await writeFile(place.configPath, "[tools]\nmax_result_chars = ");
      await client.awaitFrame("config_warning");

      expect(daemon.runtime.registry.globalConfig().app.tools.max_result_chars).toBe(4242);
    } finally {
      client.close();
    }
  });

  test("a reload that changes a startup-owned section says a restart is needed, and one that changes nothing of that kind doesn't", async () => {
    const place = await layout();
    const info = spyOn(shoreLog, "info");
    const warn = spyOn(shoreLog, "warn");
    const reloads = () => info.mock.calls.filter(([line]) => String(line).startsWith("shore: config hot reload applied")).length;
    const restarts = () => warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("startup-owned changes"));
    try {
      await start(place);
      await writeFile(place.configPath, "[tools]\nmax_result_chars = 4242\n");
      await until(() => reloads() === 1, "a reload of a setting that applies at once");
      expect(restarts()).toEqual([]);
      await writeFile(place.configPath, '[tools]\nmax_result_chars = 4242\n[daemon]\nshutdown_grace = "1m"\n');
      await until(() => reloads() === 2, "a reload of a startup-owned setting");
      expect(restarts()).toEqual(["shore: config hot reload saw startup-owned changes ([daemon]); restart the daemon to apply them"]);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  test("a character's pictures are opened to the user its tools run as, and closed again, without a restart", async () => {
    const place = await layout("", ["ada"]);
    const folder = join(place.env.XDG_CACHE_HOME ?? "", "shore", "characters", "ada");
    const pictures = join(folder, "images");
    await mkdir(pictures, { recursive: true });
    const uid = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    const call = Object.getOwnPropertyDescriptor(CharacterWorkspace.prototype, "call")?.value as typeof CharacterWorkspace.prototype.call;
    const asked: string[] = [];
    const reach = spyOn(CharacterWorkspace.prototype, "call").mockImplementation(function (this: CharacterWorkspace, op, args, signal) {
      if (op !== "exists") return call.call(this, op, args, signal);
      asked.push(JSON.stringify(args));
      return Promise.resolve([true]);
    } as typeof CharacterWorkspace.prototype.call);
    const info = spyOn(shoreLog, "info");
    const reloads = () => info.mock.calls.filter(([line]) => String(line).startsWith("shore: config hot reload applied")).length;
    try {
      await start(place);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);

      await writeFile(place.configPath, `[tools]\nuser = "${String(uid)}:${String(gid)}"\n`);
      await until(() => reloads() === 1, "the reload giving ada's tools a user");
      expect([(await stat(folder)).mode & 0o777, (await stat(folder)).gid]).toEqual([0o710, gid]);

      await writeFile(place.configPath, "");
      await until(() => reloads() === 2, "the reload taking it away");
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect(asked).toEqual([JSON.stringify({ paths: [pictures] })]);
    } finally {
      info.mockRestore();
      reach.mockRestore();
    }
  });
});

describe("going down", () => {
  test("a client following events is told, and the instance is unregistered", async () => {
    const place = await layout();
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    try {
      const events = await fetch(`${required(daemon.web).origin}/api/events?character=ada`, { headers: { authorization: `Bearer ${await signedInCli(required(daemon.web).origin)}` } });
      expect(events.headers.get("content-type")).toBe("application/x-ndjson");
      const reader = required(events.body).pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      const told = () => text.split("\n").filter((line) => line !== "").map((line) => (JSON.parse(line) as Record<string, unknown>)["type"]);
      daemon.server.broadcast({ type: "config_warning", path: "chat.model", message: "gone" });
      while (!told().includes("config_warning")) text += (await reader.read()).value ?? "";
      daemon.stop();
      await daemon.done;
      for (let next = await reader.read(); !next.done; next = await reader.read()) text += next.value;
      expect(told()).toEqual(["ping", "config_warning", "shutdown"]);
      expect(await instances(place)).toEqual([]);
      expect(
        existsSync(join(daemon.runtime.config.dirs.data, DATA_DIRECTORY_LEASE_FILE)),
      ).toBe(false);
    } finally {
      client.close();
      running.length = 0;
    }
  });

  test("the exit timer waits its full delay, then says why and exits with success", () => {
    jest.useFakeTimers();
    const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const warnings: string[] = [];
    try {
      exitIfStillRunning({ info: () => {}, warn: (msg) => warnings.push(msg), error: () => {} }, 1000);
      jest.advanceTimersByTime(999);
      expect(exit).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(exit).toHaveBeenCalledWith(0);
      expect(warnings).toEqual(["Still running after shutting down; exiting anyway"]);
    } finally {
      exit.mockRestore();
      jest.useRealTimers();
    }
  });

  test("a process still held open after shutting down exits anyway and says so, and one with nothing open does not wait", async () => {
    const after = async (held: boolean): Promise<{ code: number; stderr: string; ms: number }> => {
      const started = Date.now();
      const child = Bun.spawn([process.execPath, "-e", [
        `import { exitIfStillRunning } from ${JSON.stringify(join(import.meta.dir, "../src/daemon/run.ts"))};`,
        held ? "setInterval(() => {}, 1000);" : "",
        `exitIfStillRunning({ warn: (msg) => console.error(msg) }, ${held ? "100" : "60_000"});`,
      ].join("\n")], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      return { code, stderr, ms: Date.now() - started };
    };

    const [held, idle] = await Promise.all([after(true), after(false)]);

    expect(held).toMatchObject({ code: 0, stderr: "Still running after shutting down; exiting anyway\n" });
    expect(idle).toMatchObject({ code: 0, stderr: "" });
    expect(idle.ms).toBeLessThan(30_000);
  });

  test("a turn still in flight is waited for, not abandoned mid-flight", async () => {
    const place = await layout(MODEL_CONFIG);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let settled = false;
    const daemon = await start(place, [], {
      anthropic: heldProvider(held, "late", () => {
        settled = true;
      }),
    });
    const client = await Client.open(daemon, "ada");
    try {
      client.send({ type: "message", text: "hi", stream: true, images: [] });
      await client.awaitFrame("stream_start");
      expect([settled, daemon.leftWorkRunning()], "the turn is parked mid-stream before the daemon stops").toEqual([false, false]);

      void daemon.shutdown();
      setTimeout(release, 100);
      await daemon.done;
      running.length = 0;

      expect([settled, daemon.leftWorkRunning()]).toEqual([true, false]);
    } finally {
      client.close();
    }
  });

  test("a command that is under way is finished first, though no work is running and the daemon is told to stop at once", async () => {
    const place = await layout();
    const daemon = await start(place);
    const client = await Client.open(daemon, "ada");
    const taking = Promise.withResolvers<void>();
    const taken = Promise.withResolvers<void>();
    const snapshot = daemon.runtime.snapshotGate.withSnapshot(async () => {
      taking.resolve();
      await taken.promise;
    });
    await taking.promise;
    let stopped = false;
    try {
      await client.peer.send(decodeClientMessage({ type: "command", name: "create_thread", args: { name: "Garden" } }));
      daemon.stop();
      void daemon.done.then(() => { stopped = true; });
      await Bun.sleep(300);
      expect(stopped).toBe(false);
    } finally {
      taken.resolve();
      await snapshot;
      await daemon.done;
      running.length = 0;
      client.close();
    }
    expect((await readThreadsIndex(daemon.runtime.config.dirs.data, "ada"))?.threads.map(({ id }) => id)).toEqual(["main", "Garden"]);
  });

  test("a shutdown stops anyway once the grace period runs out", async () => {
    const place = await layout(`${MODEL_CONFIG}[daemon]\nshutdown_grace = "1s"\n`);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const daemon = await start(place, [], { anthropic: heldProvider(held, "too late", () => {}) });
    const client = await Client.open(daemon, "ada");
    try {
      const events = await fetch(`${required(daemon.web).origin}/api/events?character=ada`, { headers: { authorization: `Bearer ${await signedInCli(required(daemon.web).origin)}` } });
      client.send({ type: "message", text: "hi", stream: true, images: [] });
      await client.awaitFrame("stream_start");
      const began = Date.now();
      await daemon.shutdown();
      expect(Date.now() - began).toBeGreaterThanOrEqual(900);
      expect((await events.text()).trim().split("\n").at(-1)).toBe('{"type":"shutdown"}');
      release();
    } finally {
      client.close();
    }
  });

  test("a shutdown first notifies of what nobody has read, a reply and one that failed, which leaves its thread unread", async () => {
    const place = await layout("", ["ada", "bea"]);
    const notified = await notifying(place);
    const answers = scriptedProvider("hello back");
    const daemon = await start(place, [], {
      anthropic: { ...answers, stream: (request, ...rest) => {
        if (JSON.stringify(request.messages).includes("please fail")) throw refusal();
        return answers.stream(request, ...rest);
      } },
    });
    const [ada, bea] = [await Client.open(daemon, "ada"), await Client.open(daemon, "bea")];
    try {
      ada.send({ type: "message", text: "hi", stream: true, images: [] });
      await ada.awaitFrame("stream_end");
      bea.send({ type: "message", text: "please fail", stream: true, images: [] });
      await until(() => bea.frames.some((frame) => frame["type"] === "thread_unread" && frame["character"] === "bea" && frame["unread"] === 1), "the failed reply counting as unread");
      await daemon.shutdown();
      expect(await notified()).toEqual(["main · ada: hello back", "main · bea: Response failed: HTTP 400: the model went away"]);
    } finally {
      ada.close();
      bea.close();
    }
  });

  test("web UI settings a browser saved are there when the daemon starts again", async () => {
    const place = await layout('[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n');
    const page = async (daemon: RunningDaemon, save?: Record<string, string>) => {
      const origin = required(daemon.web).origin;
      const post = async (path: string, body: unknown, cookie = "") => await fetch(`${origin}${path}`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
      const { code } = await (await fetch(`${origin}/api/login-code`, { method: "POST", headers: { authorization: `Bearer ${await signedInCli(origin)}` } })).json() as { code: string };
      const cookie = (await post("/api/login", { code })).headers.get("set-cookie")?.split(";", 1)[0] ?? "";
      if (save !== undefined) expect((await post("/api/preferences", { values: save }, cookie)).status).toBe(200);
      return await (await post("/api/preferences/list", {}, cookie)).json();
    };
    const first = await start(place);
    expect(await page(first, { "shore.theme": "fog" })).toEqual({ values: { "shore.theme": "fog" } });
    first.stop();
    await first.done;
    running.length = 0;
    expect(await page(await start(place))).toEqual({ values: { "shore.theme": "fog" } });
  });

  test("a cache that was being kept warm is pinged when it would have been, unless what the character is sent has changed", async () => {
    for (const [change, config, pings] of [["nothing", "", 1], ["the tools", "[tools]\nenabled = [\"read\"]\n", 0]] as const) {
      const place = await layout(MODEL_CONFIG);
      const sent: SidecarRequest[] = [];
      const provider = scriptedProvider("hello back");
      const pinged: SidecarProvider = {
        stream: (request) => { sent.push(request); return provider.stream(request); },
        generate: async (request) => {
          if (request.context?.call_type === "keepalive") sent.push(request);
          return { model: request.model, content: "", content_blocks: [], finish_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 4096, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        },
      };
      const before = await start(place, [], { anthropic: pinged });
      const client = await Client.open(before, "ada", ["request-lifecycle"]);
      await client.awaitFrame("history");
      await runCommand(client, "set_model_setting", { key: "cache_keepalive", value: "55m" });
      await finishTurn(client, "hi");
      await runCommand(client, "create_thread", { name: "side" });
      await finishTurn(client, "still in the first one");
      const due = required(before.runtime.keepalive.nextPingAt("ada"));
      client.close();
      before.stop();
      await before.done;

      await writeFile(place.configPath, MODEL_CONFIG + config);
      const { keepalive } = (await start(place, [], { anthropic: pinged })).runtime;
      const restored = required(keepalive.nextPingAt("ada"));
      expect([keepalive.warmThread("ada"), due - restored < 1000], change).toEqual(["main", true]);
      const [, reply] = sent.splice(0);
      const clock = spyOn(Date, "now").mockReturnValue(restored);
      try {
        await keepalive.tick();
      } finally {
        clock.mockRestore();
      }
      expect(sent.map((request) => [request.context?.call_type, request.context?.thread]), change).toEqual(Array.from({ length: pings }, () => ["keepalive", "main"]));
      for (const ping of sent) {
        expect([ping.system, ping.tools]).toEqual([required(reply).system, required(reply).tools]);
        expect(ping.messages.slice(0, required(reply).messages.length)).toEqual(required(reply).messages);
        expect(JSON.stringify(ping.messages)).toContain("still in the first one");
      }
    }
  });

  test("the port is free afterwards", async () => {
    const place = await layout();
    const daemon = await start(place);
    const port = required(daemon.web).port;
    daemon.stop();
    await daemon.done;
    running.length = 0;

    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", resolve);
    });
    await new Promise<void>((resolve) => {
      probe.close(() => resolve());
    });
  });
});

async function talk(client: Client, texts: readonly string[]): Promise<void> {
  for (const text of texts) {
    client.frames.length = 0;
    client.send({ type: "message", text, stream: true, images: [] });
    await client.awaitFrame("new_message");
    await client.awaitFrame("stream_end");
  }
}

async function command(client: Client, name: string, args: unknown): Promise<void> {
  client.frames.length = 0;
  client.send({ type: "command", name, args });
  await client.awaitFrame("command_output");
}

describe("a daemon that stays up", () => {
  const session = { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main" };
  const handlerFor = (daemon: RunningDaemon, log?: MessageHandlerDeps["log"]): MessageHandlerDeps => buildMessageHandlerDeps({
    runtime: daemon.runtime, providers: daemon.runtime.providers, autonomy: new TurnAutonomyBridge(daemon.runtime.autonomy), diagnostics: new Diagnostics(),
    router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, uploads: testUploads(), emitEvent: () => {}, ...(log === undefined ? {} : { log }),
  });

  test("a conversation compacted while the daemon runs is archived, and the chat log index takes in what was archived", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("noted") });
    const client = await Client.open(daemon, "ada");
    await talk(client, ["the lamp is lit", "two", "three"]);
    await command(client, "compact", { keep_turns: 0 });
    client.close();

    expect(threadActivityNow(daemon.runtime.config.dirs.data, "ada", "main").turns).toBe(0);
    expect(threadActivityNow(daemon.runtime.config.dirs.data, "ada", "main").last_active, "the thread still sorts by when it was last used").toBeDefined();
    const index = daemon.runtime.historyIndex;
    await untilAsync(async () => {
      await index.runOnce();
      const db = new Database(required(index.progress("ada")).indexPath, { readonly: true });
      try {
        return (db.query("SELECT count(*) AS n FROM messages WHERE text = 'the lamp is lit'").get() as { n: number }).n === 1;
      } finally {
        db.close();
      }
    }, "the archived turns being indexed");
  });

  test("a command waits for a snapshot being taken, one cancelled before its turn isn't run, and the handler logs where it is told to", async () => {
    const daemon = await start(await layout(MODEL_CONFIG), [], { anthropic: scriptedProvider("noted") });
    const handler = handlerFor(daemon);
    const threads = (signal: AbortSignal) => handler.dispatchCommand({ name: "list_threads", args: {} }, { session, rid: "threads", kind: "command" }, signal);

    const taking = Promise.withResolvers<void>();
    const taken = Promise.withResolvers<void>();
    const snapshot = daemon.runtime.snapshotGate.withSnapshot(async () => {
      taking.resolve();
      await taken.promise;
    });
    await taking.promise;
    const answered = threads(new AbortController().signal).then((frame) => frame.type);
    expect(await Promise.race([answered, Bun.sleep(200).then(() => "waiting")])).toBe("waiting");
    taken.resolve();
    await snapshot;
    expect(await answered).toBe("command_output");

    expect(await outcomeOf(threads(AbortSignal.abort()))).toThrow("The operation was aborted.");

    const log = { error: () => {} };
    expect(handlerFor(daemon, log).log).toBe(log);
    expect("log" in handler).toBe(false);
  });
});

describe("refusing to start", () => {
  test("a live daemon already owning the data directory is named", async () => {
    const place = await layout();
    const daemon = await start(place, ["--instance-id", "existing-owner"]);

    let caught: unknown;
    try {
      await startDaemon({
        argv: [
          "--config",
          place.configPath,
          "--addr",
          "127.0.0.1:0",
          "--instance-id",
          "blocked-owner",
        ],
        env: place.env,
        providers: {},
        instancesPath: place.instancesPath,
      });
    } catch (e) {
      caught = e;
    }

    expect((caught as StartupError).kind).toBe("own_data_directory");
    expect((caught as StartupError).message).toContain("existing-owner");
    expect((caught as StartupError).message).toContain(`PID ${process.pid}`);
    expect((await instances(place)).map((entry) => entry.id)).toEqual([daemon.instanceId]);
  });

  test("a port already in use fails as itself, before the stores are opened", async () => {
    const place = await layout();
    const taken = createServer();
    await new Promise<void>((resolve, reject) => {
      taken.once("error", reject);
      taken.listen(0, "127.0.0.1", resolve);
    });
    const address = taken.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;

    let caught: unknown;
    try {
      await startDaemon({
        argv: ["--config", place.configPath, "--addr", `127.0.0.1:${port}`],
        env: place.env,
        providers: {},
        instancesPath: place.instancesPath,
      });
    } catch (e) {
      caught = e;
    } finally {
      await new Promise<void>((resolve) => {
        taken.close(() => resolve());
      });
    }

    expect((caught as StartupError).kind).toBe("server_run");
    expect((caught as StartupError).message).toContain(`127.0.0.1:${port}`);
    expect(existsSync(place.instancesPath)).toBe(false);
  });

  test("data from before 4.77 that was never brought up to date is named as itself, with the release that converts it, and the data directory is let go", async () => {
    const place = await layout();
    const data = resolveShoreDirs(place.env).data;
    const attachments = join(data, "media", "ada", "attachments");
    await mkdir(attachments, { recursive: true });
    const options = { argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath };

    const failure = await refused(options);

    expect(failure.kind).toBe("server_run");
    expect(failure.message).toBe(new OutdatedDatabaseError(join(data, "shore.db"), [`pictures in ${attachments}`]).message);
    await rm(attachments, { recursive: true });
    running.push(await startDaemon(options));
  });
});

function recorder(): { log: Logger; lines: string[]; fields: Map<string, Record<string, unknown> | undefined> } {
  const lines: string[] = [];
  const fields = new Map<string, Record<string, unknown> | undefined>();
  const noted = (line: string, given?: Record<string, unknown>): void => {
    lines.push(line);
    fields.set(line, given);
  };
  return { lines, fields, log: { info: (msg, given) => { noted(msg, given); }, warn: (msg, given) => { noted(`warn: ${msg}`, given); }, error: (msg, given) => { noted(`error: ${msg}`, given); } } };
}

async function listening(port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  const held = createServer();
  await new Promise<void>((resolve, reject) => {
    held.once("error", reject);
    held.listen(port, "127.0.0.1", resolve);
  });
  const address = held.address();
  return {
    port: typeof address === "object" && address !== null ? address.port : 0,
    close: async () => { await new Promise<void>((resolve) => { held.close(() => resolve()); }); },
  };
}

function listeningPorts(): Set<number> {
  const ours = new Set(readdirSync("/proc/self/fd").flatMap((descriptor) => {
    try {
      const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/self/fd/${descriptor}`))?.[1];
      return inode === undefined ? [] : [inode];
    } catch {
      return [];
    }
  }));
  const ports = new Set<number>();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    for (const line of readFileSync(table, "utf8").split("\n").slice(1)) {
      const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
      if (state === "0A" && inode !== undefined && ours.has(inode)) ports.add(Number.parseInt(local?.split(":").at(-1) ?? "", 16));
    }
  }
  return ports;
}

function openedSince(before: ReadonlySet<number>): number[] {
  return [...listeningPorts()].filter((port) => !before.has(port));
}

async function refused(options: DaemonOptions): Promise<StartupError> {
  try {
    running.push(await startDaemon(options));
  } catch (e) {
    return e as StartupError;
  }
  throw new Error("the daemon started");
}

describe("what a daemon tells its log", () => {
  test("each part logs to it as the daemon comes up and as it goes down, and nothing that didn't happen is reported", async () => {
    const place = await layout();
    const { log, lines } = recorder();
    const daemon = await startDaemon({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, log });
    running.push(daemon);
    await until(() => ["Listening", "message handler started", "Config hot reload watcher started", "Auto-discovery loop started"].every((line) => lines.includes(line)), "every part saying it started");
    await daemon.shutdown();
    await daemon.done;
    expect(["Config hot reload watcher stopped", "Auto-discovery loop stopped", "Unregistered daemon instance", "Daemon shut down cleanly"].filter((line) => !lines.includes(line))).toEqual([]);
    expect(lines.filter((line) => /client token|Created default config|Could not release|Waiting for running work/.test(line))).toEqual([]);
  });

  test("a daemon that has to write its own config says it did, and writes no token", async () => {
    const root = await mkdtemp(join(tmpdir(), "shore-daemon-"));
    const env = { XDG_CONFIG_HOME: join(root, "xdg-config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "runtime"), HOME: root };
    const { log, lines } = recorder();
    const daemon = await startDaemon({ argv: ["--addr", "127.0.0.1:0"], env, providers: {}, instancesPath: join(root, "instances.json"), log, autoDiscovery: false });
    running.push(daemon);
    expect(lines.filter((line) => /Created default config|token/.test(line))).toEqual(["Created default config.toml"]);
    expect(existsSync(join(root, "xdg-config", "shore", "token"))).toBe(false);
  });

  test("a shutdown waiting on a turn says so, and status says when it asked to stop and when it stops waiting", async () => {
    const place = await layout(`${MODEL_CONFIG}[daemon]\nshutdown_grace = "30s"\n`);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { log, lines } = recorder();
    const daemon = await startDaemon({
      argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env,
      providers: { anthropic: heldProvider(held, "late", () => {}) }, instancesPath: place.instancesPath, log,
    });
    running.push(daemon);
    const client = await Client.open(daemon, "ada");
    try {
      client.send({ type: "message", text: "hi", stream: true, images: [] });
      await client.awaitFrame("stream_start");
      const asked = Date.now();
      const stopping = daemon.shutdown();
      await until(() => lines.includes("Waiting for running work to finish before stopping"), "the shutdown saying what it waits for");
      client.frames.length = 0;
      client.send({ type: "message", text: "one more", stream: true, images: [] });
      expect((await client.awaitFrame("error"))["code"]).toBe("busy");
      client.send({ type: "command", name: "status", args: {} });
      const status = await client.awaitFrame("command_output");
      const window = (status["data"] as { running: { shutdown: { requested_at: string; deadline: string } } }).running.shutdown;
      expect(Date.parse(window.deadline) - Date.parse(window.requested_at)).toBe(30_000);
      expect(Math.abs(Date.parse(window.requested_at) - asked)).toBeLessThan(5_000);
      release();
      await stopping;
      await daemon.done;
    } finally {
      client.close();
    }
  });
});

describe("a daemon going down", () => {
  test("closes its stores, leaves no file of its own open, and lets go of its data directory", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], { anthropic: scriptedProvider("hello") });
    const client = await Client.open(daemon, "ada");
    try {
      await talk(client, ["hi"]);
      expect((await client.awaitFrame("thread_unread"))["character"]).toBe("ada");
    } finally {
      client.close();
    }
    daemon.stop();
    await daemon.done;
    running.length = 0;
    expect(() => daemon.runtime.callStore?.callCount()).toThrow();
    expect(handlesUnder(place.root)).toBe(0);
    expect((await start(place)).web?.port).toBeGreaterThan(0);
  });
});

describe("a daemon coming up", () => {
  test("makes a character by command that it can talk to at once, without waiting for the config watcher", async () => {
    const place = await layout(MODEL_CONFIG);
    const daemon = await start(place, [], {}, false);
    const client = await Client.open(daemon, "ada");
    try {
      await client.awaitFrame("history");
      client.send({ type: "command", rid: "make", name: "create_character", args: { name: "bo" } });
      const made = await client.awaitFrame("command_output");
      const configDir = dirname(place.configPath);
      expect(made["data"]).toEqual({ character: "bo", config_dir: join(configDir, "characters", "bo"), workspace_dir: join(configDir, "characters", "bo", "workspace") });
      expect(daemon.runtime.registry.availableCharacters()).toEqual(["ada", "bo"]);
    } finally {
      client.close();
    }
  });

  test("told to take no connections, runs without listening anywhere, unless it is started with an address", async () => {
    const free = await listening();
    await free.close();
    const place = await layout(`${MODEL_CONFIG}[daemon.web]\nenabled = false\nbind_addr = "127.0.0.1:${String(free.port)}"\n`);
    const options = { env: place.env, providers: {}, instancesPath: place.instancesPath, watchConfig: false, autoDiscovery: false };
    const before = listeningPorts();
    const silent = await startDaemon({ ...options, argv: ["--config", place.configPath] });
    running.push(silent);
    expect([silent.web, openedSince(before)]).toEqual([undefined, []]);
    expect(await outcomeOf(fetch(`http://127.0.0.1:${String(free.port)}/api/sign-in`))).toThrow();
    const client = await Client.open(silent, "ada");
    try {
      expect((await runCommand(client, "status", {}))["type"]).toBe("command_output");
    } finally {
      client.close();
    }
    silent.stop();
    await silent.done;
    running.length = 0;

    const heard = await startDaemon({ ...options, argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"] });
    running.push(heard);
    expect((await fetch(`http://127.0.0.1:${String(required(heard.web).port)}/api/sign-in`)).status).toBe(200);
  });

  test("makes the workspace folder SHORE_WORKSPACE_DIR names, with the folders above it", async () => {
    const place = await layout("", []);
    const workspace = join(place.root, "deep", "nested", "workspace");
    const { log, lines } = recorder();
    const daemon = await startDaemon({
      argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: { ...place.env, SHORE_WORKSPACE_DIR: workspace },
      providers: {}, instancesPath: place.instancesPath, autoDiscovery: false, log,
    });
    running.push(daemon);
    expect(existsSync(workspace)).toBe(true);
    expect(lines).not.toContain("Auto-discovery loop started");
  });
});

describe("a daemon that fails to start", () => {
  test("on a port already in use leaves its data directory free for the next start", async () => {
    const place = await layout();
    const taken = await listening();
    const { log, lines } = recorder();
    try {
      expect((await refused({ argv: ["--config", place.configPath, "--addr", `127.0.0.1:${taken.port}`], env: place.env, providers: {}, instancesPath: place.instancesPath, log })).kind).toBe("server_run");
    } finally {
      await taken.close();
    }
    expect(lines).toContain("Server shutting down");
    expect((await start(place)).web?.port).toBeGreaterThan(0);
  });

  test("because the port its config names is taken gives up its data directory and opens no other", async () => {
    const taken = await listening();
    const place = await layout(`[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:${taken.port}"\n`);
    const before = listeningPorts();
    try {
      const failure = await refused({ argv: ["--config", place.configPath], env: place.env, providers: {}, instancesPath: place.instancesPath });
      expect([failure.kind, failure.message]).toEqual(["server_run", expect.stringContaining(`Failed to start shore-daemon on 127.0.0.1:${String(taken.port)}`) as string]);
      expect(openedSince(before)).toEqual([]);
    } finally {
      await taken.close();
    }
    await writeFile(place.configPath, `[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
    expect((await start(place)).web).toBeDefined();
  });

  test("because it can't record itself as running gives up both of its ports and its data directory", async () => {
    const place = await layout(`[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
    await writeFile(join(place.root, "a-file"), "");
    const before = listeningPorts();
    const { log, lines } = recorder();
    const failure = await refused({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: join(place.root, "a-file", "instances.json"), log });
    expect([failure.kind, lines.includes("Server shutting down")]).toEqual(["register_instance", true]);
    expect(openedSince(before)).toEqual([]);
    expect((await start(place)).web?.port).toBeGreaterThan(0);
  });
});

describe("a daemon's teardown", () => {
  test("going down also stops its browser transport and its clocks", async () => {
    const place = await layout(`[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
    let webPort: number | undefined;
    const realClocks = runtimeModule.startRuntimeClocks;
    const stopped: string[] = [];
    const clocks = spyOn(runtimeModule, "startRuntimeClocks").mockImplementation((runtime, intervals) => {
      const started = realClocks(runtime, intervals);
      return { stop: async () => { stopped.push("clocks"); await started.stop(); } };
    });
    try {
      const daemon = await start(place);
      webPort = daemon.web?.port;
      expect(listeningPorts().has(webPort ?? 0)).toBe(true);
      daemon.stop();
      await daemon.done;
      running.length = 0;
    } finally {
      clocks.mockRestore();
    }
    expect([stopped, listeningPorts().has(webPort ?? 0)]).toEqual([["clocks"], false]);
  });

  test("a failure late in startup takes down everything started before it, and frees its ports and data directory", async () => {
    const place = await layout(`[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
    const before = listeningPorts();
    const { log, lines } = recorder();
    const serving = spyOn(Server.prototype, "stopped").mockImplementation(() => {
      throw new Error("no server today");
    });
    let failure: StartupError | undefined;
    try {
      failure = await refused({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, log });
    } finally {
      serving.mockRestore();
    }
    expect([failure.kind, failure.message]).toEqual(["server_run", expect.stringContaining("no server today") as string]);
    expect(openedSince(before)).toEqual([]);
    expect(await instances(place)).toEqual([]);
    expect(["Auto-discovery loop stopped", "Config hot reload watcher stopped", "Unregistered daemon instance", "Server shutting down"].filter((line) => !lines.includes(line))).toEqual([]);
    expect((await start(place)).web?.port).toBeGreaterThan(0);
  });
});

describe("settling after startup", () => {
  async function settling(stopFirst: boolean): Promise<number> {
    const place = await layout();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const seeding = spyOn(turnModule, "ensureAndBackfillAutonomy").mockImplementation(async () => { await held; });
    try {
      const daemon = await start(place);
      const looks = spyOn(daemon.runtime.autonomy, "tick");
      if (stopFirst) daemon.stop();
      release();
      await daemon.settled;
      return looks.mock.calls.length;
    } finally {
      seeding.mockRestore();
    }
  }

  test("a daemon looks for work once its startup has settled", async () => {
    expect(await settling(false)).toBe(1);
  });

  test("a daemon stopped before its startup has settled doesn't look for work afterwards", async () => {
    expect(await settling(true)).toBe(0);
  });
});

describe("a daemon coming up with characters", () => {
  test("starts each character's init script as its tools' user, and says when it can't", async () => {
    const place = await layout('[tools]\nuser = "nobody"\n');
    const { log, lines } = recorder();
    running.push(await startDaemon({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, log, autoDiscovery: false }));
    await until(() => lines.includes("warn: Could not start a character's init script"), "the init script failing to start");
  });

  test("one with a mistake in its own config is held back, with the reason, while the others work, and is there again once it is corrected", async () => {
    const place = await layout(`${MODEL_CONFIG}\n[wakes]\nenabled = true\n`, ["ada", "bo"]);
    const own = join(dirname(place.configPath), "characters", "ada", "config.toml");
    await writeFile(own, "[chat]\nmodle = \"x\"\n");
    const why = `invalid config for character "ada": failed to parse config.toml: ${own}: unknown field \`chat.modle\``;
    const [info, warn, error] = [spyOn(shoreLog, "info"), spyOn(shoreLog, "warn"), spyOn(shoreLog, "error")];
    const logged = (level: typeof warn, text: string): string[] => level.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(text));
    try {
      const daemon = await start(place, [], { anthropic: scriptedProvider("Here.") });
      expect(logged(warn, "can't be used")).toEqual([`shore: ada can't be used until its config is corrected: ${why}`]);
      const { config, autonomy, registry } = daemon.runtime;
      const now = Date.now();
      writeReminders(config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(now - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(now - 3_600_000).toISOString(), created_by: "character" }] });

      const say = async (character: string): Promise<unknown[]> => {
        const client = await Client.open(daemon, character, ["request-lifecycle"]);
        try {
          client.send({ type: "message", rid: "said", text: "hello", stream: true, images: [] });
          await client.awaitFrame("request_finished");
          return client.frames.filter((frame) => frame["type"] === "stream_end").map((frame) => frame["content"]);
        } finally { client.close(); }
      };
      expect(await say("bo")).toEqual(["Here."]);
      const opening = await Client.open(daemon, "ada");
      expect([opening.peer.session.selectedCharacter, (await opening.awaitFrame("error"))["message"]]).toEqual([null, why]);
      opening.close();
      const asking = await daemon.server.attachLocal({ clientType: "http", clientName: "test", history: false, broadcasts: false, character: "ada" });
      await asking.send(decodeClientMessage({ type: "command", rid: "status", name: "status", args: {} }));
      expect((await asking.events().next()).value).toMatchObject({ type: "error", code: "invalid_request", message: why });
      await asking.detach();
      await autonomy.runDue();
      expect([registry.listThreads("ada").map((thread) => thread.id), logged(error, "ada")]).toEqual([["main"], []]);

      await writeFile(own, "[chat]\nmax_retries = 1\n");
      await until(() => logged(info, "config hot reload applied").length === 1, "the corrected config to be taken up");
      expect(await say("ada")).toEqual(["Here."]);
      await autonomy.runDue();
      expect(registry.listThreads("ada").map((thread) => thread.id)).toContain("look-at-the-sky");
    } finally {
      for (const spy of [info, warn, error]) spy.mockRestore();
    }
  });

  test("can be looked at and have its prompt changed while no character is chosen, if it is named", async () => {
    const place = await layout(MODEL_CONFIG, ["ada", "bo"]);
    const daemon = await start(place, []);
    const client = await Client.open(daemon, null);
    try {
      expect(await answer(client, "character_info", { name: "bo" })).toMatchObject({ data: { name: "bo", active: false, prompt_files: ["SOUL.md"], pending_deferred_edits: [] } });
      expect(await answer(client, "character_prompt", { name: "bo", content: "You are Bo." })).toMatchObject({ data: { character: "bo", exists: true } });
      expect(await answer(client, "character_prompt", { name: "bo" })).toMatchObject({ data: { character: "bo", content: "You are Bo." } });
      for (const name of ["character_info", "character_prompt"]) {
        expect(await answer(client, name, { name: "" })).toMatchObject({ type: "error", message: 'multiple characters available (["ada", "bo"]) — specify one with --character or SHORE_CHARACTER' });
      }
      expect(await answer(client, "character_info", { name: "cy" })).toMatchObject({ type: "error", message: "Character not found: cy" });
    } finally { client.close(); }
  });

  test("starts the init script of one that was held back as soon as its config loads, and of nobody a second time", async () => {
    const place = await layout('[tools]\nuser = "nobody"\n', ["ada", "bo"]);
    const own = join(dirname(place.configPath), "characters", "ada", "config.toml");
    await writeFile(own, "[tools]\nusr = \"ada-tools\"\n");
    const users: unknown[] = [];
    const log: Logger = { warn: (message, given) => { if (message === "Could not start a character's init script") users.push(given?.["user"]); } };
    const info = spyOn(shoreLog, "info");
    const reloads = () => info.mock.calls.filter(([line]) => String(line).startsWith("shore: config hot reload applied")).length;
    try {
      running.push(await startDaemon({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, log, autoDiscovery: false }));
      await until(() => users.length > 0, "bo's init script failing to start");
      await writeFile(own, "[tools]\nuser = \"ada-tools\"\n");
      await until(() => users.length > 1, "ada's init script failing to start");
      await writeFile(own, "[tools]\nuser = \"other-tools\"\n");
      await until(() => reloads() === 2, "the next change to be taken up");
      await writeFile(own, "[tools]\nuser = \"ada-tools\"\n");
      await until(() => reloads() === 3, "the last change to be taken up");
      expect(users).toEqual(["nobody", "ada-tools"]);
    } finally { info.mockRestore(); }
  });

  test("registers every character's autonomy, and says so, before their activity has been read from history", async () => {
    const place = await layout("", ["ada", "bo"]);
    const { log, fields } = recorder();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const seeding = spyOn(turnModule, "ensureAndBackfillAutonomy").mockImplementation(async () => { await held; });
    try {
      const daemon = await startDaemon({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, log, autoDiscovery: false });
      running.push(daemon);
      expect(daemon.runtime.autonomy.characters().toSorted()).toEqual(["ada", "bo"]);
      expect(fields.get("Autonomy started for known characters")).toEqual({ characters: "ada, bo" });
    } finally {
      release();
      seeding.mockRestore();
    }
  });
});

describe("the web UI while a long reply runs", () => {
  test("deleting a character leaves another browser that has it open without one, and what is still sent from there goes to nobody else", async () => {
    const place = await layout(`${MODEL_CONFIG}[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`, ["ada", "bo"]);
    const daemon = await start(place, [], { anthropic: scriptedProvider("noted") });
    const origin = required(daemon.web).origin;
    const authorization = `Bearer ${await signedInCli(origin)}`;
    const request = async (path: string, body: unknown = {}): Promise<unknown> =>
      await (await fetch(`${origin}${path}`, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const { code } = await request("/api/login-code") as { code: string };
    const cookie = (await fetch(`${origin}/api/login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code }) }))
      .headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const here = new BrowserSocket(origin, cookie);
    const elsewhere = new BrowserSocket(origin, cookie);
    try {
      for (const browser of [here, elsewhere]) await browser.attach("bo", "main", ["history-deltas", "request-lifecycle"]);
      await request("/api/op/message?character=ada", { text: "for ada", stream: false });
      here.send({ type: "command", rid: "delete", name: "delete_character", args: { character: "bo", confirm: "bo" } });
      expect(await here.frame("request_finished", "delete")).toMatchObject({ outcome: "completed" });
      await until(() => elsewhere.messages.some((frame) => frame.type === "history" && frame.selected_character === undefined), "the other browser to hear that its character is gone");

      elsewhere.send({ type: "message", rid: "late", text: "for bo", stream: true, images: [] });
      expect(await elsewhere.frame("request_finished", "late")).toMatchObject({ outcome: "failed", error: { message: 'character "bo" not found (available: ["ada"])' } });
      elsewhere.send({ type: "command", rid: "settings", name: "config", args: {} });
      expect(await elsewhere.frame("request_finished", "settings"), "its settings still open").toMatchObject({ outcome: "completed" });
      const kept = await request("/api/op/log?character=ada") as { messages: { content: string }[] };
      expect(kept.messages.map((message) => message.content)).toEqual(["for ada", "noted"]);
    } finally {
      for (const browser of [here, elsewhere]) await browser.close();
    }
  });

  test("a browser that opens the thread mid-reply, or switches into it, gets everything said so far and stays connected", async () => {
    const place = await layout(`${MODEL_CONFIG}[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
    let parked = (): void => {};
    const reachedPark = new Promise<void>((resolve) => { parked = resolve; });
    let release = (): void => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const rounds = 150;
    const provider = {
      async *stream(req: SidecarRequest) {
        yield { type: "start", model: req.model };
        for (let i = 0; i < rounds; i += 1) {
          yield { type: "thinking", text: `t${String(i)} ` };
          yield { type: "text", text: `x${String(i)} ` };
        }
        parked();
        await held;
        yield { type: "done", content: "done", finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      },
      generate: () => { throw new Error("this test never calls generate"); },
    } as unknown as SidecarProvider;
    const daemon = await start(place, [], { anthropic: provider });
    const origin = required(daemon.web).origin;
    const { code } = await (await fetch(`${origin}/api/login-code`, { method: "POST", headers: { authorization: `Bearer ${await signedInCli(origin)}` } })).json() as { code: string };
    const cookie = (await fetch(`${origin}/api/login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code }) }))
      .headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const client = await Client.open(daemon, "ada", ["request-lifecycle"]);
    const browsers: BrowserSocket[] = [];
    try {
      await client.awaitFrame("history");
      client.send({ type: "command", rid: "side", name: "create_thread", args: { name: "side" } });
      await client.awaitFrame("command_output");
      client.send({ type: "message", rid: "long", text: "play", stream: true, images: [] });
      await reachedPark;
      const said = (browser: BrowserSocket, kind: string): string => browser.messages
        .flatMap((frame) => frame.type === "stream_chunk" && frame.content_type === kind ? [frame.text] : []).join("");
      const expected = (prefix: string): string => Array.from({ length: rounds }, (_, i) => `${prefix}${String(i)} `).join("");

      const opener = new BrowserSocket(origin, cookie);
      browsers.push(opener);
      await opener.attach("ada", "main");
      const mover = new BrowserSocket(origin, cookie);
      browsers.push(mover);
      await mover.attach("ada", "side");
      mover.send({ type: "command", rid: "move", name: "switch_thread", args: { name: "main" } });
      for (const browser of browsers) {
        await until(() => said(browser, "text") === expected("x"), `a browser to hear the reply so far; closed: ${browser.closeDetail}`);
        expect(said(browser, "thinking")).toBe(expected("t"));
      }

      release();
      for (const browser of browsers) {
        const end = await browser.frame("stream_end", "long");
        expect(end.type === "stream_end" && end.is_final).toBe(true);
        expect(browser.socket.readyState).toBe(WebSocket.OPEN);
      }
    } finally {
      release();
      client.close();
      for (const browser of browsers) await browser.close();
    }
  });
});

test("a compaction is running work that every client hears of as it starts and ends, and status says so", async () => {
  const written = Promise.withResolvers<void>();
  const provider = {
    async *stream(req: SidecarRequest) {
      yield { type: "start", model: req.model };
      const compacting = req.context?.call_type === "compaction";
      if (compacting) await written.promise;
      const content = compacting ? "<label>The lamp</label>\n<handover>\nThey lit the lamp.\n</handover>" : "lit";
      yield { type: "text", text: content };
      yield {
        type: "done", content, finish_reason: "end_turn",
        usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
        timing: { total_ms: 1, time_to_first_token_ms: 1 },
      };
    },
    generate: () => { throw new Error("this test never calls generate"); },
  } as unknown as SidecarProvider;
  const daemon = await start(await layout(MODEL_CONFIG), [], { anthropic: provider });
  const writer = await Client.open(daemon, "ada", ["request-lifecycle"]);
  const elsewhere = await Client.open(daemon, null);
  const kinds = () => elsewhere.frames.filter((frame) => frame["type"] === "running_changed").map((frame) => (frame["work"] as { kind: string; thread: string }[]).map((item) => `${item.kind} ${item.thread}`));
  try {
    await writer.awaitFrame("history");
    writer.send({ type: "message", rid: "hi", text: "light the lamp", stream: true, images: [] });
    await writer.awaitFrame("request_finished");
    await until(() => kinds().length === 2, "the reply starting and ending");
    elsewhere.frames.length = 0;
    writer.frames.length = 0;
    writer.send({ type: "command", rid: "compact", name: "compact", args: { keep_turns: 0 } });
    await until(() => kinds().length === 1, "the compaction starting");
    expect(kinds()).toEqual([["compaction main"]]);
    elsewhere.send({ type: "command", name: "running", args: {} });
    expect(await elsewhere.awaitFrame("command_output")).toMatchObject({ data: { work: [{ kind: "compaction", character: "ada", thread: "main" }] } });
    written.resolve();
    expect(await writer.awaitFrame("request_finished")).toMatchObject({ rid: "compact", outcome: "completed" });
    await until(() => kinds().length === 2, "the compaction ending");
    expect(kinds()).toEqual([["compaction main"], []]);
  } finally {
    written.resolve();
    writer.close();
    elsewhere.close();
  }
});

test("a daemon that comes up while Shore is paused asks no provider for its models, though the list is due", async () => {
  const asked: string[] = [];
  const provider = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => { asked.push(new URL(req.url).pathname); return new Response("busy", { status: 503 }); } });
  try {
    const place = await layout(`${MODEL_CONFIG}[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:${String(provider.port)}/v1"\nno_auth = true\ndiscover = true\n`);
    const upAndDown = async (pause: boolean): Promise<string[]> => {
      const { log, lines } = recorder();
      const daemon = await startDaemon({ argv: ["--config", place.configPath, "--addr", "127.0.0.1:0"], env: place.env, providers: {}, instancesPath: place.instancesPath, watchConfig: false, log });
      running.push(daemon);
      const client = await Client.open(daemon, null);
      if (pause) await until(() => lines.includes("warn: Auto-refresh failed; previous cache preserved"), "the provider being asked");
      expect(await answer(client, "halt", pause ? { on: true } : {})).toMatchObject({ data: { halted: true } });
      client.close();
      daemon.stop();
      await daemon.done;
      return lines.filter((line) => line.includes("Auto-refresh"));
    };
    expect(await upAndDown(true)).toHaveLength(1);
    expect(asked).toEqual(["/v1/models"]);
    expect(await upAndDown(false)).toEqual([]);
    expect(asked).toEqual(["/v1/models"]);
  } finally {
    await provider.stop(true);
  }
});

describe("stopping everything", () => {
  function cutOffFirst(calls: (AbortSignal | undefined)[]): SidecarProvider {
    return {
      async *stream(req: SidecarRequest, signal?: AbortSignal) {
        calls.push(signal);
        yield { type: "start", model: req.model };
        if (calls.length === 1) {
          await new Promise((_resolve, reject) => { signal?.addEventListener("abort", () => { reject(new DOMException("cut off", "AbortError")); }, { once: true }); });
        }
        yield { type: "text", text: "back again" };
        yield {
          type: "done", content: "back again", finish_reason: "end_turn",
          usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
          timing: { total_ms: 1, time_to_first_token_ms: 1 },
        };
      },
      generate: () => { throw new Error("this test never calls generate"); },
    } as unknown as SidecarProvider;
  }

  test("cuts off a reply mid-stream and tells every client, then no message or command reaches a model, through a restart, until it is resumed", async () => {
    const calls: (AbortSignal | undefined)[] = [];
    const place = await layout(MODEL_CONFIG.replace("[providers.anthropic]\n", '[providers.anthropic]\nbase_url = "http://127.0.0.1:1"\n'));
    const first = await start(place, [], { anthropic: cutOffFirst(calls) });
    const writer = await Client.open(first, "ada", ["request-lifecycle"]);
    const elsewhere = await Client.open(first, null);
    let since = "";
    try {
      await writer.awaitFrame("history");
      writer.send({ type: "message", rid: "hi", text: "hi", stream: true, images: [] });
      await writer.awaitFrame("stream_start");
      const replying = { kind: "message", character: "ada", thread: "main", started_at: expect.any(String) as string, running_secs: expect.any(Number) as number };
      expect(await elsewhere.awaitFrame("running_changed"), "a client on no character hears of the reply").toEqual({ type: "running_changed", work: [replying] });
      expect(await answer(elsewhere, "running", {})).toMatchObject({ type: "command_output", data: { work: [replying] } });

      const stopped = await answer(elsewhere, "halt", { on: true });
      expect(await elsewhere.awaitFrame("running_changed")).toEqual({ type: "running_changed", work: [] });
      since = (stopped["data"] as { since: string }).since;
      expect(stopped["data"]).toEqual({ halted: true, since });
      expect(await writer.awaitFrame("request_finished")).toMatchObject({ rid: "hi", outcome: "cancelled" });
      expect(calls[0]?.aborted).toBe(true);
      for (const client of [writer, elsewhere]) expect(await client.awaitFrame("halt_changed")).toEqual({ type: "halt_changed", halted: true, since });

      writer.frames.length = 0;
      writer.send({ type: "message", rid: "again", text: "again", stream: true, images: [] });
      expect(await writer.awaitFrame("error")).toMatchObject({ rid: "again", message: HALTED_MESSAGE });
      expect(await writer.awaitFrame("request_finished")).toMatchObject({ rid: "again", outcome: "failed" });
      expect(await answer(writer, "keepalive_ping_now", {})).toMatchObject({ type: "error", message: HALTED_MESSAGE });
      expect(await answer(writer, "compact", { keep_turns: 0 })).toMatchObject({ type: "error", message: HALTED_MESSAGE });
      expect(await answer(writer, "run_tool", { tool: "read", input: { file_path: "SOUL.md" } })).toMatchObject({ type: "error", message: HALTED_MESSAGE });
      expect(await answer(writer, "test_credential", { provider: "anthropic", credential: "default" })).toMatchObject({ type: "error", message: HALTED_MESSAGE });
      expect(await answer(writer, "compact", { dry_run: true })).not.toMatchObject({ message: HALTED_MESSAGE });
      expect(await answer(writer, "finish_sign_in", { provider: "claude_agent", credential: "ren", code: "code#state" })).toMatchObject({ type: "error", code: "not_found" });
      expect(await answer(writer, "status", {})).toMatchObject({ data: { halted_since: since } });
      expect(calls).toHaveLength(1);
    } finally {
      writer.close();
      elsewhere.close();
    }
    first.stop();
    await first.done;
    running.length = 0;

    const second = await start(place, [], { anthropic: cutOffFirst(calls) });
    const client = await Client.open(second, "ada", ["request-lifecycle"]);
    try {
      await client.awaitFrame("history");
      expect(await answer(client, "halt", {})).toMatchObject({ data: { halted: true, since } });
      client.frames.length = 0;
      client.send({ type: "message", rid: "after restart", text: "after restart", stream: true, images: [] });
      expect(await client.awaitFrame("error")).toMatchObject({ message: HALTED_MESSAGE });
      expect(calls).toHaveLength(1);

      expect(await answer(client, "halt", { on: false })).toMatchObject({ data: { halted: false } });
      expect(await client.awaitFrame("halt_changed")).toEqual({ type: "halt_changed", halted: false });
      client.frames.length = 0;
      client.send({ type: "message", rid: "resumed", text: "resumed", stream: true, images: [] });
      expect(await client.awaitFrame("request_finished")).toMatchObject({ rid: "resumed", outcome: "completed" });
      expect(calls).toHaveLength(2);
      expect(calls[1]?.aborted).toBe(false);
      expect(await answer(client, "status", {})).not.toHaveProperty("data.halted_since");
    } finally {
      client.close();
    }
  });
});
