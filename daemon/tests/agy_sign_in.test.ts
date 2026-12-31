import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  cancelSignIn, finishSignIn, listProviderStatuses, providerDetail, refreshedProviderDetail, removeCredential, selectCredential, startSignIn, testCredential, updateCredential, type ProviderAdminContext,
} from "../src/commands/provider_admin.ts";
import { loadConfig } from "../src/config/loader.ts";
import { configureAgyAccount, refreshAgyAccounts } from "../src/llm/agy_account.ts";
import { configureCredentialStanding } from "../src/llm/credential_standing.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import type { AgyConnectionDeps } from "../src/llm/providers/agy_connection.ts";
import type { AgyOutput } from "../src/llm/providers/agy_profile.ts";
import { AGY_SIGNED_OUT } from "../src/llm/providers/agy_usage.ts";
import { configureSecretStore } from "../src/llm/secret_store.ts";
import { closeSignIns } from "../src/llm/sign_in.ts";
import { required } from "../src/util/required.ts";
import { AGY_SIGN_IN_LINK, AGY_TOKEN, agyTokenIn, IN_THE_KEYRING, signAgyIn, standInAgy, usageLeft, type StandInAgy } from "./support/agy_logins.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const NOW = Date.parse("2026-12-21T09:00:00Z");

interface World {
  ctx: ProviderAdminContext;
  agy: StandInAgy;
  configPath: string;
  folders: () => string[];
}

const opened: StandInAgy[] = [];

afterEach(() => {
  closeSignIns();
  configureAgyAccount();
  for (const { connection } of opened.splice(0)) connection.close();
});

afterAll(() => {
  configureSecretStore(undefined);
  configureCredentialStanding(undefined);
});

