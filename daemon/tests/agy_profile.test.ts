import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { hostZone } from "../src/ledger/zoned.ts";
import { AGY_MIN_VERSION, AGY_RUN_WITHIN_MS, agentFile, agyCleanCommand, agyCleanUnusedCommand, agyCommand, agyEnvironment, agyPaths, agyRoot, runAgy, versionAtLeast } from "../src/llm/providers/agy_profile.ts";
import { setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

test("agy's folder is in Shore's cache folder: a home folder holding the profile where agy's own commands look for it, the agent file, the list of MCP servers, an empty working folder, the log and the book of sessions", () => {
  setTestEnv("SHORE_CACHE_DIR", "/var/cache/shore-test");
  expect(agyRoot()).toBe("/var/cache/shore-test/agy");
  expect(agyPaths("/var/cache/shore-test/agy")).toEqual({
    home: "/var/cache/shore-test/agy/home",
    profile: "/var/cache/shore-test/agy/home/.gemini",
    agentFile: "/var/cache/shore-test/agy/home/.gemini/config/agents/shore.md",
    mcpConfig: "/var/cache/shore-test/agy/home/.gemini/config/mcp_config.json",
    cwd: "/var/cache/shore-test/agy/empty",
    log: "/var/cache/shore-test/agy/acp.log",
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

test("agy is given where to find programs, the home folder its sign-in lives under and the host's time zone, and nothing else the daemon holds", () => {
  expect(agyEnvironment({ PATH: "/usr/bin:/opt/bin", HOME: "/home/ada", TZ: "Antarctica/Troll", OPENROUTER_API_KEY: "sk-secret", SSH_CONNECTION: "10.0.0.2 51234 10.0.0.1 22" })).toEqual({
    PATH: "/usr/bin:/opt/bin",
    HOME: "/home/ada",
    TZ: hostZone(),
  });
  expect(agyEnvironment({})).toEqual({ PATH: "", HOME: "", TZ: hostZone() });
});

test("the agent file replaces agy's own prompt with the system prompt, whole, offers none of agy's own tools, and lets agy's MCP servers in only when told to", () => {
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
  expect(agentFile("x", false)).toBe(agentFile("x"));
  expect(agentFile("x", true)).toBe(agentFile("x").replace("inheritMcp: false", "inheritMcp: true"));
  expect(agentFile("x", true)).toContain("\ninheritMcp: true\nexcludeDefaultComponents: true\ntools: []\n");
});

test("a version is new enough when it is the oldest one supported or any later one, part by part", () => {
  expect(AGY_MIN_VERSION).toBe("1.5.22");
  const atLeast = (version: string): boolean => versionAtLeast(version, "1.5.22");
  expect(["1.5.22", "1.5.23", "1.5.100", "1.6.0", "1.6", "2.0.0", "2", "1.5.22.1"].map(atLeast)).toEqual([true, true, true, true, true, true, true, true]);
  expect(["1.5.21", "1.5.3", "1.4.99", "1.5", "1", "0.9.99", "0", ""].map(atLeast)).toEqual([false, false, false, false, false, false, false, false]);
  expect([versionAtLeast("1", "1.0.1"), versionAtLeast("1.1", "1.1.1"), versionAtLeast("1.1", "1.1.0")]).toEqual([false, false, true]);
});
