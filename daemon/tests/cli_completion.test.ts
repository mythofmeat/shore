import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup, registration, SHELLS, shellOutput, wordsAtCursor, type Candidate, type Lookup } from "../src/cli/completion.ts";
import type { Fetch } from "../src/cli/connection.ts";
import type { CommandSpec } from "../src/cli/spec.ts";
import { required } from "../src/util/required.ts";
import { captured, cliDaemon, cliHome, shore, signInFile, type CliDaemon } from "./support/cli.ts";

const WITH_THREADS: CommandSpec = {
  ...ROOT,
  commands: [...(ROOT.commands ?? []), { name: "lock", about: "Lock a thread", options: [{ long: "why", value: "WHY", help: "Why" }], args: [{ name: "THREAD", help: "Which", completes: "threads" }, { name: "MORE", help: "More", optional: true, many: true }] }],
};

const nothing: Lookup = async () => [];

async function offered(words: readonly string[], current: string, root: CommandSpec = ROOT, lookup: Lookup = nothing): Promise<string[]> {
  return (await candidates(root, words, current, lookup)).map((candidate) => candidate.value);
}

async function fish(env: Record<string, string>, words: readonly string[], root: CommandSpec = WITH_THREADS): Promise<string[]> {
  const completed = await shore(["--", "shore", ...words], { ...env, SHORE_COMPLETE: "fish" }, {}, root);
  expect(completed.code).toBe(0);
  return completed.stdout.split("\n").filter((line) => line !== "");
}

describe("registering with a shell", () => {
  test("completions prints the script a shell registers, which calls back for each completion", async () => {
    for (const shell of SHELLS) {
      const printed = await shore(["completions", shell], {});
      expect(printed).toEqual({ code: 0, stdout: registration(shell), stderr: "" });
      expect(registration(shell)).toBe(readFileSync(new URL(`../src/cli/completions/${shell}.txt`, import.meta.url), "utf8"));
      expect(registration(shell)).toContain("SHORE_COMPLETE");
    }
    expect(registration("fish")).toContain("SHORE_COMPLETE=fish shore --");
  });

  test("a shell this CLI can't answer is refused, and an empty or zero SHORE_COMPLETE runs the command as usual", async () => {
    expect(await shore(["--", "shore", ""], { SHORE_COMPLETE: "elvish" })).toEqual({ code: 1, stdout: "", stderr: "error: unknown shell `elvish`, expected one of bash, fish, zsh\n" });
    for (const off of ["", "0"]) expect((await shore(["completions", "fish"], { SHORE_COMPLETE: off })).stdout).toBe(registration("fish"));
  });
});

