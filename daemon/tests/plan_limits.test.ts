import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Ledger } from "../src/ledger/store.ts";
import {
  CLAUDE_PLAN_REPORT_REFRESH_MS,
  claudeAccountBusy,
  claudeAccountInUse,
  claudeAccountInUsePath,
  claudeAccountRemoved,
  claudeAccounts,
  claudeAccountSignedOut,
  claudeConfigDirs,
  claudeLoginForCalls,
  claudeLogins,
  claudePlanBlockFor,
  claudePlanInstant,
  claudePlanLimitsKnown,
  claudePlanLimitsPath,
  claudePlanLimitsReport,
  claudePlanLimitsState,
  configureClaudePlanLimits,
  holdClaudeAccount,
  newlyCrossedPlanLimitWarnings,
  observeClaudeRateLimit,
  readClaudePlanLimits,
  refreshClaudeAccount,
  refreshClaudePlanLimits,
  renameClaudeAccount,
  rescanClaudeAccounts,
  useClaudeAccount,
  type ClaudePlanCheck,
  type ClaudePlanLimitsOptions,
  type ClaudePlanReading,
} from "../src/ledger/plan_limits.ts";
import type { UsageConfig } from "../src/ledger/budget.ts";
import { claudeAccountsRoot, type ClaudeLoginEntry, type ClaudeLoginSettings } from "../src/llm/claude_accounts.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { providerCacheDir } from "../src/storage/provider_cache.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const T = Date.parse("2026-03-18T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const A = "a@example.com";
const B = "b@example.com";
const C = "c@example.com";

const ledgers: Ledger[] = [];

afterEach(() => {
  setSystemTime();
  configureClaudePlanLimits();
  restoreTestEnv();
  for (const ledger of ledgers.splice(0)) ledger.close();
});

function scratch(): string {
  return mkdtempSync(testTmp("plan-limits-"));
}

function signIn(home: string, folder: string, email?: string): string {
  const dir = join(claudeAccountsRoot(home), folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), "{}");
  if (email !== undefined) writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
  return dir;
}

function remember(cacheDir: string, text: string): string {
  const path = claudeAccountInUsePath(cacheDir);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function homeWith(...emails: string[]): string {
  const home = scratch();
  for (const email of emails) signIn(home, email.slice(0, email.indexOf("@")), email);
  return home;
}

function reading(used: number, resetsIn: number | null): ClaudePlanReading {
  return { percent_used: used, resets_at: resetsIn === null ? null : new Date(T + resetsIn).toISOString() };
}

function ok(five_hour: ClaudePlanReading | null, seven_day: ClaudePlanReading | null, email?: string): ClaudePlanCheck {
  return { status: "ok", poll: { subscription_type: "pro", five_hour, seven_day }, ...(email === undefined ? {} : { email }) };
}

const roomy = (): ClaudePlanCheck => ok(reading(0, HOUR), reading(0.1, 2 * DAY));
const sessionFull = (resetsIn: number): ClaudePlanCheck => ok(reading(1, resetsIn), reading(0.1, 3 * DAY));

interface Polled {
  asked: string[];
}

function configure(options: ClaudePlanLimitsOptions & { checks?: Record<string, ClaudePlanCheck> }): Polled {
  const asked: string[] = [];
  const { checks, ...rest } = options;
  configureClaudePlanLimits({
    home: scratch(),
    ...(checks === undefined ? {} : {
      fetch: (account) => {
        asked.push(account.name);
        return Promise.resolve(checks[account.name] ?? { status: "logged_out" });
      },
    }),
    ...rest,
  });
  return { asked };
}

function settings(logins: ClaudeLoginEntry[]): () => ClaudeLoginSettings {
  return () => ({ provider: "claude_agent", logins });
}

function login(name: string, over: Partial<ClaudeLoginEntry> = {}): ClaudeLoginEntry {
  return { name, ...over };
}

const names = (): string[] => claudeAccounts().map((account) => account.name);

test("the daemon's own login caches its plan limits beside the provider's cache, and every other login under its own folder", () => {
  const dir = scratch();
  const base = providerCacheDir(dir, "claude_agent");
  expect(claudePlanLimitsPath(dir)).toBe(join(base, "plan_limits.json"));
  expect(claudePlanLimitsPath(dir, "subscription")).toBe(join(base, "plan_limits.json"));
  expect(claudePlanLimitsPath(dir, "work login@example.com")).toBe(join(base, "accounts", "work%20login%40example.com", "plan_limits.json"));
});

test("before anything configures it, shore knows only its own login and claims no plan limits", async () => {
  const copy = "unconfigured";
  const unconfigured = await import(`../src/ledger/plan_limits.ts?${copy}`) as typeof import("../src/ledger/plan_limits.ts");
  expect(unconfigured.claudePlanLimitsKnown()).toBe(false);
  expect(unconfigured.claudeAccounts().map((account) => account.name)).toEqual(["subscription"]);
  expect(unconfigured.claudePlanLimitsReport(undefined, T)).toBeUndefined();
});

test("configuring again forgets the readings and holds of the configuration before, and an old hold released late changes nothing", () => {
  configure({});
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.4 }, undefined, T);
  expect(claudePlanLimitsState()?.five_hour?.percent_used).toBe(0.4);
  const late = holdClaudeAccount({});
  expect(claudeAccountBusy({})).toBe(true);

  configure({});
  expect(claudePlanLimitsState()).toBeUndefined();
  expect(claudeAccountBusy({})).toBe(false);
  late();
  expect(claudeAccountBusy({})).toBe(false);
});