async function world(email?: string, deps: Partial<AgyConnectionDeps> = {}): Promise<World> {
  const root = await mkdtemp(testTmp("shore-agy-sign-in-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(configPath, "[providers.agy]\n");
  const env = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data-home"), XDG_CACHE_HOME: join(root, "cache-home"), XDG_RUNTIME_DIR: join(root, "run-home") };
  const config = loadConfig(configPath, { env, onWarn: () => {} });
  await mkdir(config.dirs.data, { recursive: true });
  configureSecretStore(config.dirs.data);
  configureCredentialStanding(config.dirs.cache);
  const agy = standInAgy(join(root, "agy"), {}, deps);
  opened.push(agy);
  if (email !== undefined) signAgyIn(agy.home, email);
  const provider = new AgyProvider({ connection: agy.connection });
  configureAgyAccount((login) => provider.agyAccount(login), provider.agyLogins);
  const runtime = { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} };
  return {
    ctx: { config: { config, configPath, characterName: undefined, activeModel: undefined, env, runtime }, now: () => NOW },
    agy, configPath,
    folders: () => (existsSync(join(root, "agy", "accounts")) ? readdirSync(join(root, "agy", "accounts")).toSorted() : []),
  };
}

async function signIn({ ctx }: World, code: string, args?: { add?: boolean; credential?: string }): Promise<string> {
  const { credential } = await startSignIn(ctx, { provider: "agy", ...(args ?? { add: true }) });
  return (await finishSignIn(ctx, { provider: "agy", credential, code })).message;
}

function rows({ ctx }: World): string[] {
  return providerDetail(ctx, { provider: "agy" }).credentials.map(({ name, kind, standing, in_use, next, checking }) => [name, kind, standing, ...(in_use ? ["in use"] : []), ...(next === true ? ["next"] : []), ...(checking === true ? ["checking"] : [])].join(" "));
}

test("the first account signed in is a login called after its address and in use at once, and nothing about it is written to the config", async () => {
  const w = await world();
  expect(rows(w)).toStrictEqual(["google none not_checked in use"]);
  const started = await startSignIn(w.ctx, { provider: "agy" });
  expect(started).toStrictEqual({
    provider: "agy", credential: "google", url: AGY_SIGN_IN_LINK, expires_at: "2026-12-21T09:15:00+00:00",
    message: "Open this URL, sign in to the Google account for agy, and paste the authorization code or callback URL",
  });
  expect([(await startSignIn(w.ctx, { provider: "agy", credential: " Google " })).credential, w.agy.signIns.length]).toStrictEqual(["google", 1]);
  const done = await finishSignIn(w.ctx, { provider: "agy", credential: " google ", code: " 4/ada@example.com \n" });
  expect([done.message, done.file, w.agy.signIns[0]?.login.wrote, w.folders()]).toStrictEqual(['Signed in "ada@example.com"', w.configPath, ["4/ada@example.com"], ["login-1"]]);
  expect(done.provider.credentials).toStrictEqual([{
    name: "ada@example.com", kind: "login", enabled: true, standing: "works", detail: null, hint: "ada@example.com", env: null, checked_at: "2026-12-21T09:00:00+00:00",
    pinned: false, in_use: true, warn_on_fallback: false, limit: null, usage: null,
    windows: [{ window: "agy Gemini Models weekly limit", label: "Gemini Models weekly limit", percent_used: 0.23, resets_at: "2026-12-28T04:39:11Z" }],
  }]);
  expect(await readFile(w.configPath, "utf8")).toBe("[providers.agy]\n");
});

test("each limit of a login goes by the name it has in Shore's warnings, and one that Shore doesn't follow by its own", async () => {
  const w = await world("ada@example.com");
  w.agy.usage.set("ada@example.com", { code: 0, out: "Gemini Models\tFive Hour Limit Remaining\t90%\t\nGemini Models\tDaily Limit Remaining\t80%\t\n", err: "" });
  await testCredential(w.ctx, { provider: "agy", credential: "ada@example.com" });
  expect(providerDetail(w.ctx, { provider: "agy" }).credentials[0]?.windows.map(({ window, label }) => [window, label])).toStrictEqual([
    ["agy Gemini Models 5-hour limit", "Gemini Models five hour limit"], ["Gemini Models daily limit", "Gemini Models daily limit"],
  ]);
});

test("another account is added beside the one in use, under a name of its own when given one, and agy uses it once it is picked", async () => {
  const w = await world("ada@example.com");
  w.agy.usage.set("bea@example.com", usageLeft(0));
  expect((await startSignIn(w.ctx, { provider: "agy", add: true })).credential).toBe("login-2");
  expect((await startSignIn(w.ctx, { provider: "agy", add: true })).credential).toBe("login-3");
  cancelSignIn(w.ctx, { provider: "agy", credential: "login-2" });
  cancelSignIn(w.ctx, { provider: "agy", credential: "login-3" });
  expect(await signIn(w, "4/bea@example.com", { add: true, credential: " work " })).toBe('Signed in "work"; agy still uses "ada@example.com"');
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked in use", "work login over_quota"]);
  expect(await signIn(w, "4/cy@example.com")).toBe('Signed in "cy@example.com"; agy still uses "ada@example.com"');
  w.agy.read.length = 0;
  const picked = selectCredential(w.ctx, { provider: "agy", credential: "BEA@example.com" });
  expect([picked.message, picked.file]).toStrictEqual(['agy now uses "work"', w.configPath]);
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked", "work login over_quota in use checking", "cy@example.com login works"]);
  await refreshAgyAccounts(60_000, 60_000, NOW);
  expect([w.agy.read, rows(w)]).toStrictEqual([
    ["bea@example.com", "ada@example.com"], ["ada@example.com login works", "work login over_quota in use", "cy@example.com login works"],
  ]);
  await w.agy.connection.session({ systemPrompt: "x" });
  expect(w.agy.startedAs).toStrictEqual(["bea@example.com"]);
  expect(await readFile(w.configPath, "utf8")).toBe("[providers.agy]\n");
});

test("a new login is refused when its name can't be one or is taken, and when its account is there already", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com", { add: true, credential: "work" });
  const named = async (credential: string) => await outcomeOf(startSignIn(w.ctx, { provider: "agy", add: true, credential }));
  expect(await named("two words")).toThrow('Invalid login name "two words": must start with a letter or digit and contain only letters, digits, ., _, @, + and -');
  expect(await named("WORK")).toThrow('agy already has a login named "work" (bea@example.com); choose another name');
  expect(await named("bea@example.com")).toThrow('agy already has a login named "work" (bea@example.com); choose another name');
  expect(await named("ada@example.com")).toThrow('agy already has a login named "ada@example.com"; choose another name');
  expect(w.agy.signIns).toHaveLength(1);
  expect(await outcomeOf(signIn(w, "4/BEA@example.com", { add: true, credential: "home" }))).toThrow(
    'Account BEA@example.com is already configured as "work"; no login added. Sign in with a different Google account (use a private browser window if auto-signed in).',
  );
  expect([rows(w).length, w.folders()]).toStrictEqual([2, ["login-2"]]);
});