describe("what is offered", () => {
  test("an empty word offers the commands, an argument's choices, and nothing hidden", async () => {
    expect(await offered([], "")).toEqual(["msg", "compact", "segments", "character", "thread", "model", "provider", "config", "log", "export", "import", "status", "presence", "stop", "resume", "usage", "trace", "debug", "daemon", "completions", "sign-in", "devices"]);
    expect(await offered([], "d")).toEqual(["debug", "daemon", "devices"]);
    expect(await offered(["completions"], "")).toEqual(["bash", "fish", "zsh"]);
    expect(await offered(["completions"], "z")).toEqual(["zsh"]);
    expect(await offered(["devices"], "")).toEqual(["sign-out", "link"]);
    const hidden: CommandSpec = { ...ROOT, commands: [...(ROOT.commands ?? []), { name: "secret", about: "", hidden: true }] };
    expect(await offered([], "s", hidden)).toEqual(["segments", "status", "stop", "sign-in"]);
  });

  test("flags are offered once a dash is typed, short where they have one, or when nothing else is left", async () => {
    expect(await offered(["devices"], "-")).toEqual(["--json", "-h"]);
    expect(await offered(["devices"], "--")).toEqual(["--json", "--help"]);
    expect(await offered(["devices"], "--j")).toEqual(["--json"]);
    expect(await offered(["devices", "link"], "")).toEqual(["--address", "--help"]);
    expect(await offered([], "-")).toEqual(["-c", "-t", "--addr", "-V", "-h"]);
    expect(await offered(["sign-in"], "")).toEqual(["--name", "--stdin", "--help"]);
    const withHidden: CommandSpec = { name: "x", about: "", options: [{ long: "seen", help: "" }, { long: "unseen", help: "", hidden: true }] };
    expect(await offered([], "-", withHidden)).toEqual(["--seen", "-h"]);
  });

  test("after an option that takes a value its values are offered, and after one that has its value the rest go on", async () => {
    const asked: string[] = [];
    const lookup: Lookup = async (completes, line) => {
      asked.push(`${completes} ${JSON.stringify([...line.given])}`);
      return completes === "characters" ? [{ value: "ada" }, { value: "bo" }] : [{ value: "main", help: "Home" }, { value: "story" }];
    };
    expect(await offered(["--character"], "", WITH_THREADS, lookup)).toEqual(["ada", "bo"]);
    expect(await offered(["-c"], "b", WITH_THREADS, lookup)).toEqual(["bo"]);
    expect(await offered(["--addr", "x", "-t"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["--addr=x", "-cada", "--thread", "story", "lock"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["-c", "ada", "lock", "main"], "", WITH_THREADS, lookup)).toEqual(["--why", "--help"]);
    expect(await offered(["lock", "--why"], "", WITH_THREADS, lookup)).toEqual([]);
    expect(await offered(["lock", "--why", "because"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["--nope", "lock"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["-z", "lock"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["--nope=x", "-V", "lock"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["-zx", "--version", "lock"], "", WITH_THREADS, lookup)).toEqual(["main", "story"]);
    expect(await offered(["devices", "--json", "link"], "")).toEqual(["--address", "--help"]);
    expect(asked).toEqual([
      "characters []",
      "characters []",
      "threads [[\"addr\",\"x\"]]",
      "threads [[\"addr\",\"x\"],[\"character\",\"ada\"],[\"thread\",\"story\"]]",
      "threads [[\"why\",\"because\"]]",
      "threads []",
      "threads []",
      "threads [[\"version\",\"\"]]",
      "threads [[\"version\",\"\"]]",
    ]);
  });

  test("words after -- and a lone dash are arguments, not commands or flags", async () => {
    const rootFlags = ["--character", "--thread", "--addr", "--version", "--help"];
    expect(await offered(["--", "lock"], "", WITH_THREADS)).toEqual(rootFlags);
    expect(await offered(["-"], "", WITH_THREADS)).toEqual(rootFlags);
    expect(await offered(["completions", "-"], "")).toEqual(["--help"]);
  });

  test("a word that names no command leaves the line where it was", async () => {
    expect(await offered(["nope"], "")).toEqual(["--character", "--thread", "--addr", "--version", "--help"]);
    expect(await offered(["devices", "nope"], "")).toEqual(["--json", "--help"]);
  });

  test("an argument that takes many keeps offering its values", async () => {
    const many: CommandSpec = { name: "x", about: "", args: [{ name: "SHELLS", help: "", many: true, choices: ["bash", "fish"] }] };
    expect(await offered(["bash", "fish"], "", many)).toEqual(["bash", "fish"]);
    expect(await offered(["bash"], "f", many)).toEqual(["fish"]);
  });

  test("each argument in turn offers its own values", async () => {
    const two: CommandSpec = { name: "x", about: "", args: [{ name: "FIRST", help: "", choices: ["a"] }, { name: "SECOND", help: "", choices: ["b"] }] };
    expect(await offered([], "", two)).toEqual(["a"]);
    expect(await offered(["a"], "", two)).toEqual(["b"]);
    expect(await offered(["a", "b"], "", two)).toEqual(["--help"]);
  });
});

describe("telling the shell", () => {
  const offers: Candidate[] = [{ value: "main", help: "Home" }, { value: "a:b\\c" }];

  test("fish gets a line each, with its description after a tab", () => {
    expect(shellOutput("fish", offers, "\n")).toBe("main\tHome\na:b\\c\n");
    expect(shellOutput("fish", [], "\n")).toBe("");
  });

  test("bash gets the values joined by its separator", () => {
    expect(shellOutput("bash", offers, "\u000B")).toBe("main\u000Ba:b\\c");
  });

  test("zsh gets value:description, with colons and backslashes in the value escaped", () => {
    expect(shellOutput("zsh", offers, "\n")).toBe("main:Home\na\\:b\\\\c");
  });

  test("the word under the cursor is completed even with words after it, and the line is read from after --", async () => {
    expect(await shore(["--", "shore", "devices", "li", "x"], { SHORE_COMPLETE: "bash", _CLAP_COMPLETE_INDEX: "2", _CLAP_IFS: "\n" })).toEqual({ code: 0, stdout: "link", stderr: "" });
    expect(await shore(["--", "shore", "devices", ""], { SHORE_COMPLETE: "bash" })).toEqual({ code: 0, stdout: "sign-out\nlink", stderr: "" });
    expect(wordsAtCursor(["--", "shore", "a", "b", "c"], "2")).toEqual({ words: ["a"], current: "b" });
    expect(wordsAtCursor(["--", "shore", "a", "b", "c"], "9")).toEqual({ words: ["a", "b", "c"], current: "" });
    for (const index of [undefined, "", "x", "0", "-1", "1.5"]) expect(wordsAtCursor(["x", "--", "shore", "a", "b"], index)).toEqual({ words: ["a"], current: "b" });
    expect(wordsAtCursor(["--", "shore", "a", "b"], "1")).toEqual({ words: [], current: "a" });
    expect(wordsAtCursor(["--", "shore", "a"], undefined)).toEqual({ words: [], current: "a" });
    expect(wordsAtCursor(["--", "shore"], undefined)).toEqual({ words: [], current: "" });
    expect(wordsAtCursor(["shore", "a"], undefined)).toEqual({ words: [], current: "" });
  });
});

describe("asking the daemon", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon();
  });
  afterAll(async () => {
    await daemon.stop();
  });

  test("the characters are the ones the daemon says hello with", async () => {
    expect(await fish(daemon.env, ["--character", ""])).toEqual(["ada", "bo"]);
    expect(await fish(daemon.env, ["-c", "b"])).toEqual(["bo"]);
  });

  test("the threads come from the daemon named on the line, for the character named there", async () => {
    const env = cliHome();
    signInFile(env, daemon.origin, daemon.token);
    const threads = await fish(env, ["--addr", daemon.origin, "--character", "bo", "lock", ""]);
    expect(threads.length).toBeGreaterThan(0);
    expect(await fish({ ...env, SHORE_ADDR: "http://127.0.0.1:1" }, ["--addr", daemon.origin, "-c", "bo", "lock", ""])).toEqual(threads);
    expect(await fish({ ...env, SHORE_ADDR: daemon.origin, SHORE_CHARACTER: "bo" }, ["lock", ""])).toEqual(threads);
  });

  test("with nothing on the line the saved character is used, and an empty variable counts as none", async () => {
    const env: Record<string, string> = { ...daemon.env, SHORE_CHARACTER: "", SHORE_THREAD: "" };
    const data = required(env["SHORE_DATA_DIR"]);
    mkdirSync(join(data, "active_thread"), { recursive: true });
    writeFileSync(join(data, "active_character"), "bo");
    writeFileSync(join(data, "active_thread", "bo"), "nowhere");
    expect((await fish(env, ["lock", ""])).length).toBeGreaterThan(0);
  });

  test("a daemon that can't be reached or refuses offers nothing, and the flags instead", async () => {
    const flags = ["--why\tWhy", "--help\tPrint help"];
    expect(await fish({ ...cliHome(), SHORE_ADDR: "http://127.0.0.1:1" }, ["lock", ""])).toEqual(flags);
    const unsigned = { ...cliHome(), SHORE_ADDR: daemon.origin };
    expect(await fish(unsigned, ["lock", ""])).toEqual(flags);
    signInFile(unsigned, daemon.origin, "revoked");
    expect(await fish(unsigned, ["lock", ""])).toEqual(flags);
    expect(await fish(unsigned, ["-c", ""])).toEqual([]);
  });
});

describe("one lookup per completion", () => {
  function counting(answer: (url: string) => Response): { fetcher: Fetch; asked: string[]; signals: (AbortSignal | null | undefined)[] } {
    const asked: string[] = [];
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetcher: Fetch = async (url, init) => {
      asked.push(new URL(url).pathname);
      signals.push(init.signal);
      return answer(url);
    };
    return { fetcher, asked, signals };
  }

  function home(): Record<string, string> {
    const env = { ...cliHome(), SHORE_ADDR: "http://desk:7340" };
    signInFile(env, "http://desk:7340", "tok");
    return env;
  }

  test("a daemon that refuses is tried once, however many lookups the line needs", async () => {
    const { fetcher, asked } = counting(() => Response.json({ code: "unauthorized", message: "wrong token" }, { status: 401 }));
    const lookup = daemonLookup(captured(home()), fetcher);
    expect(await lookup("characters", { given: new Map() })).toEqual([]);
    expect(await lookup("threads", { given: new Map() })).toEqual([]);
    expect(asked).toEqual(["/api/hello"]);
  });

  test("one hello serves both lookups, each request has a deadline, and an error answer offers nothing", async () => {
    const hello = { server_name: "shore", server_version: "1", characters: [{ name: "ada" }], selected_character: "ada", selected_thread: "main" };
    const { fetcher, asked, signals } = counting((url) => (url.includes("/api/hello") ? Response.json(hello) : new Response(`${JSON.stringify({ type: "error", code: "internal_error", message: "no threads" })}\n`)));
    const terminal = captured(home());
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      const lookup = daemonLookup(terminal, fetcher);
      expect(await lookup("characters", { given: new Map() })).toEqual([{ value: "ada" }]);
      expect(await lookup("threads", { given: new Map() })).toEqual([]);
      expect(asked).toEqual(["/api/hello", "/api/op/list_threads"]);
      const bounded = timeout.mock.calls.flatMap(([ms], index) => (ms === 4000 ? [timeout.mock.results[index]?.value as AbortSignal] : []));
      expect(signals).toEqual(bounded);
      expect(signals.map((signal, index) => signal === bounded[index] && signal?.aborted === false)).toEqual([true, true]);
    } finally {
      timeout.mockRestore();
    }
  });

  test("threads are offered by id, described by their label when they have one", async () => {
    const hello = { server_name: "shore", server_version: "1", characters: [], selected_character: "ada", selected_thread: "main" };
    const listing = { character: "ada", home: "main", current: "main", threads: [{ id: "main", label: "Home", created_at: "x", compaction: false, home: true, current: true }, { id: "story", label: null, created_at: "x", compaction: false, home: false, current: false }] };
    const { fetcher } = counting((url) => (url.includes("/api/hello") ? Response.json(hello) : new Response(`${JSON.stringify({ type: "command_output", name: "list_threads", data: listing })}\n`)));
    expect(await daemonLookup(captured(home()), fetcher)("threads", { given: new Map() })).toEqual([{ value: "main", help: "Home" }, { value: "story", help: undefined }]);
  });

  const conversing = (answers: Record<string, unknown>): ReturnType<typeof counting> => counting((url) => {
    const hello = { server_name: "shore", server_version: "1", characters: [], selected_character: "ada", selected_thread: "main" };
    const name = new URL(url).pathname.replace("/api/op/", "");
    return url.includes("/api/hello") ? Response.json(hello) : new Response(`${JSON.stringify({ type: "command_output", name, data: answers[name] })}\n`);
  });

  test("models are offered favourites first, described by their provider, and folders and workspace files by name", async () => {
    const summary = (name: string, favorite: boolean): Record<string, unknown> => ({ name, qualified_name: `x:${name}`, sdk: "x", model_id: name, source: "static", hidden: false, favorite });
    const models = { models: { anthropic: [summary("sonnet", false), summary("opus", true)], openrouter: [summary("qwen", false), summary("kimi", true)] }, active: null, roles: [], include_hidden: false, favorites_only: false, favorite_count: 2, hidden_count: 0 };
    const threads = { character: "ada", home: "main", current: "main", threads: [], folders: [{ name: "fiction" }, { name: "notes", by_activity: true }] };
    const { fetcher, asked } = conversing({ list_models: models, workspace_files: { files: ["notes/plan.md", "SOUL.md"] }, list_threads: threads });
    const lookup = daemonLookup(captured(home()), fetcher);
    expect(await lookup("models", { given: new Map() })).toEqual([{ value: "opus", help: "anthropic" }, { value: "kimi", help: "openrouter" }, { value: "sonnet", help: "anthropic" }, { value: "qwen", help: "openrouter" }]);
    expect(await lookup("workspace-files", { given: new Map() })).toEqual([{ value: "notes/plan.md" }, { value: "SOUL.md" }]);
    expect(await lookup("folders", { given: new Map() })).toEqual([{ value: "fiction" }, { value: "notes" }]);
    expect(asked).toEqual(["/api/hello", "/api/op/list_models", "/api/op/workspace_files", "/api/op/list_threads"]);
    const unfoldered = conversing({ list_threads: { ...threads, folders: undefined } });
    expect(await daemonLookup(captured(home()), unfoldered.fetcher)("folders", { given: new Map() })).toEqual([]);
  });

  test("a command's alias completes as the command does", async () => {
    const lookup: Lookup = async (completes) => (completes === "workspace-files" ? [{ value: "SOUL.md" }] : [{ value: "main" }]);
    expect(await offered(["thread", "pins", "main"], "", ROOT, lookup)).toEqual(await offered(["thread", "files", "main"], "", ROOT, lookup));
    expect(await offered(["thread", "pins", "main"], "", ROOT, lookup)).toContain("SOUL.md");
    expect(await offered(["thread", "pins"], "", ROOT, lookup)).toContain("main");
  });

  test("setting keys say their current value, and a key's values are its suggestions, for the target named on the line", async () => {
    const asked: unknown[] = [];
    const schema = (key: string, applicability: string, suggestions: string[] = []): Record<string, unknown> => ({ key, kind: "number", applicability, suggestions, allow_custom: true });
    const detail = {
      model: "anthropic:opus", provider: "anthropic", model_id: "opus", scopes: {}, saved_global: null, saved_character: null,
      setting_schema: [schema("temperature", "always", ["0.7", "1"]), schema("top_p", "honored"), schema("top_k", "ignored", ["40"]), schema("reasoning_effort", "honored"), schema("thinking", "always"), schema("stop", "honored")],
      effective_sampler: { temperature: 0.7, top_p: null, top_k: 40, reasoning_effort: "high", thinking: true, stop: ["END"] },
    };
    const fetcher: Fetch = async (url, init) => {
      if (url.includes("/api/hello")) return Response.json({ server_name: "shore", server_version: "1", characters: [], selected_character: "ada", selected_thread: "main" });
      asked.push(JSON.parse(init.body as string));
      return new Response(`${JSON.stringify({ type: "command_output", name: "model_settings", data: detail })}\n`);
    };
    const keys = await candidates(ROOT, ["model", "setting", "--background=wake"], "", daemonLookup(captured(home()), fetcher));
    expect(keys).toEqual([
      { value: "temperature", help: "0.7" }, { value: "top_p", help: "unset" }, { value: "reasoning_effort", help: "high" }, { value: "thinking", help: "true" }, { value: "stop", help: "[\"END\"]" },
    ]);
    expect(await offered(["model", "setting", "--wake", "temperature"], "", ROOT, daemonLookup(captured(home()), fetcher))).toEqual(["0.7", "1"]);
    expect(await offered(["model", "setting", "top_k"], "", ROOT, daemonLookup(captured(home()), fetcher))).toEqual(["--global", "--reset", "--chat", "--wake", "--subagent", "--model", "--json", "--help"]);
    expect(await offered(["model", "setting", "--model", "opus", "--subagent=memory", "nothing"], "", ROOT, daemonLookup(captured(home()), fetcher))).toContain("--global");
    expect(await offered(["model", "setting", "--background"], "", ROOT, daemonLookup(captured(home()), fetcher))).toHaveLength(5);
    expect(asked).toEqual([{ background_task: "wake" }, { background_task: "wake" }, {}, { name: "opus", subagent: "memory" }, { background_task: "all" }]);
    const overview = conversing({ model_settings: { overview: true, character: "ada", roles: [], inherited_count: 0 } });
    expect(await daemonLookup(captured(home()), overview.fetcher)("setting-keys", { given: new Map() })).toEqual([]);
  });

  test("favorite models and subagents come from the daemon", async () => {
    const summary = (name: string, favorite: boolean): Record<string, unknown> => ({ name, qualified_name: `x:${name}`, sdk: "x", model_id: name, source: "static", hidden: false, favorite });
    const models = { models: { anthropic: [summary("sonnet", false), summary("opus", true)] }, active: null, roles: [], include_hidden: false, favorites_only: false, favorite_count: 1, hidden_count: 0 };
    const tools = { tools: [], subagents: [{ name: "memory", enabled: true, tools: [], model: null }], mcp: [], warnings: [] };
    const { fetcher } = conversing({ list_models: models, tools });
    const lookup = daemonLookup(captured(home()), fetcher);
    expect(await lookup("favorite-models", { given: new Map() })).toEqual([{ value: "opus", help: "anthropic" }]);
    expect(await lookup("subagents", { given: new Map() })).toEqual([{ value: "memory" }]);
  });

  test("messages are offered newest first by id, described by their role and first line", async () => {
    const message = (id: number, role: string, content: string, blocks: unknown[] = []): Record<string, unknown> => ({ msg_id: `m_${String(id)}`, role, content, content_blocks: blocks, images: [], timestamp: "2026-11-23T10:00:00Z" });
    const messages = [
      message(1, "user", "first\nsecond"),
      message(2, "assistant", "summary", [{ type: "thinking", thinking: "t", signature: "" }, { type: "text", text: `${"x".repeat(50)}\nmore` }]),
      message(3, "system", "", [{ type: "thinking", thinking: "t", signature: "" }]),
      ...Array.from({ length: 20 }, (_, index) => message(index + 4, "user", "n")),
    ];
    const { fetcher } = conversing({ log: { messages, cursor: 0, next_before: 0, has_more_before: false, total_turns: 1, segment: null, previous_segment: null, next_segment: null } });
    const offeredMessages = await daemonLookup(captured(home()), fetcher)("messages", { given: new Map() });
    expect(offeredMessages).toHaveLength(20);
    expect(offeredMessages[0]).toEqual({ value: "m_23", help: "user n" });
    const { fetcher: few } = conversing({ log: { messages: messages.slice(0, 3), cursor: 0, next_before: 0, has_more_before: false, total_turns: 1, segment: null, previous_segment: null, next_segment: null } });
    expect(await daemonLookup(captured(home()), few)("messages", { given: new Map() })).toEqual([{ value: "m_3", help: "system " }, { value: "m_2", help: `assistant ${"x".repeat(48)}` }, { value: "m_1", help: "user first" }]);
    expect(await offered(["msg", "edit"], "", ROOT, async (completes) => (completes === "messages" ? [{ value: "m_9" }] : []))).toEqual(["last", "-1", "-2", "-3", "m_9"]);
  });

  test("tags are those of a like for msg like, and of a dislike elsewhere", async () => {
    const { fetcher, asked } = conversing({ marks: { like_tags: ["warm"], dislike_tags: ["flat", "long"], replies: [] } });
    const lookup = daemonLookup(captured(home()), fetcher);
    expect(await lookup("like-tags", { given: new Map() })).toEqual([{ value: "warm" }]);
    expect(await lookup("dislike-tags", { given: new Map() })).toEqual([{ value: "flat" }, { value: "long" }]);
    expect(asked).toEqual(["/api/hello", "/api/op/marks", "/api/op/marks"]);
    const tagsOf = async (words: string[]): Promise<string[]> => await offered(words, "", ROOT, async (completes) => [{ value: completes }]);
    expect([await tagsOf(["msg", "like", "--tag"]), await tagsOf(["msg", "dislike", "--tag"]), await tagsOf(["msg", "regen", "--tag"])]).toEqual([["like-tags"], ["dislike-tags"], ["dislike-tags"]]);
  });

  test("segments are offered newest first, described by their label or their turns", async () => {
    const summary = (index: number, label: string | null, turns: number): Record<string, unknown> => ({ index, first_message_at: null, last_message_at: null, compacted_at: "x", turn_count: turns, excluded: false, label, note: null, memory_before: null, memory_after: null });
    const { fetcher } = conversing({ segments: { character: "ada", thread: "main", count: 3, segments: [summary(1, null, 1), summary(3, "storm", 4), summary(2, null, 7)] } });
    expect(await daemonLookup(captured(home()), fetcher)("segments", { given: new Map() })).toEqual([{ value: "3", help: "storm" }, { value: "2", help: "7 turns" }, { value: "1", help: "1 turn" }]);
    const { fetcher: changed } = conversing({ segments: { character: "ada", found: [] } });
    expect(await daemonLookup(captured(home()), changed)("segments", { given: new Map() })).toEqual([]);
    expect(await offered(["log", "-s"], "", ROOT, async (completes) => [{ value: completes }])).toEqual(["segments"]);
  });

  test("an alternate is offered by its selectors", async () => {
    expect(await offered(["msg", "alt"], "")).toEqual(["list", "prev", "next", "first", "last", "1", "2", "3"]);
    expect(await offered(["msg", "alt"], "l")).toEqual(["list", "last"]);
  });

  const catalog: Lookup = async (completes, line) => {
    if (completes === "models") return [{ value: "sonnet" }, { value: "opus" }];
    if (completes === "favorite-models") return [{ value: "opus" }];
    if (completes === "subagents") return [{ value: "memory", help: "Searches memory" }, { value: "music" }];
    if (completes === "setting-values") return [{ value: `values of ${line.given.get("<KEY>") ?? "nothing"}` }];
    return completes === "setting-keys" ? [{ value: "temperature" }] : [];
  };

  test("a model is offered by its name, and an unfavorite only among favorites", async () => {
    expect(await offered(["model", "fav"], "", ROOT, catalog)).toEqual(["sonnet", "opus"]);
    expect(await offered(["model", "unfav"], "", ROOT, catalog)).toEqual(["opus"]);
    expect(await offered(["model", "setting", "--model"], "", ROOT, catalog)).toEqual(["sonnet", "opus"]);
  });

  test("a flag taking its value with an equals sign never takes the next word as its value", async () => {
    expect(await offered(["model", "use", "--background"], "", ROOT, catalog)).toEqual(["sonnet", "opus"]);
    expect(await offered(["model", "use", "--subagent"], "", ROOT, catalog)).toEqual(["sonnet", "opus"]);
    expect(await offered(["model", "use", "--subagent=memory"], "", ROOT, catalog)).toEqual(["sonnet", "opus"]);
  });

  test("each subagent is offered spelled out with the flag, and only for a flag that needs its equals sign", async () => {
    expect(await offered(["model", "use"], "--s", ROOT, catalog)).toEqual(["--subagent", "--subagent=memory", "--subagent=music"]);
    expect(await offered(["model", "use"], "--subagent=m", ROOT, catalog)).toEqual(["--subagent=memory", "--subagent=music"]);
    expect(await candidates(ROOT, ["model", "use"], "--subagent=me", catalog)).toEqual([{ value: "--subagent=memory", help: "Searches memory" }]);
    const forms = await offered(["model", "setting"], "--", ROOT, catalog);
    expect(forms).toContain("--wake");
    expect(forms.filter((form) => form.includes("background") || form.startsWith("--model="))).toEqual([]);
    expect(await offered(["model", "use"], "-", ROOT, catalog)).toEqual(["--chat", "--wake", "--subagent", "--subagent=memory", "--subagent=music", "--json", "-h"]);
    expect(await offered(["model", "use"], "--w", ROOT, catalog)).toEqual(["--wake"]);
  });

  test("a setting's values are those of the key named before it", async () => {
    expect(await offered(["model", "setting"], "", ROOT, catalog)).toEqual(["temperature"]);
    expect(await offered(["model", "setting", "temperature"], "", ROOT, catalog)).toEqual(["values of temperature"]);
    expect(await offered(["model", "setting", "--wake", "top_p"], "", ROOT, catalog)).toEqual(["values of top_p"]);
  });
});