test("a restart goes back to the login that was in use, as the cache remembers it, or else the first", () => {
  const home = homeWith(A, B);
  const cacheDir = scratch();
  configure({ home, cacheDir });
  expect(claudeAccountInUse().name).toBe(A);

  remember(cacheDir, `${B}\n`);
  configure({ home, cacheDir });
  expect(claudeAccountInUse().name).toBe(B);
});

test("the login in use is still in use under another name, given to it in the config or by a sign-in of its folder as someone else, also when that was done while shore wasn't running", () => {
  const home = homeWith(A, B, C);
  const cacheDir = scratch();
  let logins: ClaudeLoginEntry[] = [];
  const start = () => configure({ home, cacheDir, settings: () => ({ provider: "claude_agent", logins }) });
  start();
  useClaudeAccount(B, "test");
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.3 }, B, T);
  const logged = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    logins = [login("zed", { dir: "b" })];
    expect(claudeLoginForCalls(T)).toMatchObject({ name: "zed", folder: "b" });
    expect(claudePlanLimitsState("zed")?.seven_day?.percent_used).toBe(0.3);
    logins = [login("work", { dir: "b" })];
    start();
    expect(claudeLoginForCalls(T)).toMatchObject({ name: "work", folder: "b" });

    logins = [];
    signIn(home, "b", "zoe@example.com");
    rescanClaudeAccounts(T, true);
    expect(claudeLoginForCalls(T)).toMatchObject({ name: "zoe@example.com", folder: "b" });
    signIn(home, "b", "yan@example.com");
    start();
    expect(claudeLoginForCalls(T)).toMatchObject({ name: "yan@example.com", folder: "b" });
    expect(readFileSync(claudeAccountInUsePath(cacheDir), "utf8")).toBe("yan@example.com\nb\n");
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
      'shore: Claude account b@example.com → zed: "b@example.com" was renamed',
      'shore: Claude account zed → work: "zed" was renamed',
      'shore: Claude account work → zoe@example.com: "work" was renamed',
      'shore: Claude account zoe@example.com → yan@example.com: "zoe@example.com" was renamed',
    ]);
  } finally {
    logged.mockRestore();
  }
});

test("the login in use is found by its name before its folder, and its folder is noted when an older shore noted only the name", () => {
  const home = homeWith(A, B, C);
  const cacheDir = scratch();
  const noted = remember(cacheDir, `${B}\n`);
  configure({ home, cacheDir });
  expect(readFileSync(noted, "utf8")).toBe(`${B}\nb\n`);
  configure({ home, cacheDir, settings: settings([login(B, { dir: "c" }), login("old", { dir: "b" })]) });
  expect(claudeLoginForCalls(T)).toMatchObject({ name: B, folder: "c" });
  expect(readFileSync(noted, "utf8")).toBe(`${B}\nc\n`);
});

test("a login chosen by hand is used again once it is back, after the first login stood in for it while it couldn't be found", () => {
  const home = homeWith(A, C);
  const cacheDir = scratch();
  const noted = remember(cacheDir, `${B}\nb\n`);
  const logged = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    configure({ home, cacheDir });
    expect(claudeLoginForCalls(T).name).toBe(A);
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([`shore: Claude account ${B} → ${A}: "${B}" is no longer listed`]);
  } finally {
    logged.mockRestore();
  }
  expect(readFileSync(noted, "utf8")).toBe(`${B}\nb\n`);
  signIn(home, "b", B);
  configure({ home, cacheDir });
  expect(claudeLoginForCalls(T).name).toBe(B);
});

test("the first login added is still in use after a restart, though one added later comes before it", () => {
  const home = scratch();
  const cacheDir = scratch();
  configure({ home, cacheDir });
  expect(claudeLoginForCalls(T).name).toBe("subscription");
  expect(existsSync(claudeAccountInUsePath(cacheDir))).toBe(false);
  signIn(home, "b", B);
  rescanClaudeAccounts(T, true);
  signIn(home, "a", A);
  rescanClaudeAccounts(T, true);
  expect(names()).toEqual([A, B]);
  expect(claudeLoginForCalls(T).name).toBe(B);
  configure({ home, cacheDir });
  expect(claudeLoginForCalls(T).name).toBe(B);
});

test("logins added on disk show up once the last look is thirty seconds old, or at once when the login settings change", () => {
  setSystemTime(new Date(T));
  const home = homeWith(A);
  let logins: ClaudeLoginEntry[] = [];
  configure({ home, settings: () => ({ provider: "claude_agent", logins }) });
  signIn(home, "b", B);

  rescanClaudeAccounts(T + 29_999);
  expect(names()).toEqual([A]);
  rescanClaudeAccounts(T + 30_000);
  expect(names()).toEqual([A, B]);

  signIn(home, "c");
  rescanClaudeAccounts(T + 30_001);
  expect(names()).toEqual([A, B]);
  logins = [login("cee", { dir: "c" })];
  rescanClaudeAccounts(T + 30_002);
  expect(names()).toEqual([A, B, "cee"]);
});