test("a code agy refuses, one that isn't one, and one that comes too late change nothing and say what to do", async () => {
  const w = await world();
  const { credential } = await startSignIn(w.ctx, { provider: "agy" });
  const finish = async (code: string) => await outcomeOf(finishSignIn(w.ctx, { provider: "agy", credential, code }));
  for (const bad of ["  ", "two words", "4/abc\nmore"]) expect(await finish(bad)).toThrow("Invalid input: paste the authorization code or full callback URL on a single line.");
  expect(w.agy.signIns[0]?.login.wrote).toStrictEqual([]);
  expect(await finish("4/wrong")).toThrow("agy rejected the authorization code (login failed: invalid_grant); no changes made. Codes are single-use and expire quickly; start sign-in again.");
  expect([rows(w), w.folders()]).toStrictEqual([["google none not_checked in use"], []]);
  expect(await finish("4/ada@example.com")).toThrow("No pending sign-in for agy; it may have timed out. Run `shore provider auth login agy` to start again.");
});

test("a sign-in called off ends agy's and leaves nothing behind", async () => {
  const w = await world();
  const { credential } = await startSignIn(w.ctx, { provider: "agy" });
  expect(w.folders()).toHaveLength(1);
  expect(cancelSignIn(w.ctx, { provider: "agy", credential: ` ${credential}` })).toStrictEqual({ provider: "agy", credential: " google", message: "Cancelled sign-in for agy; no changes made" });
  expect([w.agy.signIns[0]?.login.kills, w.folders()]).toStrictEqual([1, []]);
  expect(cancelSignIn(w.ctx, { provider: "agy", credential })).toStrictEqual({ provider: "agy", credential, message: "No pending sign-in for agy" });
});

test("a login is signed in again by its name or address, or the one in use when none is named, and only with the account it is", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com", { add: true, credential: "work" });
  const again = async (credential?: string) => {
    const started = await startSignIn(w.ctx, { provider: "agy", ...(credential === undefined ? {} : { credential }) });
    cancelSignIn(w.ctx, started);
    return [started.credential, started.message];
  };
  const asking = (account: string) => `Open this URL, sign in to ${account}, and paste the authorization code or callback URL`;
  expect([await again(), await again("bea@example.com"), await again("Work")]).toStrictEqual([
    ["ada@example.com", asking("ada@example.com")], ["work", asking("bea@example.com")], ["work", asking("bea@example.com")],
  ]);
  expect(await outcomeOf(startSignIn(w.ctx, { provider: "agy", credential: "old one" }))).toThrow('agy has no login named "old one"; add it with `shore provider auth add agy \'old one\'`');
  expect(await outcomeOf(startSignIn(w.ctx, { provider: "agy", credential: "google" }))).toThrow('agy has no login named "google"; add it with `shore provider auth add agy google`');

  expect(await outcomeOf(signIn(w, "4/cy@example.com", { credential: "work" }))).toThrow(
    'Signed in to cy@example.com, but "work" is bea@example.com; no changes made. Choose bea@example.com on Google\'s page, or add cy@example.com as another login',
  );
  expect(agyTokenIn(w.agy.connection.accounts.homeOf("login-2"))).toBe("bea@example.com");
  expect(await signIn(w, "4/BEA@example.com", { credential: "work" })).toBe('Signed in "work"; agy still uses "ada@example.com"');
  expect(await signIn(w, "4/nameless", { credential: "work" })).toBe('Signed in "work"; agy still uses "ada@example.com"');
  expect(await signIn(w, "4/ada@example.com", {})).toBe('Signed in "ada@example.com"');
  expect([rows(w), w.folders()]).toStrictEqual([["ada@example.com login works in use", "work login works"], ["login-1", "login-2"]]);
});

test("a login agy didn't give an address for is asked for by its name, and takes the address of the next sign-in", async () => {
  const w = await world();
  expect(await signIn(w, "4/nameless")).toBe('Signed in "google"');
  const started = await startSignIn(w.ctx, { provider: "agy" });
  expect([started.credential, started.message]).toStrictEqual(["google", 'Open this URL, sign in to the Google account of "google", and paste the authorization code or callback URL']);
  await finishSignIn(w.ctx, { provider: "agy", credential: "google", code: "4/ada@example.com" });
  expect(providerDetail(w.ctx, { provider: "agy" }).credentials.map(({ name, hint }) => [name, hint])).toStrictEqual([["google", "ada@example.com"]]);
});

