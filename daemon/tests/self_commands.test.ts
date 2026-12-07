import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadConfig } from "../src/config/loader.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import type { NewSealedThread } from "../src/engine/sealed.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { actionOf } from "../src/tools/actions.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import type { EditThreadRequest } from "../src/tools/edit_thread.ts";
import { argumentRejection } from "../src/tools/execute.ts";
import { renderToolDefs } from "../src/tools/registry.ts";
import { runSelfCommand, selfRunner } from "../src/tools/self_commands.ts";
import { closeSelfDesk, SELF_TURN_VAR, selfDesk, SelfDesk, selfLauncherDir, type SelfServe } from "../src/tools/self_desk.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import type { StartThreadRequest } from "../src/tools/start_thread.ts";
import { schemasFrom, type ToolSchemas } from "../src/tools/validate.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

async function refused(work: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof work === "function" ? work() : work);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

test("a command with actions takes one of them, and says which action a field given to the wrong one goes with", async () => {
  const takes = { list: [], start: ["name", "label", "opening"], edit: ["name", "label"] } as const;
  expect(actionOf(new Texts(), { action: "list" }, takes)).toBe("list");
  expect(actionOf(new Texts(), { action: "start", name: "ring", label: "Ring", opening: "hello" }, takes)).toBe("start");
  expect(actionOf(new Texts(), { action: "edit", name: "ring", colour: "red" }, takes)).toBe("edit");
  const wrong = "invalid args: action must be one of list, start, edit";
  expect(await refused(() => actionOf(new Texts(), {}, takes))).toBe(wrong);
  expect(await refused(() => actionOf(new Texts(), { action: "remove" }, takes))).toBe(wrong);
  expect(await refused(() => actionOf(new Texts(), { action: 5 }, takes))).toBe(wrong);
  expect(await refused(() => actionOf(new Texts(), { action: "list", name: "ring" }, takes))).toBe("invalid args: `name` goes with `start` or `edit`, not `list`");
  expect(await refused(() => actionOf(new Texts(), { action: "edit", name: "ring", opening: "hello" }, takes))).toBe("invalid args: `opening` goes with `start`, not `edit`");
  expect(await refused(() => actionOf(new Texts(), { action: "list", label: "Ring", opening: "hello" }, takes))).toBe(
    "invalid args: `label` goes with `start` or `edit`, not `list`; `opening` goes with `start`, not `list`",
  );
});

function turn(dryRun = false): { ctx: ToolContext; asked: unknown[] } {
  const data = mkdtempSync(testTmp("shore-self-commands-"));
  initializeDatabase(data);
  const asked: unknown[] = [];
  const ctx: ToolContext = {
    texts: new Texts(),
    workspaceDir: data, characterName: "ada", characterDataDir: join(data, "ada"), conversationDir: data,
    historyDbPath: join(data, HISTORY_DB_FILE), configDir: data, thread: "main", userName: "eve", dryRun,
    startThread: async (request: StartThreadRequest) => { asked.push(["start", request]); },
    sealThread: async (request: NewSealedThread) => {
      asked.push(["seal", request]);
      return { unsealAt: new Date(request.unsealAt).toISOString(), filesDir: "/sealed/gift" };
    },
    editThread: async (request: EditThreadRequest) => {
      asked.push(["edit", request]);
      return { id: request.name, created_at: "2026-11-01T00:00:00Z", compaction: true, label: "Ring" };
    },
  };
  return { ctx, asked };
}

test("shore self thread starts, seals and edits, each under its action", async () => {
  const { ctx, asked } = turn();
  expect(await runSelfCommand("thread", { action: "start", name: "ring", label: "The ring", purpose: "A story.", opening: "Once." }, ctx)).toEqual({
    output: 'Started the thread "ring" (The ring). Your opening message is waiting there. It\'s in eve\'s thread list, and eve decides when to switch to it; you\'re still in this thread.',
    failed: false,
  });
  expect((await runSelfCommand("thread", { action: "start", name: "gift", label: "Something for you", sealed_until: "2099-12-24 08:00" }, ctx)).output).toStartWith(
    'Sealed the thread "gift" (Something for you) until ',
  );
  expect(await runSelfCommand("thread", { action: "edit", name: "ring", label: "Ring" }, ctx)).toEqual({
    output: 'Changed the thread "ring": label "Ring". You\'ll see the change from that thread\'s next turn, the same as when eve changes it.',
    failed: false,
  });
  expect(asked.map((each) => (each as [string, { name?: string; id?: string; label?: string | null }])).map(([what, request]) => [what, request.name ?? request.id, request.label])).toEqual([
    ["start", "ring", "The ring"],
    ["seal", "gift", "Something for you"],
    ["edit", "ring", "Ring"],
  ]);
  expect(await runSelfCommand("thread", {}, ctx)).toEqual({ output: "invalid args: action must be one of start, edit", failed: true });
});