test("a login folder signed in again as someone else starts without the old login's readings", () => {
  const home = scratch();
  const dir = signIn(home, "x", A);
  configure({ home });
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.3 }, A, T);
  expect(claudePlanLimitsState(A)?.seven_day?.percent_used).toBe(0.3);

  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: B } }));
  rescanClaudeAccounts(T, true);
  expect(names()).toEqual([B]);
  expect(claudePlanLimitsState(B)).toBeUndefined();
});

test("a login that keeps its name while its folder is signed in as someone else starts without the readings too, in memory or cached", async () => {
  const home = homeWith(A);
  const cacheDir = scratch();
  configure({ home, cacheDir, settings: settings([login("work", { dir: "a" })]) });
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.3 }, "work", T);
  await until(() => existsSync(claudePlanLimitsPath(cacheDir, "work")), "the login's cache");
  rescanClaudeAccounts(T, true);
  expect(claudePlanLimitsState("work")?.seven_day?.percent_used).toBe(0.3);
  signIn(home, "a", B);
  rescanClaudeAccounts(T, true);
  expect(names()).toEqual(["work"]);
  expect(claudePlanLimitsState("work")).toBeUndefined();
});

test("a login whose address can't be read for a while keeps its readings, before and after", () => {
  const home = homeWith(A);
  configure({ home, settings: settings([login("work", { dir: "a" })]) });
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.3 }, "work", T);
  for (const text of ["{half written", JSON.stringify({ oauthAccount: { emailAddress: A } })]) {
    writeFileSync(join(claudeAccountsRoot(home), "a", ".claude.json"), text);
    rescanClaudeAccounts(T, true);
    expect(claudePlanLimitsState("work")?.seven_day?.percent_used, text).toBe(0.3);
  }
});

test("each signed-in login's cached readings come back on restart, while a login not signed in yet starts with none", () => {
  const home = homeWith(A);
  const cacheDir = scratch();
  const state = { version: 1 as const, updated_at: "2026-03-18T11:00:00+00:00", polled_at: null, subscription_type: "max", five_hour: reading(0.2, HOUR), seven_day: null };
  for (const name of [A, "later"]) {
    const path = claudePlanLimitsPath(cacheDir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(state));
  }
  configure({ home, cacheDir, settings: settings([login("later", { dir: "later" })]) });
  expect(claudePlanLimitsState(A)).toEqual(state);
  expect(claudePlanLimitsState("later")).toBeUndefined();
});

test("when the login in use leaves the disk, the first login left takes over", () => {
  const home = homeWith(A, B);
  configure({ home });
  useClaudeAccount(B, "test");
  rmSync(join(claudeAccountsRoot(home), "b"), { recursive: true });
  rescanClaudeAccounts(T, true);
  expect(claudeLogins(T).map((entry) => [entry.account.name, entry.in_use])).toEqual([[A, true]]);
});

test("a login stays busy while anyone holds it, a hold released twice counts once, and other logins stay free", () => {
  const home = homeWith(A, B);
  configure({ home });
  const [first, second] = claudeAccounts();
  const one = holdClaudeAccount(first ?? {});
  const two = holdClaudeAccount(first ?? {});
  expect(claudeAccountBusy(first ?? {})).toBe(true);
  expect(claudeAccountBusy(second ?? {})).toBe(false);

  one();
  one();
  expect(claudeAccountBusy(first ?? {})).toBe(true);
  two();
  expect(claudeAccountBusy(first ?? {})).toBe(false);
});

test("renaming a login carries its readings, its place in use and its cache to the new name, and renaming a login that isn't there does nothing", async () => {
  const home = scratch();
  signIn(home, "x");
  const cacheDir = scratch();
  configure({ home, cacheDir });
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.25 }, "x", T);
  await until(() => existsSync(claudePlanLimitsPath(cacheDir, "x")), "the login's cache");

  renameClaudeAccount("nobody", "else");
  renameClaudeAccount("x", "work");
  expect(names()).toEqual(["work"]);
  expect(claudeAccountInUse().name).toBe("work");
  expect(claudePlanLimitsState("work")?.five_hour?.percent_used).toBe(0.25);
  const path = claudePlanLimitsPath(cacheDir, "work");
  await until(() => existsSync(path), "the renamed login's cache", 1000);
  expect(readClaudePlanLimits(path)?.five_hour?.percent_used).toBe(0.25);
});

test("the Claude config folders are the daemon's own and every login's, signed in or not", () => {
  setTestEnv("CLAUDE_CONFIG_DIR", "/daemon/claude");
  const home = homeWith(A, B);
  configure({ home, settings: settings([login("later", { dir: "later" })]) });
  const root = claudeAccountsRoot(home);
  expect(claudeConfigDirs()).toEqual(["/daemon/claude", join(root, "a"), join(root, "b"), join(root, "later")]);
});

test("the login in use is the chosen one while it is signed in, and the first signed-in login while the chosen one is not", () => {
  const home = homeWith(B, C);
  const cacheDir = scratch();
  remember(cacheDir, "aaa\n");
  configure({ home, cacheDir, settings: settings([login("aaa", { dir: "aaa" })]) });
  expect(names()).toEqual(["aaa", B, C]);
  expect(claudeAccountInUse().name).toBe(B);

  useClaudeAccount(C, "test");
  expect(claudeAccountInUse().name).toBe(C);
});