test("adding an account whose login is signed out signs that login in again, under the name it has", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com", { add: true, credential: "work" });
  rmSync(join(w.agy.connection.accounts.homeOf("login-2"), AGY_TOKEN));
  const signedOut = providerDetail(w.ctx, { provider: "agy" }).credentials[1];
  expect([signedOut?.standing, signedOut?.detail, signedOut?.login_command, signedOut?.windows]).toStrictEqual(["signed_out", AGY_SIGNED_OUT, "shore provider auth login agy work", []]);
  expect(await signIn(w, "4/bea@example.com", { add: true, credential: "again" })).toBe('Signed in "work"; agy still uses "ada@example.com"');
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked in use", "work login works"]);
});

test("when the login in use is signed out, the one that has just signed in is used instead", async () => {
  const w = await world("ada@example.com");
  w.agy.usage.set("ada@example.com", { code: 1, out: "", err: "Please sign in" });
  await testCredential(w.ctx, { provider: "agy", credential: "ada@example.com" });
  expect(await signIn(w, "4/bea@example.com")).toBe('Signed in "bea@example.com"');
  expect(rows(w)).toStrictEqual(["ada@example.com login signed_out", "bea@example.com login works in use"]);
  await w.agy.connection.session({ systemPrompt: "x" });
  expect(w.agy.startedAs).toStrictEqual(["bea@example.com"]);
});

test("a sign-in agy keeps in the system's keyring leaves no login to list, says it holds one account, and has agy started afresh", async () => {
  let account = { code: 1, out: "", err: "Please sign in" };
  const w = await world(undefined, { read: () => Promise.resolve(account) });
  const { client } = await w.agy.connection.session({ systemPrompt: "x" });
  const { credential } = await startSignIn(w.ctx, { provider: "agy" });
  account = usageLeft(50);
  const done = await finishSignIn(w.ctx, { provider: "agy", credential, code: IN_THE_KEYRING });
  expect(done.message).toBe("Signed agy in to Google; agy keeps its sign-in in this computer's keyring, which holds one account at a time");
  expect([rows(w), w.folders()]).toStrictEqual([["google none works in use"], []]);
  expect((await client.finished).exit.code).toBe(143);
  expect(await testCredential(w.ctx, { provider: "agy", credential: "google" })).toStrictEqual({ provider: "agy", credential: "google", ok: true, standing: "works", detail: "signed in", model_count: null });
});

test("a sign-in Shore can't confirm is kept and says why, and one past its limit is signed in all the same", async () => {
  const w = await world();
  w.agy.usage.set("ada@example.com", { code: 2, out: "", err: "quota service unavailable" });
  expect(await signIn(w, "4/ada@example.com")).toBe("agy accepted the code, but Shore could not verify the sign-in: `agy usage` failed: quota service unavailable");
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked in use"]);
  w.agy.usage.set("ada@example.com", usageLeft(0));
  expect(await signIn(w, "4/ada@example.com", {})).toBe('Signed in "ada@example.com"');
  configureAgyAccount(undefined, w.agy.connection);
  expect(await signIn(w, "4/ada@example.com", {})).toBe("agy accepted the code, but Shore could not verify the sign-in: failed to read agy account");
});

test("a sign-in that can't be started says why", async () => {
  const w = await world(undefined, { agy: { installed: () => Promise.resolve(undefined), executable: () => Promise.reject(new Error("no agy to run")), updated: () => Promise.resolve(undefined) } });
  expect(await outcomeOf(startSignIn(w.ctx, { provider: "agy" }))).toThrow("Failed to start sign-in: no agy to run");
  configureAgyAccount();
  expect(await outcomeOf(startSignIn(w.ctx, { provider: "agy" }))).toThrow("Failed to start sign-in: this daemon has no agy to sign in");
});

test("a pick says when it waits for replies in progress, and is refused for nothing, a login that isn't there and one that is signed out", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com", { add: true, credential: "work" });
  const pick = (credential: string | null) => selectCredential(w.ctx, { provider: "agy", credential });
  expect(() => pick(null)).toThrow("agy uses the login you choose; specify one with `shore provider auth use agy <name>`");
  expect(() => pick("home")).toThrow('agy has no login named "home" (available: ada@example.com, work)');
  w.agy.connection.begin();
  expect(pick("work").message).toBe('agy switches to "work" when the reply in progress has finished');
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked in use", "work login works next checking"]);
  w.agy.connection.begin();
  expect(pick("work").message).toBe('agy switches to "work" when the 2 replies in progress have finished');
  expect(pick("ada@example.com").message).toBe('agy now uses "ada@example.com"');
  w.agy.connection.over();
  w.agy.connection.over();
  await refreshAgyAccounts(0, 0, NOW);
  expect(rows(w)).toStrictEqual(["ada@example.com login works in use", "work login works"]);
  rmSync(join(w.agy.connection.accounts.homeOf("login-2"), AGY_TOKEN));
  expect(() => pick("work")).toThrow('"work" is signed out; sign in first with `shore provider auth login agy work`');
});