test("a sealed thread is refused anything that would say what it is for, in the options the command takes, and nothing is started", async () => {
  const { ctx, asked } = turn();
  const failure = async (input: Record<string, unknown>) => (await runSelfCommand("thread", input, ctx));
  expect(await failure({ action: "start", name: "gift", label: "G", sealed_until: "2099-12-24 08:00", opening: "Surprise!", pins: ["a.md"] })).toEqual({
    output: "invalid args: a sealed thread takes only --label, not --file or --opening: this command stays where eve can read it, so say what the thread is for inside it, in your first wake there",
    failed: true,
  });
  expect(await failure({ action: "start", name: "gift", label: "G", sealed_until: "2099-12-24 08:00", purpose: "A gift." })).toEqual({
    output: "invalid args: a sealed thread takes only --label, not --purpose: this command stays where eve can read it, so say what the thread is for inside it, in your first wake there",
    failed: true,
  });
  expect(await failure({ action: "start", name: "gift", label: "G", sealed_until: "soon" })).toEqual({
    output: 'invalid args: --sealed-until must be a local date and 24-hour time, like "2026-12-24 08:00"',
    failed: true,
  });
  expect(await failure({ action: "edit", name: "ring" })).toEqual({
    output: "invalid args: give at least one of --label, --purpose or --file to change, or --no-label, --no-purpose or --no-files to clear one",
    failed: true,
  });
  expect(asked).toEqual([]);
});

test("a dry run starts, seals and edits no thread, and asks for no wake", async () => {
  const { ctx, asked } = turn(true);
  const blocked = (action: string) => ({ output: `io: shore self thread ${action} blocked: dry-run tools cannot change files or external state`, failed: true });
  expect(await runSelfCommand("thread", { action: "start", name: "ring", label: "Ring" }, ctx)).toEqual(blocked("start"));
  expect(await runSelfCommand("thread", { action: "start", name: "gift", label: "G", sealed_until: "2099-12-24 08:00" }, ctx)).toEqual(blocked("start"));
  expect(await runSelfCommand("thread", { action: "edit", name: "ring", label: "Ring" }, ctx)).toEqual(blocked("edit"));
  expect(await runSelfCommand("wake", { thread: "ring", reason: "r" }, ctx)).toEqual({ output: "io: shore self wake blocked: dry-run tools cannot change files or external state", failed: true });
  expect(asked).toEqual([]);
});

test("shore self send takes what to say, a thread's id and whether to push, and can't be used where no turn is there to send it", async () => {
  const { ctx } = turn();
  const asked: unknown[] = [];
  const sending: ToolContext = { ...ctx, sendMessage: async (request) => { asked.push(request); return "queued"; } };
  const send = async (input: Record<string, unknown>, from = sending) => await runSelfCommand("send", input, from);
  expect(await send({ text: "  The lamp is lit.  " })).toEqual({ output: "queued", failed: false });
  expect(await send({ text: "Hello.", thread: " garden ", push: true })).toEqual({ output: "queued", failed: false });
  expect(asked).toEqual([{ text: "The lamp is lit.", push: false }, { text: "Hello.", thread: "garden", push: true }]);
  expect(await send({ text: "   " })).toEqual({ output: "invalid args: the message is empty: give its text after the command or on standard input", failed: true });
  expect(await send({ text: "Hello.", thread: "the garden" })).toEqual({ output: "invalid args: a thread is named by its id, as the `threads` view in your chat logs lists it", failed: true });
  expect(await send({ text: "Hello." }, ctx)).toEqual({ output: "io: messages can't be sent from here", failed: true });
  expect(asked).toHaveLength(2);
});