test("plan limits count as known once the daemon's own login has readings, and always while shore has logins of its own", () => {
  configure({});
  expect(claudePlanLimitsKnown()).toBe(false);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.1 }, undefined, T);
  expect(claudePlanLimitsKnown()).toBe(true);

  configure({ home: homeWith(A) });
  expect(claudePlanLimitsKnown()).toBe(true);
});

test("a login chosen takes calls at once, and is remembered as the login in use", () => {
  const home = homeWith(A, B);
  const cacheDir = scratch();
  configure({ home, cacheDir });
  expect(claudeLoginForCalls(T).name).toBe(A);
  useClaudeAccount(B, "test");
  expect(claudeLoginForCalls(T).name).toBe(B);
  expect(readFileSync(claudeAccountInUsePath(cacheDir), "utf8")).toBe(`${B}\nb\n`);
});

test("calls stay on the login in use when it is at its limit or not checked yet, while another login has room", async () => {
  setSystemTime(new Date(T));
  const home = homeWith(A, B, C);
  configure({ home, checks: { [A]: sessionFull(HOUR), [B]: roomy() } });
  await refreshClaudeAccount(A, T);
  await refreshClaudeAccount(B, T);
  expect(claudeLoginForCalls(T).name).toBe(A);
  expect(claudeLogins(T).map((entry) => [entry.account.name, entry.state, entry.in_use])).toEqual([[A, "limited", true], [B, "ok", false], [C, "unknown", false]]);
  useClaudeAccount(C, "test");
  expect(claudeLoginForCalls(T).name).toBe(C);
});

test("calls on a chosen login that isn't signed in yet are refused, saying how to sign it in, rather than moved to another", () => {
  setSystemTime(new Date(T));
  const home = homeWith(A);
  const cacheDir = scratch();
  remember(cacheDir, "later\n");
  configure({ home, cacheDir, settings: settings([login("later", { dir: "later" })]) });
  expect(() => claudeLoginForCalls(T)).toThrow('Claude login "later" is not signed in yet; sign it in with `shore provider auth login claude_agent later`');
  signIn(home, "later", "later@example.com");
  expect(claudeLoginForCalls(T + 30_000).name).toBe("later");
});

test("with nothing remembered, the first login signed in is the one in use, passing over one not signed in yet", () => {
  configure({ home: homeWith(B), settings: settings([login("aaa", { dir: "aaa" })]) });
  expect(names()).toEqual(["aaa", B]);
  expect(claudeLoginForCalls(T).name).toBe(B);
});

test("removing the login in use moves to the first other login that is signed in, and the removed login is gone at once", async () => {
  setSystemTime(new Date(T));
  const home = homeWith(A, B, C);
  configure({ home, checks: { [B]: roomy(), [C]: sessionFull(HOUR) } });
  await refreshClaudePlanLimits(0, T);
  useClaudeAccount(B, "test");
  rmSync(join(claudeAccountsRoot(home), "b"), { recursive: true });

  expect(claudeAccountRemoved(B, T + 1000)).toBe(C);
  expect(names()).toEqual([A, C]);
  expect(claudeAccountInUse().name).toBe(C);
});

test("removing a login not in use leaves the login in use as it is", () => {
  const home = homeWith(A, B);
  configure({ home });
  rmSync(join(claudeAccountsRoot(home), "b"), { recursive: true });
  expect(claudeAccountRemoved(B, T)).toBe(A);
  expect(names()).toEqual([A]);
});

test("removing the login in use when every other login is signed out moves to the first of them that is signed in at all", async () => {
  setSystemTime(new Date(T));
  const home = homeWith(A, B, C);
  configure({ home, settings: settings([login("Later", { dir: "later" })]), checks: { [B]: roomy() } });
  await refreshClaudePlanLimits(0, T);
  useClaudeAccount(B, "test");
  rmSync(join(claudeAccountsRoot(home), "b"), { recursive: true });

  expect(claudeAccountRemoved(B, T + 1000)).toBe(A);
});

test("a login found signed out shows as signed out with the command to sign it back in, and an unknown login signing out changes nothing", () => {
  configure({});
  claudeAccountSignedOut("nobody");
  expect(claudeLogins(T).map((entry) => entry.signed_out)).toEqual([false]);
  claudeAccountSignedOut("subscription");
  const [entry] = claudeLogins(T);
  expect(entry?.signed_out).toBe(true);
  expect(entry?.login_command).toBe("shore provider auth login claude_agent subscription");
});

test("switching to a login that isn't there keeps the login in use, each real switch is logged with its reason, and without a cache folder it is only remembered in memory", () => {
  const home = homeWith(A, B);
  configure({ home });
  const logged = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    for (const name of [B, B, "nobody"]) useClaudeAccount(name, "chosen by hand");
    expect(logged.mock.calls).toEqual([[`shore: Claude account ${A} → ${B}: chosen by hand`]]);
  } finally {
    logged.mockRestore();
  }
  expect(claudeAccountInUse().name).toBe(B);
});

test("without a usage check configured, refreshing leaves every login unchecked", async () => {
  configure({});
  await refreshClaudePlanLimits(0, T);
  expect(claudeLogins(T).map((entry) => entry.detail)).toEqual(["not checked yet"]);
  expect(await refreshClaudeAccount("subscription", T)).toBe("unchecked");
});