test("a login is renamed, and nothing else about it can be changed", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com");
  const change = async (credential: string, args: object) => (await updateCredential(w.ctx, { provider: "agy", credential, ...args })).message;
  expect(await change("bea@example.com", { rename: " work " })).toBe('agy login "bea@example.com": renamed to "work"');
  expect(await change("work", { rename: "bea@example.com" })).toBe('agy login "work": renamed to "bea@example.com"');
  expect(await outcomeOf(change("bea@example.com", { rename: "ada@example.com" }))).toThrow('agy already has a login named "ada@example.com"; choose another name');
  expect(await outcomeOf(change("bea@example.com", { rename: "" }))).toThrow('Invalid login name ""');
  const refusal = 'Logins of agy can be renamed, and have nothing else to change; to sign "ada@example.com" in again, use `shore provider auth login agy ada@example.com`';
  for (const args of [{}, { enabled: false }, { secret: "sk-made-up" }, { warn_on_fallback: true }, { rename: "home", enabled: true }]) expect(await outcomeOf(change("ada@example.com", args)), JSON.stringify(args)).toThrow(refusal);
  expect(rows(w).map((row) => row.split(" ")[0])).toStrictEqual(["ada@example.com", "bea@example.com"]);
});

test("a login is removed with its sign-in, and when it was in use the next one that is signed in takes over, or nobody", async () => {
  const w = await world("ada@example.com");
  for (const email of ["bea@example.com", "cy@example.com", "dee@example.com"]) await signIn(w, `4/${email}`);
  const remove = async (credential: string) => (await removeCredential(w.ctx, { provider: "agy", credential })).message;
  await startSignIn(w.ctx, { provider: "agy", credential: "dee@example.com" });
  expect(await remove("dee@example.com")).toBe('Removed agy login "dee@example.com" (credentials deleted)');
  expect(cancelSignIn(w.ctx, { provider: "agy", credential: "dee@example.com" }).message).toBe("No pending sign-in for agy");
  rmSync(join(w.agy.connection.accounts.homeOf("login-2"), AGY_TOKEN));
  w.agy.connection.begin();
  w.agy.connection.begin();
  expect(await outcomeOf(remove("ada@example.com"))).toThrow('"ada@example.com" is in use; remove it when the 2 replies in progress have finished');
  w.agy.connection.over();
  expect(await outcomeOf(remove("ada@example.com"))).toThrow('"ada@example.com" is in use; remove it when the reply in progress has finished');
  expect(await remove("bea@example.com")).toBe('Removed agy login "bea@example.com" (credentials deleted)');
  w.agy.connection.over();
  expect(await remove("ada@example.com")).toBe('Removed agy login "ada@example.com" (credentials deleted); active login switched to "cy@example.com"');
  expect([rows(w), w.folders()]).toStrictEqual([["cy@example.com login works in use"], ["login-3"]]);
  expect(await remove("cy@example.com")).toBe('Removed agy login "cy@example.com" (credentials deleted)');
  expect([rows(w), w.folders()]).toStrictEqual([["google none not_checked in use"], []]);
  const nobody = "Nobody is signed in to agy yet; sign in with `shore provider auth login agy`";
  expect(await outcomeOf(remove("google"))).toThrow(nobody);
  expect(await outcomeOf(updateCredential(w.ctx, { provider: "agy", credential: "google", rename: "work" }))).toThrow(nobody);
  expect(() => selectCredential(w.ctx, { provider: "agy", credential: "google" })).toThrow(nobody);
});