test("shore self guide prints a topic, says which topics there are for one it doesn't have, and the triggers command says when none are known", async () => {
  const { ctx } = turn();
  const run = selfRunner({ ...ctx, guide: (input) => `the ${String(input["topic"])} topic` });
  expect(await run("guide", { topic: "wakes" })).toEqual({ output: "the wakes topic", failed: false });
  expect(await runSelfCommand("guide", {}, ctx)).toEqual({ output: "io: the guide is not available in this context", failed: true });
  expect((await runSelfCommand("triggers", {}, ctx)).failed).toBe(true);
});

function deskOnly(): { desk: SelfDesk; served: { handler?: (request: Request) => Promise<Response>; closed: number; started: number } } {
  const served: { handler?: (request: Request) => Promise<Response>; closed: number; started: number } = { closed: 0, started: 0 };
  const serve: SelfServe = (handler) => {
    served.handler = handler;
    served.started += 1;
    return { url: "http://desk", close: () => { served.closed += 1; } };
  };
  return { desk: new SelfDesk(serve), served };
}

test("the desk answers a command only for a turn still open, under that turn's own token, and refuses what isn't a command", async () => {
  const { desk, served } = deskOnly();
  const calls: unknown[] = [];
  const one = desk.open(async (command, input) => { calls.push(["one", command, input]); return { output: "done", failed: false }; });
  const two = desk.open(async (command) => { calls.push(["two", command]); return { output: "no", failed: true }; });
  const url = (opened: { env: Record<string, string> }) => opened.env[SELF_TURN_VAR] ?? "";
  expect(url(one)).toStartWith("http://desk/");
  expect(url(one)).not.toBe(url(two));
  expect(desk.openTurns).toBe(2);
  const post = async (to: string, body: unknown) => {
    const answer = await served.handler?.(new Request(to, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
    return [answer?.status, answer?.status === 200 ? await answer.json() : null];
  };
  expect(await post(url(one), { command: "send", input: { text: "hi" } })).toEqual([200, { output: "done", failed: false }]);
  expect(await post(url(two), { command: "triggers" })).toEqual([200, { output: "no", failed: true }]);
  expect(await post(url(one), { command: "rm", input: {} })).toEqual([400, null]);
  expect(await post(url(one), "not json")).toEqual([400, null]);
  expect(await post(url(one), { command: "send", input: [] })).toEqual([400, null]);
  expect(await post(url(one), { command: "send", input: "hi" })).toEqual([400, null]);
  expect(await post(url(one), { command: 7 })).toEqual([400, null]);
  expect((await served.handler?.(new Request(url(one))))?.status).toBe(405);
  one.close();
  expect(await post(url(one), { command: "send", input: { text: "late" } })).toEqual([404, null]);
  expect(await post("http://desk/guessed", { command: "send", input: {} })).toEqual([404, null]);
  expect(calls).toEqual([["one", "send", { text: "hi" }], ["two", "triggers"]]);
  expect(desk.openTurns).toBe(1);
  desk.close();
  expect([desk.openTurns, served.closed]).toEqual([0, 1]);
  desk.open(async () => ({ output: "", failed: false }));
  expect(served.started).toBe(2);
});

const answered = { output: "done", failed: false };

async function sent(url: string): Promise<unknown> {
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ command: "send", input: { text: "hi" } }) });
  return await response.json();
}

test("the desk listens on loopback until it is closed, and closing it cuts off a command still being answered", async () => {
  const desk = new SelfDesk();
  const gate = Promise.withResolvers<undefined>();
  let waiting = false;
  const open = desk.open(async () => ({ output: "done", failed: false }));
  const slow = desk.open(async () => {
    waiting = true;
    await gate.promise;
    return answered;
  });
  const url = open.env[SELF_TURN_VAR] ?? "";
  expect(url).toStartWith("http://127.0.0.1:");
  expect(await sent(url)).toEqual(answered);
  const late = outcomeOf(sent(slow.env[SELF_TURN_VAR] ?? ""));
  await until(() => waiting, "the slow command to start");
  desk.close();
  expect(await late).toThrow();
  gate.resolve(undefined);
  expect(await outcomeOf(sent(url))).toThrow();
});

test("the shared desk is a new one once closed, and the old one no longer listens", async () => {
  const first = selfDesk();
  const url = first.open(async () => answered).env[SELF_TURN_VAR] ?? "";
  expect(await sent(url)).toEqual(answered);
  closeSelfDesk();
  expect(await outcomeOf(sent(url))).toThrow();
  const second = selfDesk();
  expect(second).not.toBe(first);
  closeSelfDesk();
});