test("a refresh looks for new logins first, and never checks a login that isn't signed in yet", async () => {
  setSystemTime(new Date(T));
  const home = homeWith(A);
  const polled = configure({ home, settings: settings([login("later", { dir: "later" })]), checks: { [A]: roomy(), [B]: roomy() } });
  signIn(home, "b", B);
  await refreshClaudePlanLimits(0, T + 30_000);
  expect(polled.asked).toEqual([A, B]);
});

test("a refresh checks a login again only once its last check is older than asked, counting from the last attempt", async () => {
  const polled = configure({ checks: { subscription: roomy() } });
  await refreshClaudePlanLimits(0, T);
  await refreshClaudePlanLimits(0, T + 1);
  expect(polled.asked).toHaveLength(2);
  await refreshClaudePlanLimits(HOUR, T + 2);
  expect(polled.asked).toHaveLength(2);
  await refreshClaudePlanLimits(CLAUDE_PLAN_REPORT_REFRESH_MS, T + 1 + 59_999);
  expect(polled.asked).toHaveLength(2);
  await refreshClaudePlanLimits(CLAUDE_PLAN_REPORT_REFRESH_MS, T + 1 + 60_000);
  expect(polled.asked).toHaveLength(3);

  const unavailable = configure({ checks: { subscription: { status: "unavailable" } } });
  await refreshClaudePlanLimits(0, T);
  await refreshClaudePlanLimits(HOUR, T + 1);
  expect(unavailable.asked).toHaveLength(1);
});

test("a check started at restart counts from the cached reading's time", async () => {
  const cacheDir = scratch();
  const path = claudePlanLimitsPath(cacheDir);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify({ version: 1, updated_at: "2026-03-18T12:00:00Z", polled_at: "2026-03-18T12:00:00Z", subscription_type: "pro", five_hour: null, seven_day: null }));
  const polled = configure({ cacheDir, checks: { subscription: roomy() } });
  await refreshClaudePlanLimits(HOUR, T + 1000);
  expect(polled.asked).toEqual([]);
});

test("a refresh checks two logins at a time, holding each while its check runs", async () => {
  const home = homeWith(A, B, C);
  const asked: string[] = [];
  const answers = new Map<string, (check: ClaudePlanCheck) => void>();
  configure({
    home,
    fetch: (account) => {
      asked.push(account.name);
      if (account.name === C) return Promise.resolve(roomy());
      return new Promise((resolve) => { answers.set(account.name, resolve); });
    },
  });
  const [a, , c] = claudeAccounts();
  const refreshing = refreshClaudePlanLimits(0, T);
  expect(asked).toEqual([A, B]);
  expect(claudeAccountBusy(a ?? {})).toBe(true);
  expect(claudeAccountBusy(c ?? {})).toBe(false);

  for (const answer of answers.values()) answer(roomy());
  await refreshing;
  expect(asked).toEqual([A, B, C]);
  expect([A, B, C].map((name) => claudePlanLimitsState(name)?.subscription_type)).toEqual(["pro", "pro", "pro"]);
  expect(claudeAccounts().map((account) => claudeAccountBusy(account))).toEqual([false, false, false]);
});

test("checking one login looks for it on disk first, reports a login not signed in yet as logged out without asking, and asks afresh each time", async () => {
  setSystemTime(new Date(T));
  const home = homeWith(A);
  const answers: ClaudePlanCheck[] = [roomy(), { status: "logged_out" }];
  const asked: string[] = [];
  configure({
    home,
    settings: settings([login("later", { dir: "later" })]),
    fetch: (account) => {
      asked.push(account.name);
      return Promise.resolve(answers.shift() ?? { status: "unavailable" });
    },
  });
  signIn(home, "b", B);
  expect(await refreshClaudeAccount(B, T + 1)).toBe("ok");
  expect(await refreshClaudeAccount(B, T + 2)).toBe("logged_out");
  expect(await refreshClaudeAccount("later", T + 3)).toBe("logged_out");
  expect(await refreshClaudeAccount("nobody", T + 4)).toBe("unchecked");
  expect(asked).toEqual([B, B]);
});

test("a check that fails records why, whether it threw an error or something else, and frees the login", async () => {
  configure({ fetch: () => Promise.reject(new Error("usage endpoint down")) });
  expect(await refreshClaudeAccount("subscription", T)).toEqual({ error: "usage endpoint down" });
  expect(claudeLogins(T).map((entry) => entry.detail)).toEqual(["couldn't check: usage endpoint down"]);
  expect(claudeAccountBusy({})).toBe(false);

  configure({ fetch: async () => { await Promise.resolve(); throw "offline"; } });
  expect(await refreshClaudeAccount("subscription", T)).toEqual({ error: "offline" });
});

test("a check keeps the email it learns, and a later signed-out check doesn't forget it", async () => {
  const answers: ClaudePlanCheck[] = [ok(null, null, "me@example.com"), { status: "logged_out" }];
  configure({ fetch: () => Promise.resolve(answers.shift() ?? { status: "unavailable" }) });
  await refreshClaudeAccount("subscription", T);
  expect(claudeLogins(T).map((entry) => entry.email)).toEqual(["me@example.com"]);
  await refreshClaudeAccount("subscription", T + 1);
  expect(claudeLogins(T).map((entry) => entry.email)).toEqual(["me@example.com"]);
});

