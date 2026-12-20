import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { hostZone } from "../src/ledger/zoned.ts";
import { AGY_HOOKS_FILE, AGY_MIN_VERSION, AGY_RUN_WITHIN_MS, agentFile, agyBrain, agyCleanCommand, agyCleanUnusedCommand, agyCommand, agyDataRoot, agyEnvironment, agyPaths, agyRoot, agyStrayBrains, moveAgyState, runAgy, versionAtLeast } from "../src/llm/providers/agy_profile.ts";
import { isUsableCharacterName } from "../src/config/dirs.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  restoreTestEnv();
});

test("agy's sign-in and its book of sessions are kept in Shore's data folder, under a name no character can have, and what can be made again in its cache folder", () => {
  setTestEnv("SHORE_CACHE_DIR", "/var/cache/shore-test");
  setTestEnv("SHORE_DATA_DIR", "/var/lib/shore-test");
  expect(agyRoot()).toBe("/var/cache/shore-test/agy");
  expect(agyDataRoot()).toBe("/var/lib/shore-test/.agy");
  expect(isUsableCharacterName(".agy")).toBe(false);
  expect(agyPaths(agyRoot(), agyDataRoot())).toEqual({
    home: "/var/lib/shore-test/.agy/home",
    profile: "/var/lib/shore-test/.agy/home/.gemini",
    agentFile: "/var/lib/shore-test/.agy/home/.gemini/config/agents/shore.md",
    hooksFile: "/var/lib/shore-test/.agy/home/.gemini/config/hooks.json",
    mcpConfig: "/var/lib/shore-test/.agy/home/.gemini/config/mcp_config.json",
    cwd: "/var/cache/shore-test/agy/empty",
    log: "/var/cache/shore-test/agy/acp.log",
    stalledLog: "/var/cache/shore-test/agy/acp.stalled.log",
    sessions: "/var/lib/shore-test/.agy/sessions.json",
  });
});

let moves = 0;
function earlier(): { from: string; to: string } {
  moves += 1;
  const base = testTmp(`agy-move-${String(moves)}`);
  const from = join(base, "cache", "agy");
  mkdirSync(join(from, "home", ".gemini", "config"), { recursive: true });
  writeFileSync(join(from, "home", ".gemini", "token"), "signed in");
  writeFileSync(join(from, "sessions.json"), "the book");
  writeFileSync(join(from, "acp.log"), "a log");
  return { from, to: join(base, "data", "shore", ".agy") };
}

test("what an earlier Shore kept for agy in its cache folder is moved to the data folder: the home folder with all that is in it, and the book of sessions", () => {
  const { from, to } = earlier();
  moveAgyState(from, to);
  expect(readFileSync(join(to, "home", ".gemini", "token"), "utf8")).toBe("signed in");
  expect(existsSync(join(to, "home", ".gemini", "config"))).toBe(true);
  expect(readFileSync(join(to, "sessions.json"), "utf8")).toBe("the book");
  expect(readdirSync(to).sort()).toStrictEqual(["home", "sessions.json"]);
  expect(readdirSync(from)).toStrictEqual(["acp.log"]);
  moveAgyState(from, to);
  expect(readdirSync(to).sort()).toStrictEqual(["home", "sessions.json"]);
});

test("nothing is moved onto what the data folder already holds, out of a cache folder that holds nothing, or when both are one folder", () => {
  const { from, to } = earlier();
  mkdirSync(join(to, "home"), { recursive: true });
  writeFileSync(join(to, "home", "newer"), "kept");
  moveAgyState(from, to);
  expect(readdirSync(join(to, "home"))).toStrictEqual(["newer"]);
  expect(readFileSync(join(from, "home", ".gemini", "token"), "utf8")).toBe("signed in");
  expect(readFileSync(join(to, "sessions.json"), "utf8")).toBe("the book");
  expect(existsSync(join(from, "sessions.json"))).toBe(false);

  const empty = testTmp("agy-move-empty");
  moveAgyState(join(empty, "cache"), join(empty, "data"));
  expect(existsSync(empty)).toBe(false);

  const one = earlier();
  moveAgyState(one.from, one.from, () => {
    throw new Error("a move was tried");
  });
  expect(readdirSync(one.from).sort()).toStrictEqual(["acp.log", "home", "sessions.json"]);
});

test("across file systems the move is a copy that takes its place only when it is whole, in place of what an interrupted copy left, with links and permissions as they were", () => {
  const { from, to } = earlier();
  chmodSync(join(from, "home", ".gemini", "token"), 0o600);
  symlinkSync("token", join(from, "home", ".gemini", "current"));
  mkdirSync(join(to, "home.moving", "half-copied"), { recursive: true });
  const tried: string[][] = [];
  moveAgyState(from, to, (old, kept) => {
    tried.push([old, kept]);
    throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
  });
  expect(tried).toStrictEqual([[join(from, "home"), join(to, "home")], [join(from, "sessions.json"), join(to, "sessions.json")]]);
  expect(readFileSync(join(to, "home", ".gemini", "token"), "utf8")).toBe("signed in");
  expect(existsSync(join(to, "home", ".gemini", "config"))).toBe(true);
  expect(existsSync(join(to, "home", "half-copied"))).toBe(false);
  expect(statSync(join(to, "home", ".gemini", "token")).mode & 0o777).toBe(0o600);
  expect(readlinkSync(join(to, "home", ".gemini", "current"))).toBe("token");
  expect(readFileSync(join(to, "home", ".gemini", "current"), "utf8")).toBe("signed in");
  expect(readFileSync(join(to, "sessions.json"), "utf8")).toBe("the book");
  expect(readdirSync(to).sort()).toStrictEqual(["home", "sessions.json"]);
  expect(readdirSync(from)).toStrictEqual(["acp.log"]);
});