test("removing the login in use passes over one that Google wants signed in again, unless there is no other", async () => {
  const w = await world("ada@example.com");
  for (const email of ["bea@example.com", "cy@example.com"]) await signIn(w, `4/${email}`);
  w.agy.usage.set("bea@example.com", { code: 1, out: "", err: "Please sign in" });
  await testCredential(w.ctx, { provider: "agy", credential: "bea@example.com" });
  const remove = async (credential: string) => (await removeCredential(w.ctx, { provider: "agy", credential })).message;
  expect(await remove("ada@example.com")).toBe('Removed agy login "ada@example.com" (credentials deleted); active login switched to "cy@example.com"');
  expect(rows(w)).toStrictEqual(["bea@example.com login signed_out", "cy@example.com login works in use"]);
  expect(await remove("cy@example.com")).toBe('Removed agy login "cy@example.com" (credentials deleted); active login switched to "bea@example.com"');
  expect(rows(w)).toStrictEqual(["bea@example.com login signed_out in use"]);
});

test("with no login left that is signed in, a removal leaves nobody in use, and signing in again without a name means the first", async () => {
  const w = await world("ada@example.com");
  for (const email of ["bea@example.com", "cy@example.com"]) await signIn(w, `4/${email}`);
  for (const id of ["login-2", "login-3"]) rmSync(join(w.agy.connection.accounts.homeOf(id), AGY_TOKEN));
  expect((await removeCredential(w.ctx, { provider: "agy", credential: "ada@example.com" })).message).toBe('Removed agy login "ada@example.com" (credentials deleted)');
  expect(rows(w)).toStrictEqual(["bea@example.com login signed_out", "cy@example.com login signed_out"]);
  expect(await signIn(w, "4/bea@example.com", {})).toBe('Signed in "bea@example.com"');
  expect(rows(w)).toStrictEqual(["bea@example.com login works in use", "cy@example.com login signed_out"]);
});

test("a reading of the old sign-in that is still under way says nothing about the new one", async () => {
  const gates: PromiseWithResolvers<AgyOutput>[] = [];
  const w = await world("ada@example.com", {
    read: () => {
      const gate = Promise.withResolvers<AgyOutput>();
      gates.push(gate);
      return gate.promise;
    },
  });
  listProviderStatuses(w.ctx);
  await until(() => gates.length === 1, "the first reading");
  const signing = signIn(w, "4/ada@example.com", {});
  gates[0]?.resolve({ code: 1, out: "", err: "Please sign in" });
  await until(() => gates.length === 2, "the reading of the new sign-in");
  gates[1]?.resolve(usageLeft(40));
  expect(await signing).toBe('Signed in "ada@example.com"');
  expect(rows(w)).toStrictEqual(["ada@example.com login works in use"]);
});

test("a removed login's reading is forgotten, so a new one in its place starts unread", async () => {
  const w = await world("ada@example.com");
  await signIn(w, "4/bea@example.com");
  await removeCredential(w.ctx, { provider: "agy", credential: "bea@example.com" });
  const { staging, submit } = await w.agy.connection.signIn();
  await submit("4/cy@example.com");
  await w.agy.connection.add(staging);
  expect(rows(w)).toStrictEqual(["ada@example.com login not_checked in use", "cy@example.com login not_checked"]);
});

test("the list of providers has every login read behind the answer and marks the ones being read, and one provider's page waits for them", async () => {
  const w = await world("ada@example.com");
  const { staging, submit } = await w.agy.connection.signIn();
  await submit("4/bea@example.com");
  await w.agy.connection.add(staging);
  const listed = (now: number) => required(listProviderStatuses({ ...w.ctx, now: () => now }).providers[0]).credentials.map(({ standing, checking }) => [standing, checking]);
  expect(listed(NOW)).toStrictEqual([["not_checked", true], ["not_checked", true]]);
  await refreshAgyAccounts(60_000, 60_000, NOW);
  expect([listed(NOW + 60_000), w.agy.read]).toStrictEqual([[["works", true], ["works", undefined]], ["ada@example.com", "bea@example.com"]]);
  await refreshAgyAccounts(60_000, 300_000, NOW + 60_000);
  w.agy.usage.set("bea@example.com", usageLeft(0));
  const shown = await refreshedProviderDetail({ ...w.ctx, now: () => NOW + 60_000 }, { provider: "agy" });
  expect(shown.credentials.map(({ standing }) => standing)).toStrictEqual(["works", "over_quota"]);
  expect(await testCredential(w.ctx, { provider: "agy", credential: "bea@example.com" })).toStrictEqual({ provider: "agy", credential: "bea@example.com", ok: false, standing: "over_quota", detail: "signed in", model_count: null });
  expect(await outcomeOf(testCredential(w.ctx, { provider: "agy", credential: "google" }))).toThrow('agy has no login named "google" (available: ada@example.com, bea@example.com)');
});
