import { expect, test } from "bun:test";

import { hostZone } from "../src/ledger/zoned.ts";
import { AGY_MIN_VERSION, agentFile, agyCommand, agyEnvironment, agyPaths, agyRoot, versionAtLeast } from "../src/llm/providers/agy_profile.ts";
import { setTestEnv } from "./support/env.ts";

test("agy's folder is in Shore's cache folder, with the profile, the agent file, an empty working folder and the log inside it", () => {
  setTestEnv("SHORE_CACHE_DIR", "/var/cache/shore-test");
  expect(agyRoot()).toBe("/var/cache/shore-test/agy");
  expect(agyPaths("/var/cache/shore-test/agy")).toEqual({
    profile: "/var/cache/shore-test/agy/profile",
    agentFile: "/var/cache/shore-test/agy/profile/config/agents/shore.md",
    cwd: "/var/cache/shore-test/agy/empty",
    log: "/var/cache/shore-test/agy/acp.log",
    sessions: "/var/cache/shore-test/agy/sessions.json",
  });
});

test("agy is started as an ACP server on Shore's profile, with Shore's agent and a log file Shore can read", () => {
  expect(agyCommand(agyPaths("/c/agy"))).toEqual([
    "agy", "acp", "--gemini-dir", "/c/agy/profile", "--app-data-dir", "shore", "--agent", "shore", "--log-file", "/c/agy/acp.log",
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

test("the agent file replaces agy's own prompt with the system prompt, whole, and offers only the tools named", () => {
  expect(agentFile("You are Ada.\n\n# Rules\n\n---\n\nBe kind.", [])).toBe([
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
  expect(agentFile("x", ["run_command", "read_file"])).toContain("\ntools: [run_command, read_file]\n");
});

test("a version is new enough when it is the oldest one supported or any later one, part by part", () => {
  expect(AGY_MIN_VERSION).toBe("1.5.22");
  const atLeast = (version: string): boolean => versionAtLeast(version, "1.5.22");
  expect(["1.5.22", "1.5.23", "1.5.100", "1.6.0", "1.6", "2.0.0", "2", "1.5.22.1"].map(atLeast)).toEqual([true, true, true, true, true, true, true, true]);
  expect(["1.5.21", "1.5.3", "1.4.99", "1.5", "1", "0.9.99", "0", ""].map(atLeast)).toEqual([false, false, false, false, false, false, false, false]);
  expect([versionAtLeast("1", "1.0.1"), versionAtLeast("1.1", "1.1.1"), versionAtLeast("1.1", "1.1.0")]).toEqual([false, false, true]);
});