test("a move that fails for any other reason fails as it is, with the old folder left whole", () => {
  const { from, to } = earlier();
  const denied = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  expect(() => {
    moveAgyState(from, to, () => {
      throw denied;
    });
  }).toThrow(denied);
  expect(readFileSync(join(from, "home", ".gemini", "token"), "utf8")).toBe("signed in");
  expect(readdirSync(to)).toStrictEqual([]);
});

test("given one folder, all of agy's files are in it: a home folder holding the profile where agy's own commands look for it, the agent file, the hooks file beside its folder, the list of MCP servers, an empty working folder, the log and the book of sessions", () => {
  expect(agyPaths("/var/cache/shore-test/agy")).toEqual({
    home: "/var/cache/shore-test/agy/home",
    profile: "/var/cache/shore-test/agy/home/.gemini",
    agentFile: "/var/cache/shore-test/agy/home/.gemini/config/agents/shore.md",
    hooksFile: "/var/cache/shore-test/agy/home/.gemini/config/hooks.json",
    mcpConfig: "/var/cache/shore-test/agy/home/.gemini/config/mcp_config.json",
    cwd: "/var/cache/shore-test/agy/empty",
    log: "/var/cache/shore-test/agy/acp.log",
    stalledLog: "/var/cache/shore-test/agy/acp.stalled.log",
    sessions: "/var/cache/shore-test/agy/sessions.json",
  });
});

test("a conversation is removed with the command of the agy Shore runs, only when its id is the kind agy gives, and unused ones after thirty days", () => {
  expect(agyCleanCommand("/opt/agy/bin/agy", "0f8fad5b-d9cb-469f-a165-70867728950e")).toEqual(["/opt/agy/bin/agy", "conversations", "clean", "--yes", "0f8fad5b-d9cb-469f-a165-70867728950e"]);
  expect(agyCleanCommand("agy", "0F8FAD5B-D9CB-469F-A165-70867728950E")).toEqual(["agy", "conversations", "clean", "--yes", "0F8FAD5B-D9CB-469F-A165-70867728950E"]);
  for (const id of ["", "--older-than", "fake-session-1", "0f8fad5b-d9cb-469f-a165-70867728950e ", " 0f8fad5b-d9cb-469f-a165-70867728950e", "0f8fad5b-d9cb-469f-a165-70867728950", "0f8fad5bd9cb469fa16570867728950e", "0f8fad5b-d9cb-469f-a165-70867728950g"]) {
    expect([id, agyCleanCommand("agy", id)]).toEqual([id, undefined]);
  }
  expect(agyCleanUnusedCommand("/opt/agy/bin/agy")).toEqual(["/opt/agy/bin/agy", "conversations", "clean", "--yes", "--older-than", "30d"]);
});

test("a command of agy's is run with exactly the environment given and waited for, one that takes too long is stopped, and one that can't be started fails", async () => {
  const folder = testTmp("agy-profile-run");
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "agy");
  const out = join(folder, "out.txt");
  writeFileSync(program, '#!/bin/sh\nif [ "$1" = wait ]; then exec sleep 30; fi\nsleep 0.05\nprintf "%s\\n" "$HOME" "${TZ:-no zone}" "$@" > "$AGY_OUT"\n');
  chmodSync(program, 0o755);
  await runAgy([program, "conversations", "clean", "--yes", "an id"], { PATH: process.env["PATH"], HOME: "/var/cache/agy/home", AGY_OUT: out });
  expect(readFileSync(out, "utf8").split("\n")).toEqual(["/var/cache/agy/home", "no zone", "conversations", "clean", "--yes", "an id", ""]);
  const from = performance.now();
  await runAgy([program, "wait"], { PATH: process.env["PATH"] }, 100);
  expect(performance.now() - from).toBeLessThan(15_000);
  expect(AGY_RUN_WITHIN_MS).toBe(10_000);
  expect(await rejectionOf(runAgy([join(folder, "no-such-agy")], {}))).toBeInstanceOf(Error);
});

test("the agy Shore runs is started as an ACP server on Shore's profile, with Shore's agent and a log file Shore can read", () => {
  expect(agyCommand("/opt/agy/bin/agy", agyPaths("/c/agy"))).toEqual([
    "/opt/agy/bin/agy", "acp", "--gemini-dir", "/c/agy/home/.gemini", "--agent", "shore", "--log-file", "/c/agy/acp.log",
  ]);
});

