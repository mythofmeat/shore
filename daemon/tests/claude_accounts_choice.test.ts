import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import {
  claudeAccountsRoot,
  claudeLoginStanding,
  discoverClaudeAccounts,
  usedFraction,
  type ClaudeAccountStanding,
} from "../src/llm/claude_accounts.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-05-04T10:00:00Z");
const HOUR = 60 * 60_000;

function at(ms: number): string {
  return new Date(ms).toISOString();
}

function home(name: string): string {
  const dir = testTmp(`claude-accounts-${name}-${crypto.randomUUID()}`);
  mkdirSync(claudeAccountsRoot(dir), { recursive: true });
  return dir;
}

function signIn(dir: string, folder: string, emailAddress?: unknown): void {
  const configDir = join(claudeAccountsRoot(dir), folder);
  mkdirSync(configDir, { recursive: true });
  if (emailAddress !== undefined) writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress } }));
}

test("a home with no logins folder has only the daemon's own login", () => {
  expect(discoverClaudeAccounts(testTmp(`claude-accounts-none-${crypto.randomUUID()}`))).toEqual([{ name: "subscription" }]);
});

test("logins are the folders under the logins root, named by setting, email, an earlier name or the folder, sorted by name", () => {
  const dir = home("found");
  const root = claudeAccountsRoot(dir);
  signIn(dir, "alpha", "zoe@example.com");
  signIn(dir, "beta", 42);
  signIn(dir, "delta", "");
  signIn(dir, "gamma");
  signIn(dir, "iota");
  writeFileSync(join(root, "iota", ".credentials.json"), "{}");
  signIn(dir, "kappa", "kim@example.com");
  signIn(dir, ".hidden", "hidden@example.com");
  writeFileSync(join(root, "notes.txt"), "not a login");
  symlinkSync(join(root, "nowhere"), join(root, "dangling"));
  const accounts = discoverClaudeAccounts(dir, new Map([[join(root, "gamma"), "remembered"]]), [{ name: "work", dir: "kappa" }]);
  expect(accounts).toEqual([
    { name: "beta", configDir: join(root, "beta"), folder: "beta", missing: true },
    { name: "delta", configDir: join(root, "delta"), folder: "delta", missing: true },
    { name: "iota", configDir: join(root, "iota"), folder: "iota" },
    { name: "remembered", configDir: join(root, "gamma"), folder: "gamma", missing: true },
    { name: "work", configDir: join(root, "kappa"), folder: "kappa", email: "kim@example.com" },
    { name: "zoe@example.com", configDir: join(root, "alpha"), folder: "alpha", email: "zoe@example.com" },
  ]);
  rmSync(dir, { recursive: true, force: true });
});