test("a rate limit seen while a check is running wins over that check's older reading for the same window", async () => {
  let answer: (check: ClaudePlanCheck) => void = () => {};
  configure({ fetch: () => new Promise((resolve) => { answer = resolve; }) });
  const checking = refreshClaudeAccount("subscription", T);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.7 }, undefined, T + 10);
  answer(ok(reading(0.2, HOUR), reading(0.3, DAY)));
  await checking;
  expect(claudePlanLimitsState()?.five_hour?.percent_used).toBe(0.7);
  expect(claudePlanLimitsState()?.seven_day?.percent_used).toBe(0.3);
});

test("rate limits are read only for the plan's windows and known logins, and only with a usable share", () => {
  configure({});
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.5 }, undefined, T);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.5 }, "nobody", T);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: Number.NaN }, undefined, T);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour" }, undefined, T);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: -0.1 }, undefined, T);
  expect(claudePlanLimitsState()).toBeUndefined();

  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0 }, undefined, T);
  expect(claudePlanLimitsState()?.five_hour).toEqual({ percent_used: 0, resets_at: null });
});

test("a refused call counts its window as fully used, whatever share it reports", () => {
  configure({});
  observeClaudeRateLimit({ status: "rejected", rateLimitType: "five_hour", utilization: 0.4 }, undefined, T);
  observeClaudeRateLimit({ status: "rejected", rateLimitType: "seven_day" }, undefined, T);
  expect(claudePlanLimitsState()?.five_hour?.percent_used).toBe(1);
  expect(claudePlanLimitsState()?.seven_day?.percent_used).toBe(1);
});

test("a rate limit on a login found signed out shows the login works again", async () => {
  configure({});
  claudeAccountSignedOut("subscription");
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.2 }, undefined, T);
  expect(await refreshClaudeAccount("subscription", T)).toBe("ok");
});

test("a rate limit seen is cached as two-space JSON that reads back the same", async () => {
  const cacheDir = scratch();
  configure({ cacheDir });
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.6, resetsAt: (T + DAY) / 1000 }, undefined, T);
  const path = claudePlanLimitsPath(cacheDir);
  await until(() => existsSync(path), "the plan limits cache");
  const state = claudePlanLimitsState();
  expect(readClaudePlanLimits(path)).toEqual(state);
  expect(readFileSync(path, "utf8")).toBe(JSON.stringify(state, null, 2));
});

test("without a cache folder, readings stay in memory and nothing complains", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    configure({ checks: { subscription: roomy() } });
    observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.2 }, undefined, T);
    await refreshClaudeAccount("subscription", T);
    expect(claudePlanLimitsState()?.seven_day?.percent_used).toBe(0.1);
    expect(warned).not.toHaveBeenCalled();
  } finally {
    warned.mockRestore();
  }
});

test("a plan instant is read from epoch seconds or a date string, and anything else is no instant", () => {
  expect(claudePlanInstant(T / 1000)).toBe("2026-03-18T12:00:00+00:00");
  expect(claudePlanInstant("2026-03-18T13:30:00Z")).toBe("2026-03-18T13:30:00+00:00");
  expect(claudePlanInstant(Number.POSITIVE_INFINITY)).toBeNull();
  expect(claudePlanInstant("soon")).toBeNull();
  expect(claudePlanInstant(undefined)).toBeNull();
  expect(claudePlanInstant(["2026-03-18T13:30:00Z"])).toBeNull();
});

const CACHED = {
  version: 1,
  updated_at: "2026-03-18T12:00:00Z",
  polled_at: null,
  subscription_type: null,
  five_hour: null,
  seven_day: { percent_used: 0, resets_at: null },
};

function cacheReading(body: string): { state: unknown; warnings: string[] } {
  const path = join(scratch(), "plan_limits.json");
  writeFileSync(path, body);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const state = readClaudePlanLimits(path);
    return { state, warnings: warned.mock.calls.map((args) => String(args[0])) };
  } finally {
    warned.mockRestore();
  }
}

test("a well-formed plan limits cache reads back as it was, without a warning", () => {
  expect(cacheReading(JSON.stringify(CACHED))).toEqual({ state: CACHED, warnings: [] });
  const full = {
    ...CACHED,
    polled_at: "2026-03-18T11:00:00Z",
    subscription_type: "max",
    five_hour: { percent_used: 0.5, resets_at: "2026-03-18T15:00:00Z" },
  };
  expect(cacheReading(JSON.stringify(full))).toEqual({ state: full, warnings: [] });
});

test("a plan limits cache that is malformed in any part is treated as missing, with a warning", () => {
  const { five_hour: _five, ...noFiveHour } = CACHED;
  const bodies = [
    "not json",
    "null",
    "[]",
    JSON.stringify({ ...CACHED, version: 2 }),
    JSON.stringify({ ...CACHED, updated_at: "yesterday" }),
    JSON.stringify({ ...CACHED, updated_at: 5 }),
    JSON.stringify({ ...CACHED, polled_at: "later" }),
    JSON.stringify({ ...CACHED, subscription_type: 5 }),
    JSON.stringify(noFiveHour),
    JSON.stringify({ ...CACHED, five_hour: "high" }),
    JSON.stringify({ ...CACHED, five_hour: { percent_used: -0.5, resets_at: null } }),
    JSON.stringify({ ...CACHED, five_hour: { percent_used: "0.5", resets_at: null } }),
    JSON.stringify({ ...CACHED, five_hour: { percent_used: 0.5, resets_at: null } }).replace("0.5", "1e999"),
    JSON.stringify({ ...CACHED, seven_day: { percent_used: 0.1, resets_at: "soon" } }),
    JSON.stringify({ ...CACHED, five_hour: { percent_used: 0.1, resets_at: null }, seven_day: "low" }),
  ];
  for (const body of bodies) {
    const { state, warnings } = cacheReading(body);
    expect([body, state]).toEqual([body, undefined]);
    expect(warnings.some((warning) => warning.startsWith("Claude plan limits cache failed to parse"))).toBe(true);
  }
});