test("agy is given where to find programs, the home folder its sign-in lives under, the host's time zone and how full a conversation may get before agy compacts it, and nothing else the daemon holds", () => {
  expect(agyEnvironment({ PATH: "/usr/bin:/opt/bin", HOME: "/home/ada", TZ: "Antarctica/Troll", OPENROUTER_API_KEY: "sk-secret", SSH_CONNECTION: "10.0.0.2 51234 10.0.0.1 22" })).toEqual({
    PATH: "/usr/bin:/opt/bin",
    HOME: "/home/ada",
    TZ: hostZone(),
    AGY_CLI_AUTO_COMPACT_OVERRIDE: "80%",
  });
  expect(agyEnvironment({})).toEqual({ PATH: "", HOME: "", TZ: hostZone(), AGY_CLI_AUTO_COMPACT_OVERRIDE: "80%" });
});

test("the agent file replaces agy's own prompt with the system prompt, whole, offers just the tools of agy's it is given, with Shore's hooks on them, and lets agy's MCP servers in only when told to", () => {
  expect(agentFile("You are Ada.\n\n# Rules\n\n---\n\nBe kind.")).toBe([
    "---",
    "name: shore",
    "description: A Shore character.",
    "mainAgent: true",
    "subagent: false",
    "inheritCustomizations: false",
    "inheritMcp: false",
    "excludeDefaultComponents: true",
    "tools: []",
    "---",
    "",
    "# shore",
    "",
    "You are Ada.",
    "",
    "# Rules",
    "",
    "---",
    "",
    "Be kind.",
    "",
  ].join("\n"));
  expect(agentFile("x", [], false)).toBe(agentFile("x"));
  expect(agentFile("x", [], true)).toBe(agentFile("x").replace("inheritMcp: false", "inheritMcp: true"));
  expect(agentFile("x", ["read_file"], true)).toBe(agentFile("x").replace("inheritMcp: false", "inheritMcp: true").replace("tools: []", "tools: [read_file]\nhooks: [../hooks.json]"));
  expect(agentFile("x", ["run_command", "read_file"])).toContain("\ninheritMcp: false\nexcludeDefaultComponents: true\ntools: [run_command, read_file]\nhooks: [../hooks.json]\n---\n");
  expect(agentFile("x")).not.toContain("hooks");
  expect(relative(dirname(agyPaths("/r").agentFile), agyPaths("/r").hooksFile)).toBe("../hooks.json");
  expect(AGY_HOOKS_FILE).toBe("hooks.json");
});

test("a version is new enough when it is the oldest one supported or any later one, part by part", () => {
  expect(AGY_MIN_VERSION).toBe("1.5.32");
  const atLeast = (version: string): boolean => versionAtLeast(version, AGY_MIN_VERSION);
  expect(["1.5.32", "1.5.33", "1.5.100", "1.6.0", "1.6", "2.0.0", "2", "1.5.32.1"].map(atLeast)).toEqual([true, true, true, true, true, true, true, true]);
  expect(["1.5.31", "1.5.3", "1.4.99", "1.5", "1", "0.9.99", "0", ""].map(atLeast)).toEqual([false, false, false, false, false, false, false, false]);
  expect([versionAtLeast("1", "1.0.1"), versionAtLeast("1.1", "1.1.1"), versionAtLeast("1.1", "1.1.0")]).toEqual([false, false, true]);
});

test("the notes agy keeps for a conversation are in a folder named by its id in the profile, and only an id of the kind agy gives names one", () => {
  const paths = agyPaths("/var/cache/shore-test/agy", "/var/lib/shore-test/.agy");
  expect(agyBrain(paths, "0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("/var/lib/shore-test/.agy/home/.gemini/antigravity-cli/brain/0f8fad5b-d9cb-469f-a165-70867728950e");
  for (const id of ["", "..", "../conversations", "fake-session-1", "0f8fad5b-d9cb-469f-a165-70867728950e/..", "0f8fad5b-d9cb-469f-a165-70867728950"]) {
    expect([id, agyBrain(paths, id)]).toEqual([id, undefined]);
  }
});

test("the notes left behind are those named by a conversation's id that agy has no conversation for, and there are none where agy has kept no notes", () => {
  const root = testTmp("agy-profile-brains");
  const paths = agyPaths(root);
  expect(agyStrayBrains(paths)).toStrictEqual([]);
  const store = join(paths.profile, "antigravity-cli");
  const gone = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const kept = "11111111-2222-4333-8444-555555555555";
  for (const name of [gone, kept, "notes", "fake-session-1"]) mkdirSync(join(store, "brain", name), { recursive: true });
  expect(agyStrayBrains(paths).sort()).toStrictEqual([gone, kept].sort());
  mkdirSync(join(store, "conversations"), { recursive: true });
  writeFileSync(join(store, "conversations", `${kept}.db`), "");
  writeFileSync(join(store, "conversations", "notes.db"), "");
  writeFileSync(join(store, "conversations", `${gone}.db-wal`), "");
  expect(agyStrayBrains(paths)).toStrictEqual([gone]);
});