test("an open desk doesn't keep the daemon from exiting", async () => {
  const script = [
    `import { selfDesk } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "self_desk.ts"))};`,
    `selfDesk().open(async () => ({ output: "", failed: false }));`,
    `console.log("open");`,
  ].join("\n");
  const daemon = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => { daemon.kill(); }, 4_000);
  try {
    expect(await daemon.exited).toBe(0);
    expect(await new Response(daemon.stdout).text()).toBe("open\n");
  } finally {
    clearTimeout(timer);
  }
});

test("the shore launcher is written once where it is missing or out of date, readable and runnable by every user", () => {
  const cache = join(mkdtempSync(testTmp("shore-launcher-")), "not", "made");
  const folder = selfLauncherDir(cache, "#!/bin/sh\necho one\n");
  const launcher = join(folder, "shore");
  expect(folder).toBe(join(cache, "bin"));
  expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("one\n");
  expect([statSync(folder).mode & 0o777, statSync(launcher).mode & 0o777]).toEqual([0o755, 0o755]);
  const written = statSync(launcher).ino;
  chmodSync(launcher, 0o700);
  chmodSync(folder, 0o700);
  selfLauncherDir(cache, "#!/bin/sh\necho one\n");
  expect(statSync(launcher).ino).toBe(written);
  expect([statSync(folder).mode & 0o777, statSync(launcher).mode & 0o777]).toEqual([0o755, 0o755]);
  selfLauncherDir(cache, "#!/bin/sh\necho two\n");
  expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("two\n");
});

test("a call under an old tool's name isn't run, and is told what in the shell does its work when the character has bash", () => {
  const offered = (...names: string[]) => schemasFrom(renderToolDefs(new Texts(), { enabled: names }, "ada", "eve"));
  const rejected = (name: string, schemas: ToolSchemas | undefined) => argumentRejection(new Texts(), { id: "t1", name, input: {} }, schemas);
  const shell = offered("bash", "read");
  const notRun = (name: string, why: string) => `The call to ${name} was not run because ${why}. Nothing was executed and no state changed. Issue the call again with complete, well-formed arguments.`;
  const moved = (instead: string) => `Shore no longer has this tool. In your shell, use ${instead}`;
  expect(rejected("send_message", shell)).toBe(notRun("send_message", moved("`shore self send`")));
  expect(rejected("send_push", shell)).toBe(notRun("send_push", moved("`shore self send --push`")));
  expect(rejected("chat_logs", shell)).toBe(notRun("chat_logs", moved("the SQLite database at `$SHORE_CHAT_LOGS`")));
  expect(rejected("edit", shell)).toBe(notRun("edit", moved("`bash`")));
  expect(rejected("wake_in_thread", shell)).toBe(notRun("wake_in_thread", moved("`shore self wake`")));
  const unavailable = (name: string) => notRun(name, "this tool is not available in the current tool set");
  expect(rejected("send_message", offered("read"))).toBe(unavailable("send_message"));
  expect(rejected("frobnicate", shell)).toBe(unavailable("frobnicate"));
  expect(rejected("send_message", undefined)).toBeUndefined();
});

test("a config that still names one of the old tools is told it grants nothing, and what in the shell does its work", () => {
  const warned = (tools: string): unknown[] => {
    const root = mkdtempSync(testTmp("shore-self-commands-config-"));
    const path = join(root, "config.toml");
    writeFileSync(path, `[tools]\nenabled = ${tools}\n`);
    const said: unknown[] = [];
    loadConfig(path, { env: { SHORE_CONFIG_DIR: root }, onWarn: (message, fields) => { said.push([message, fields]); } });
    return said;
  };
  const message = "the config names a tool Shore no longer has; it grants nothing, and with bash on a character reaches its work from the shell";
  expect(warned('["read", "bash", "threads", "apply_patch", "model_history"]')).toEqual([
    [message, [["tool", "threads"], ["now", "shore self thread and the SQLite database at $SHORE_CHAT_LOGS"]]],
    [message, [["tool", "apply_patch"], ["now", "bash"]]],
    [message, [["tool", "model_history"], ["now", "the SQLite database at $SHORE_CHAT_LOGS"]]],
  ]);
  expect(warned('["read", "bash"]')).toEqual([]);
});