const BLOCKING: UsageConfig = {
  timezone: "utc",
  plan_limits: {
    five_hour: { warn_fractions: [0.5], limit_fraction: 0.9, limit_action: "block" },
    seven_day: { warn_fractions: [0.8, 0.95], limit_fraction: 1, limit_action: "block" },
  },
};

test("the plan limits report for the only login shows each window's standing against its policy", async () => {
  configure({ checks: { subscription: ok(reading(0.5, HOUR), reading(1, 2 * DAY)) } });
  await refreshClaudePlanLimits(0, T);
  expect(claudePlanLimitsReport(undefined, T)).toEqual({
    updated_at: "2026-03-18T12:00:00+00:00",
    subscription_type: "pro",
    windows: [
      { window: "five_hour", percent_used: 0.5, resets_at: "2026-03-18T13:00:00.000Z", status: "ok", warning_thresholds: [0.8, 0.95], crossed_warn_at: [], limit_at: 1, action: "pause_background", over_limit: false },
      { window: "seven_day", percent_used: 1, resets_at: "2026-03-20T12:00:00.000Z", status: "over_limit", warning_thresholds: [0.8, 0.95], crossed_warn_at: [0.8, 0.95], limit_at: 1, action: "pause_background", over_limit: true },
    ],
  });
  expect(claudePlanLimitsReport(undefined, T + HOUR)?.windows[0]).toMatchObject({ window: "five_hour", percent_used: 0, resets_at: null, status: "ok" });
});

test("the only login's report needs at least one window with a reading", async () => {
  configure({ checks: { subscription: ok(null, null) } });
  await refreshClaudePlanLimits(0, T);
  expect(claudePlanLimitsReport(undefined, T)).toBeUndefined();

  configure({ checks: { subscription: ok(reading(0.3, null), null) } });
  await refreshClaudePlanLimits(0, T);
  expect(claudePlanLimitsReport(undefined, T)?.windows.map((limit) => [limit.window, limit.percent_used])).toEqual([["five_hour", 0.3]]);
});

test("with several logins, the report shows the login in use and names it, and has nothing to show until that login is read", async () => {
  const home = homeWith(A, B);
  configure({ home, checks: { [A]: roomy(), [B]: ok(reading(0.5, HOUR), null) } });
  await refreshClaudeAccount(B, T);
  expect(claudePlanLimitsReport(undefined, T)).toBeUndefined();
  await refreshClaudeAccount(A, T);
  expect(claudePlanLimitsReport(undefined, T)).toMatchObject({ account: A, windows: [{ window: "five_hour", percent_used: 0 }, { window: "seven_day", percent_used: 0.1 }] });
  useClaudeAccount(B, "test");
  expect(claudePlanLimitsReport(undefined, T)).toMatchObject({ account: B, windows: [{ window: "five_hour", percent_used: 0.5 }] });
});

test("the login list marks the login in use, and takes in logins added on disk at once", () => {
  setSystemTime(new Date(T));
  const home = homeWith(A, B);
  configure({ home });
  useClaudeAccount(B, "test");
  signIn(home, "c", C);
  expect(claudeLogins(T + 1).map((entry) => [entry.account.name, entry.in_use])).toEqual([[A, false], [B, true], [C, false]]);
});

test("the login list shows each window that has a reading, and one past its reset as unused", () => {
  configure({});
  expect(claudeLogins(T)[0]?.windows).toEqual([]);
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: (T + HOUR) / 1000 }, undefined, T);
  expect(claudeLogins(T)[0]?.windows).toEqual([{ window: "five_hour", label: "session", percent_used: 0.5, resets_at: "2026-03-18T13:00:00+00:00" }]);
  expect(claudeLogins(T + HOUR)[0]?.windows).toEqual([{ window: "five_hour", label: "session", percent_used: 0, resets_at: null }]);
});

function claudeCall(context: Partial<NonNullable<SidecarRequest["context"]>> | undefined, sdk: SidecarRequest["sdk"] = "claude_agent"): SidecarRequest {
  return {
    sdk, model: "claude-opus-5-5", api_key: "", max_tokens: 1, reasoning_replay: "all", messages: [],
    ...(context === undefined ? {} : { context: { character: "ada", call_type: "message", thinking_enabled: false, usage: BLOCKING, ...context } }),
  };
}

