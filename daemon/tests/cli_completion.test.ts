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
    expect(await offered([], "")).toEqual(["completions", "sign-in", "devices"]);
    expect(await offered([], "d")).toEqual(["devices"]);
    expect(await offered(["completions"], "")).toEqual(["bash", "fish", "zsh"]);
    expect(await offered(["completions"], "z")).toEqual(["zsh"]);
    expect(await offered(["devices"], "")).toEqual(["sign-out", "link"]);
    const hidden: CommandSpec = { ...ROOT, commands: [...(ROOT.commands ?? []), { name: "secret", about: "", hidden: true }] };
    expect(await offered([], "s", hidden)).toEqual(["sign-in"]);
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
      "threads []",
      "threads []",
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
});
