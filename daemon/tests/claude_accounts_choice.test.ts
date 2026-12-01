import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import {
  assessClaudeAccount,
  claudeAccountsRoot,
  claudeUsageWindows,
  decideClaudeAccount,
  discoverClaudeAccounts,
  type Assessment,
  type ClaudeAccountStanding,
} from "../src/llm/claude_accounts.ts";
import type { Standing } from "../src/llm/credential_room.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-05-04T10:00:00Z");
const MINUTE = 60_000;

function assessment(name: string, standing: Standing): Assessment {
  return { account: { name, configDir: `/logins/${name}` }, name, standing };
}

function limited(availableAt: number | null, reason = "session 96% ≥ 95%"): Standing {
  return { state: "limited", reason, availableAt, own: false };
}

function ok(resetsAt: number | null, reason = "session 10% · weekly 20%"): Standing {
  return { state: "ok", resetsAt, room: 0.5, reason };
}

function freesUpIn(minutes: number): string {
  return decideClaudeAccount([assessment("a", limited(NOW + minutes * MINUTE))], undefined, NOW).reason;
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
  signIn(dir, "kappa", "kim@example.com");
  signIn(dir, ".hidden", "hidden@example.com");
  writeFileSync(join(root, "notes.txt"), "not a login");
  symlinkSync(join(root, "nowhere"), join(root, "dangling"));
  const accounts = discoverClaudeAccounts(dir, new Map([[join(root, "gamma"), "remembered"]]), [{ name: "work", dir: "kappa" }]);
  expect(accounts).toEqual([
    { name: "beta", configDir: join(root, "beta"), folder: "beta" },
    { name: "delta", configDir: join(root, "delta"), folder: "delta" },
    { name: "remembered", configDir: join(root, "gamma"), folder: "gamma" },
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

test("a login's windows use its own limits where it has them and the switch points otherwise, and only the week is the longest", () => {
  const five_hour = { percent_used: 0.1, resets_at: null };
  const seven_day = { percent_used: 0.2, resets_at: null };
  expect(claudeUsageWindows({ five_hour, seven_day })).toEqual([
    { window: "five_hour", label: "session", reading: five_hour, cutoff: 0.95, own: false, longest: false },
    { window: "seven_day", label: "weekly", reading: seven_day, cutoff: 0.98, own: false, longest: true },
  ]);
  expect(claudeUsageWindows({ five_hour, seven_day }, { session: 0.5, weekly: 0.6 })).toEqual([
    { window: "five_hour", label: "session", reading: five_hour, cutoff: 0.5, own: true, longest: false },
    { window: "seven_day", label: "weekly", reading: seven_day, cutoff: 0.6, own: true, longest: true },
  ]);
});

test("a login is out when it isn't signed in, is logged out or has no plan limits, and unknown until it's checked", () => {
  const reading = { percent_used: 0.1, resets_at: null };
  const standing = (login: ClaudeAccountStanding["login"], missing = false): Standing => assessClaudeAccount({
    account: { name: "kim", ...(missing ? { missing: true } : {}) }, login, five_hour: reading, seven_day: reading,
  }, NOW).standing;
  expect(standing("ok", true)).toEqual({ state: "out", reason: "not signed in yet" });
  expect(standing("logged_out")).toEqual({ state: "out", reason: "not logged in" });
  expect(standing("unavailable")).toEqual({ state: "out", reason: "its login has no Claude plan limits" });
  expect(standing("ok")).toEqual({ state: "ok", resetsAt: null, room: 0.95 - 0.1, reason: "session 10% · weekly 10%" });
  const unread = (login: ClaudeAccountStanding["login"]) => assessClaudeAccount({ account: { name: "kim" }, login, five_hour: null, seven_day: null }, NOW);
  expect(unread({ error: "timed out" })).toEqual({ account: { name: "kim" }, name: "kim", standing: { state: "unknown", reason: "couldn't check: timed out" } });
  expect(unread("unchecked").standing).toEqual({ state: "unknown", reason: "not checked yet" });
  expect(assessClaudeAccount({ account: { name: "kim" }, login: "ok", five_hour: { percent_used: 0.6, resets_at: null }, seven_day: null }, NOW, { session: 0.5 }).standing)
    .toEqual({ state: "limited", reason: "session 60% ≥ 50%", availableAt: null, own: true });
});

test("the login in use keeps the calls while it has room or hasn't been checked", () => {
  const others = [assessment("spare", ok(NOW + MINUTE))];
  expect(decideClaudeAccount([assessment("kim", ok(null, "session 40%")), ...others], "kim", NOW)).toEqual({ reason: "\"kim\" still has room (session 40%)" });
  expect(decideClaudeAccount([assessment("kim", { state: "unknown", reason: "not checked yet" }), ...others], "kim", NOW)).toEqual({ reason: "\"kim\" not checked yet" });
});

test("calls move to the login with room whose week resets soonest, saying why they left the one in use", () => {
  const next = [assessment("later", ok(NOW + 9 * 60 * MINUTE)), assessment("sooner", ok(NOW + 185 * MINUTE))];
  expect(decideClaudeAccount([assessment("kim", limited(NOW + MINUTE)), ...next], "kim", NOW)).toEqual({
    to: { name: "sooner", configDir: "/logins/sooner" },
    reason: "\"kim\" is at a limit (session 96% ≥ 95%); \"sooner\" is next: its week resets soonest, in 3h 5m",
  });
  expect(decideClaudeAccount([assessment("kim", { state: "out", reason: "not logged in" }), assessment("fresh", ok(null))], "kim", NOW)).toEqual({
    to: { name: "fresh", configDir: "/logins/fresh" },
    reason: "\"kim\" can't be used: not logged in; \"fresh\" is next: no account with room has started its week yet",
  });
  expect(decideClaudeAccount(next, undefined, NOW).reason).toBe("no Claude account was in use; \"sooner\" is next: its week resets soonest, in 3h 5m");
  expect(decideClaudeAccount(next, "gone", NOW).reason).toBe("no Claude account was in use; \"sooner\" is next: its week resets soonest, in 3h 5m");
});

test("with no login that has room, the reason names the one that frees up first, or says none can be used", () => {
  expect(decideClaudeAccount([
    assessment("never", limited(null)),
    assessment("out", { state: "out", reason: "not logged in" }),
    assessment("later", limited(NOW + 3 * 60 * MINUTE)),
    assessment("first", limited(NOW + 65 * MINUTE)),
  ], "never", NOW)).toEqual({ reason: "every Claude account is at a limit; \"first\" frees up first, in 1h 5m" });
  expect(decideClaudeAccount([assessment("never", limited(null)), assessment("out", { state: "out", reason: "not logged in" })], undefined, NOW))
    .toEqual({ reason: "no Claude account can be used right now" });
  expect(decideClaudeAccount([assessment("unknown", { state: "unknown", reason: "not checked yet" })], undefined, NOW))
    .toEqual({ reason: "no Claude account can be used right now" });
  expect(decideClaudeAccount([], undefined, NOW)).toEqual({ reason: "no Claude account can be used right now" });
});

test("how long until a login frees up is said in days and hours, hours and minutes, or minutes, rounded to the minute", () => {
  expect(freesUpIn(2 * 1440 + 3 * 60 + 10)).toEndWith("in 2d 3h");
  expect(freesUpIn(1440 + 3 * 60)).toEndWith("in 1d 3h");
  expect(freesUpIn(1440)).toEndWith("in 1d 0h");
  expect(freesUpIn(185)).toEndWith("in 3h 5m");
  expect(freesUpIn(65)).toEndWith("in 1h 5m");
  expect(freesUpIn(60)).toEndWith("in 1h 0m");
  expect(freesUpIn(7.5)).toEndWith("in 8m");
  expect(freesUpIn(7.4)).toEndWith("in 7m");
  expect(freesUpIn(-5)).toEndWith("in 0m");
});