test("two folders signed in to the same Claude account give one login, the first, and say so", () => {
  const dir = home("twins");
  const root = claudeAccountsRoot(dir);
  signIn(dir, "first", "same@example.com");
  signIn(dir, "second", "same@example.com");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(discoverClaudeAccounts(dir)).toEqual([{ name: "same@example.com", configDir: join(root, "first"), folder: "first", email: "same@example.com" }]);
    expect(warned.mock.calls.map(call => String(call[0]))).toEqual([
      `shore: ${join(root, "second")} and ${join(root, "first")} are both signed in as same@example.com; using the first`,
    ]);
  } finally {
    warned.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("folders with no sign-in in them leave the daemon's own login in place, until one of them is signed in", () => {
  const dir = home("empty");
  const root = claudeAccountsRoot(dir);
  signIn(dir, "alpha");
  signIn(dir, "zeta");
  writeFileSync(join(root, "zeta", ".claude.json"), "null");
  const signedOut = (folder: string) => ({ name: folder, configDir: join(root, folder), folder, missing: true });
  expect(discoverClaudeAccounts(dir)).toEqual([signedOut("alpha"), { name: "subscription" }, signedOut("zeta")]);
  signIn(dir, "zeta", "zoe@example.com");
  expect(discoverClaudeAccounts(dir)).toEqual([signedOut("alpha"), { name: "zoe@example.com", configDir: join(root, "zeta"), folder: "zeta", email: "zoe@example.com" }]);
  rmSync(dir, { recursive: true, force: true });
});

test("a configured login whose folder is gone shows as missing beside the daemon's own login, each where its name sorts", () => {
  const dir = home("missing");
  const root = claudeAccountsRoot(dir);
  expect(discoverClaudeAccounts(dir, new Map(), [{ name: "subscription", dir: "old" }, { name: "aardvark", dir: "zoo" }, { name: "subscription" }])).toEqual([
    { name: "aardvark", configDir: join(root, "zoo"), folder: "zoo", missing: true },
    { name: "subscription", configDir: join(root, "old"), folder: "old", missing: true },
    { name: "subscription" },
  ]);
  rmSync(dir, { recursive: true, force: true });
});

test("a window counts as unused once its reset time has come, and its use is read as a share between none and all", () => {
  const reading = (percent_used: number, resets_at: string | null = null) => ({ percent_used, resets_at });
  expect(usedFraction(reading(0.7, at(NOW - 1)), NOW)).toBe(0);
  expect(usedFraction(reading(0.7, at(NOW)), NOW)).toBe(0);
  expect(usedFraction(reading(0.7, at(NOW + 1)), NOW)).toBe(0.7);
  expect(usedFraction(reading(0.7), NOW)).toBe(0.7);
  expect(usedFraction(reading(1.5), NOW)).toBe(1);
  expect(usedFraction(reading(-0.2), NOW)).toBe(0);
});

test("a login is out when it isn't signed in, is logged out or has no plan limits, and unknown until it's checked", () => {
  const reading = { percent_used: 0.1, resets_at: null };
  const standing = (login: ClaudeAccountStanding["login"], missing = false) => claudeLoginStanding({
    account: { name: "kim", ...(missing ? { missing: true } : {}) }, login, five_hour: reading, seven_day: reading,
  }, NOW);
  expect(standing("ok", true)).toEqual({ state: "out", reason: "not signed in yet" });
  expect(standing("logged_out")).toEqual({ state: "out", reason: "not logged in" });
  expect(standing("unavailable")).toEqual({ state: "out", reason: "its login has no Claude plan limits" });
  expect(standing("ok")).toEqual({ state: "ok", reason: "session 10% · weekly 10%" });
  const unread = (login: ClaudeAccountStanding["login"]) => claudeLoginStanding({ account: { name: "kim" }, login, five_hour: null, seven_day: null }, NOW);
  expect(unread({ error: "timed out" })).toEqual({ state: "unknown", reason: "couldn't check: timed out" });
  expect(unread("unchecked")).toEqual({ state: "unknown", reason: "not checked yet" });
});

test("a login is at its limit only once a window is used up, and a window that has reset counts as unused", () => {
  const standing = (five_hour: ClaudeAccountStanding["five_hour"], seven_day: ClaudeAccountStanding["seven_day"]) =>
    claudeLoginStanding({ account: { name: "kim" }, login: "ok", five_hour, seven_day }, NOW);
  expect(standing({ percent_used: 0.99, resets_at: at(NOW + HOUR) }, { percent_used: 0.98, resets_at: null }))
    .toEqual({ state: "ok", reason: "session 99% · weekly 98%" });
  expect(standing({ percent_used: 1, resets_at: at(NOW + HOUR) }, { percent_used: 0.5, resets_at: null }))
    .toEqual({ state: "limited", reason: "session 100% · weekly 50%" });
  expect(standing(null, { percent_used: 1.2, resets_at: null })).toEqual({ state: "limited", reason: "weekly 100%" });
  expect(standing({ percent_used: 1, resets_at: at(NOW) }, null)).toEqual({ state: "ok", reason: "session 0%" });
});