test("a Claude call over a plan limit that blocks is refused, naming the limit and when it resets", async () => {
  configure({ checks: { subscription: ok(reading(0.2, HOUR), reading(1, DAY)) } });
  await refreshClaudePlanLimits(0, T);
  expect(claudePlanBlockFor(claudeCall({}), T)).toEqual({
    budget_name: "Claude weekly limit",
    scope: "plan",
    reset_at: "2026-03-19T12:00:00.000Z",
    message: 'Shore plan limit "Claude weekly limit" is at 100% (limit 100%, Claude calls blocked); resets at 2026-03-19T12:00:00.000Z',
    summary: "Claude weekly limit is at 100% (limit 100%, Claude calls blocked); resets 2026-03-19 12:00 PM",
  });
  expect(claudePlanBlockFor(claudeCall(undefined), T)).toBeUndefined();
  expect(claudePlanBlockFor(claudeCall({}, "anthropic"), T)).toBeUndefined();
  expect(claudePlanBlockFor(claudeCall({ usage: { ...BLOCKING, plan_limits: { five_hour: { warn_fractions: [], limit_fraction: 0.1, limit_action: "block" }, seven_day: { warn_fractions: [], limit_fraction: 1, limit_action: "warn" } } } }), T)?.budget_name).toBe("Claude 5-hour limit");
  expect(claudePlanBlockFor(claudeCall({ usage: { ...BLOCKING, plan_limits: { five_hour: { warn_fractions: [], limit_fraction: 0.9, limit_action: "block" }, seven_day: { warn_fractions: [], limit_fraction: 1, limit_action: "warn" } } } }), T)).toBeUndefined();
});

test("with nothing set, a full window stops wakes and pings, while messages and the handovers a user waits for go on", async () => {
  configure({ checks: { subscription: sessionFull(HOUR) } });
  await refreshClaudePlanLimits(0, T);
  const stoppedBy = (context: { call_type: string; foreground?: boolean }) => claudePlanBlockFor(claudeCall({ usage: { timezone: "utc" }, ...context }), T)?.budget_name;
  expect(["wake", "wake_tool_loop", "keepalive"].map((call_type) => stoppedBy({ call_type }))).toEqual(["Claude 5-hour limit", "Claude 5-hour limit", "Claude 5-hour limit"]);
  expect([stoppedBy({ call_type: "message" }), stoppedBy({ call_type: "tool_loop" }), stoppedBy({ call_type: "compaction", foreground: true })]).toEqual([undefined, undefined, undefined]);
});

test("a plan limit with no reset time blocks without saying when it resets, and with several logins it names the login", async () => {
  const home = homeWith(A);
  configure({ home, checks: { [A]: ok(reading(0.95, null), null) } });
  await refreshClaudePlanLimits(0, T);
  expect(claudePlanBlockFor(claudeCall({ api_key_name: A }), T)).toEqual({
    budget_name: `Claude 5-hour limit (${A})`,
    scope: "plan",
    message: `Shore plan limit "Claude 5-hour limit (${A})" is at 95% (limit 90%, Claude calls blocked)`,
    summary: `Claude 5-hour limit (${A}) is at 95% (limit 90%, Claude calls blocked)`,
  });
  expect(claudePlanBlockFor(claudeCall({ api_key_name: "nobody" }), T)?.budget_name).toBe(`Claude 5-hour limit (${A})`);
});

function warningLedger(): Ledger {
  const ledger = Ledger.create(":memory:");
  ledgers.push(ledger);
  return ledger;
}

function warnedWindows(ledger: Ledger): unknown[] {
  return ledger.database.query("SELECT budget_name, period_start FROM usage_budget_warnings ORDER BY budget_name, threshold").all();
}

test("plan limit warnings fire once per threshold per window, the limit itself included once over it, and only for windows with a reset time", async () => {
  const ledger = warningLedger();
  expect(newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" })).toEqual([]);

  const resets = "2026-03-18T13:00:29.500Z";
  configure({ checks: { subscription: ok({ percent_used: 0.85, resets_at: resets }, reading(1, null)) } });
  await refreshClaudePlanLimits(0, T);
  expect(newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" })).toEqual([{
    window: "five_hour",
    limit: "Claude 5-hour limit",
    message: "Claude 5-hour limit is at 85%; resets at 2026-03-18 01:00 PM.",
    percent_used: 0.85,
    crossed_warn_at: [0.8],
    limit_at: 1,
    over_limit: false,
    resets_at: resets,
    resets_at_display: "2026-03-18 01:00 PM",
  }]);
  expect(warnedWindows(ledger)).toEqual([{ budget_name: "Claude 5-hour limit", period_start: "2026-03-18T13:00:00+00:00" }]);
  expect(newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" })).toEqual([]);

  configure({ checks: { subscription: ok({ percent_used: 1, resets_at: "2026-03-18T13:00:10Z" }, null) } });
  await refreshClaudePlanLimits(0, T);
  const over = newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" });
  expect(over.map((event) => [event.message, event.crossed_warn_at])).toEqual([
    ["Claude 5-hour limit is at 100% (limit 100%, background work paused); resets at 2026-03-18 01:00 PM.", [0.95, 1]],
  ]);
  expect(newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" })).toEqual([]);
});

test("with several logins, plan limit warnings name the login in use", async () => {
  const ledger = warningLedger();
  const home = homeWith(A);
  configure({ home, checks: { [A]: ok(reading(0.9, HOUR), null) } });
  await refreshClaudePlanLimits(0, T);
  expect(newlyCrossedPlanLimitWarnings(ledger.database, undefined, T, { localZone: "UTC" }).map((event) => event.limit)).toEqual([`Claude 5-hour limit (${A})`]);
});
