import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { inspectableRequest } from "../src/browser/workspace.ts";
import * as configCommands from "../src/commands/config.ts";
import type { ConfigContext } from "../src/commands/config.ts";
import { CommandError } from "../src/commands/errors.ts";
import {
  addCredential, addProvider, cancelSignIn, finishSignIn, listProviderStatuses, orderCredentials, providerDetail, refreshedProviderDetail, removeCredential, selectCredential,
  setCredentialLimit, startSignIn, testCredential, updateCredential, type ProviderAdminContext,
} from "../src/commands/provider_admin.ts";
import { updateLogin } from "../src/commands/provider_logins.ts";
import { loadConfig } from "../src/config/loader.ts";
import { claudeLoginSettingsOf, ProviderRegistry } from "../src/config/providers.ts";
import { claudeAccountOrder, configureClaudePlanLimits, holdClaudeAccount, noClaudeLoginReason, observeClaudeRateLimit, rescanClaudeAccounts, type ClaudePlanCheck } from "../src/ledger/plan_limits.ts";
import { claudeAccountsRoot, type ClaudeAccount } from "../src/llm/claude_accounts.ts";
import { startClaudeSignIn, type SignInFlow } from "../src/llm/claude_sign_in.ts";
import { claudeAgentEnvironment } from "../src/llm/providers/claude_agent.ts";
import { closeSignIns } from "../src/llm/sign_in.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  closeSignIns();
  configureClaudePlanLimits();
});

const CONFIG = "[providers.claude_agent]\ndiscover = false\n";

interface World {
  ctx: ProviderAdminContext;
  session: ConfigContext;
  configPath: string;
  home: string;
  root: string;
  started: (string | undefined)[];
  closed: string[];
  signingInAs: { email: string };
  claude: { down?: string | undefined; clears?: boolean };
}

async function world(toml: string = CONFIG, checks: Record<string, ClaudePlanCheck> = {}): Promise<World> {
  const base = await mkdtemp(testTmp("shore-logins-"));
  const configPath = join(base, "config", "config.toml");
  await mkdir(join(base, "config"), { recursive: true });
  await writeFile(configPath, toml);
  const env = { XDG_CONFIG_HOME: base, XDG_DATA_HOME: join(base, "data-home"), XDG_CACHE_HOME: join(base, "cache-home"), XDG_RUNTIME_DIR: join(base, "run-home") };
  const loaded = loadConfig(configPath, { env, onWarn: () => {} });
  const session: ConfigContext = {
    config: loaded, configPath, characterName: undefined, activeModel: undefined, env,
    runtime: { reloadRuntimeConfig: () => {}, adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} },
  };
  const home = join(base, "home");
  await mkdir(home, { recursive: true });
  const started: (string | undefined)[] = [];
  const closed: string[] = [];
  const signingInAs = { email: "work@example.com" };
  const claude: { down?: string | undefined; clears?: boolean } = {};
  let flows = 0;
  const signIn = (configDir: string | undefined): Promise<SignInFlow> => {
    if (claude.down !== undefined) {
      if (claude.clears === true && configDir !== undefined) rmSync(configDir, { recursive: true });
      return Promise.reject(new Error(claude.down));
    }
    started.push(configDir);
    flows += 1;
    const state = `state-${String(flows)}`;
    return Promise.resolve({
      url: `https://claude.example/authorize?state=${state}`,
      state,
      submit: (code: string) => {
        if (code === "refused") return Promise.reject(new Error("Request failed with status code 400"));
        if (configDir !== undefined) {
          writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: signingInAs.email } }));
          writeFileSync(join(configDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "secret-token" } }));
        }
        return Promise.resolve({ email: signingInAs.email, plan: "pro" });
      },
      close: () => { closed.push(state); },
    });
  };
  configureClaudePlanLimits({
    home, cacheDir: loaded.dirs.cache,
    settings: () => claudeLoginSettingsOf(session.config.providers),
    fetch: (account: ClaudeAccount) => Promise.resolve(checks[account.name] ?? { status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used: 0.1, resets_at: null }, seven_day: { percent_used: 0.2, resets_at: null } } }),
    signIn,
  });
  return { ctx: { config: session }, session, configPath, home, root: claudeAccountsRoot(home), started, closed, signingInAs, claude };
}

function signedIn(w: World, folder: string, email: string): void {
  const dir = join(w.root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "secret-token" } }));
  rescanClaudeAccounts(Date.now(), true);
}

const logins = (w: World) => providerDetail(w.ctx, { provider: "claude_agent" }).credentials;
const order = () => claudeAccountOrder().map((account) => account.name);

describe("signing a login in", () => {
  test("a new login stays out of use until it's signed in, then keeps the name it was given, with its email beside it, at once", async () => {
    const w = await world();
    signedIn(w, "keysmash", "old@example.com");
    const started = await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(started.url).toBe("https://claude.example/authorize?state=state-1");
    expect(logins(w).map((login) => login.name)).toEqual(["old@example.com"]);
    expect(order()).toEqual(["old@example.com"]);

    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    expect(finished.message).toContain("work@example.com");
    expect(finished.provider.credentials.find((login) => login.name === "work")).toMatchObject({ kind: "login", hint: "work@example.com", plan: "pro", standing: "works" });
    expect(order()).toContain("work");
    expect(statSync(join(w.root, "work")).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(await readFile(w.configPath, "utf8")).toContain('[[providers.claude_agent.keys]]\nname = "work"\n');
    expect(await readFile(w.configPath, "utf8")).not.toContain("secret-token");
  });

  test("a login left unnamed goes by its email and writes nothing to the config", async () => {
    const w = await world();
    const started = await startSignIn(w.ctx, { provider: "claude_agent", add: true });
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: started.credential, code: "the-code#state-1" });
    expect(finished.provider.credentials.map((login) => login.name)).toEqual(["work@example.com"]);
    expect(await readFile(w.configPath, "utf8")).toBe(CONFIG);
  });

  test("starting again while a sign-in waits for its code picks up the same one", async () => {
    const w = await world();
    const first = await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    const second = await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(second.url).toBe(first.url);
    expect(w.started).toHaveLength(1);
  });

  test("a code that isn't whole, or is from another sign-in, is refused without ending the sign-in", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "half-a-code" }))).toThrow("isn't the whole code");
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-99" }))).toThrow("different sign-in");
    expect(w.closed).toEqual([]);
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "https://platform.example/oauth/code/callback?code=the-code&state=state-1" });
    expect(finished.provider.credentials.map((login) => login.name)).toEqual(["work"]);
  });

  test("a sign-in that's stopped, or whose code Claude refuses, leaves no login and no files behind", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    cancelSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect(w.closed).toEqual(["state-1"]);
    expect(existsSync(join(w.root, "work"))).toBe(false);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);

    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "refused#state-2" }))).toThrow("didn't accept that code");
    expect(existsSync(join(w.root, "work"))).toBe(false);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(await readFile(w.configPath, "utf8")).toBe(CONFIG);
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-2" }))).toThrow("no sign-in is waiting");
  });

  test("signing in to a Claude account that's already a login adds nothing", async () => {
    const w = await world();
    signedIn(w, "keysmash", "work@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" }))).toThrow("already the login");
    expect(existsSync(join(w.root, "work"))).toBe(false);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
  });

  test("a signed-out login signs back in where it is, and shore can't be sent outside its logins folder", async () => {
    const w = await world();
    mkdirSync(join(w.root, "expired"), { recursive: true });
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "expired" });
    expect(w.started).toEqual([join(w.root, "expired")]);
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "expired", code: "the-code#state-1" });
    expect(finished.provider.credentials.map((login) => login.name)).toEqual(["work@example.com"]);

    for (const name of ["../outside", "a/b", ".hidden", "..", "subscription"]) {
      expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: name, add: true }))).toThrow();
    }
    expect(w.started).toHaveLength(1);
    for (const key of [{ name: "x", dir: "../outside" }, { name: "../outside" }, { name: "x", dir: "a/b" }, { name: ".signing-in" }]) {
      expect(() => ProviderRegistry.fromSection({ claude_agent: { keys: [key] } })).toThrow("must name a folder");
    }
  });

  test("a login the config names but whose folder is gone shows as signed out, gets no calls, and signs back in to the same folder", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\nweekly_limit = 0.5\n`);
    signedIn(w, "other", "other@example.com");
    expect(logins(w).find((login) => login.name === "work")).toMatchObject({ standing: "signed_out", login_command: "shore provider claude_agent auth work --login" });
    expect(order()).toEqual(["other@example.com"]);
    expect(existsSync(join(w.root, "work"))).toBe(false);

    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect(existsSync(join(w.root, "work"))).toBe(false);
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    expect(finished.provider.credentials.find((login) => login.name === "work")).toMatchObject({ standing: "works", hint: "work@example.com" });
    expect(existsSync(join(w.root, "work", ".credentials.json"))).toBe(true);
    expect((await readFile(w.configPath, "utf8")).match(/name = "work"/g)).toHaveLength(1);
  });

  test("a pin on a login that can't be used stops calls, and the refusal says how to get going again", async () => {
    const w = await world(`${CONFIG}pin = "work"\n\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "other", "other@example.com");
    expect(order()).toEqual([]);
    const refusal = 'claude_agent uses only the Claude login "work", but not signed in yet. Sign it in with `shore provider claude_agent auth work --login`, or go back to choosing with `shore provider claude_agent use --auto`';
    expect(noClaudeLoginReason()).toBe(refusal);
    expect(providerDetail(w.ctx, { provider: "claude_agent" }).selection_detail).toBe(refusal);
  });

  test("a new login left unnamed is called login-1, or the first number no folder, sign-in, leftover or login already has", async () => {
    const w = await world();
    const unnamed = async () => (await startSignIn(w.ctx, { provider: "claude_agent", add: true })).credential;
    expect(await unnamed()).toBe("login-1");
    expect(await unnamed(), "login-1 is still signing in").toBe("login-2");
    for (const credential of ["login-1", "login-2"]) cancelSignIn(w.ctx, { provider: "claude_agent", credential });
    signedIn(w, "login-1", "one@example.com");
    writeFileSync(join(w.root, "login-2"), "not a login");
    mkdirSync(join(w.root, ".signing-in", "login-3"), { recursive: true });
    expect(await unnamed()).toBe("login-4");
  });

  test("a new login's name must be free: not a login, with or without an email, nor anything else in the logins folder", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    mkdirSync(join(w.root, "fresh"));
    writeFileSync(join(w.root, "flat"), "not a login");
    const add = async (credential: string) => await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential, add: true }));
    expect(await add("a")).toThrow('claude_agent already has a login named "a@example.com" (a@example.com); pick another name, or sign that one in again with `shore provider claude_agent auth a@example.com --login`');
    expect(await add("fresh")).toThrow('claude_agent already has a login named "fresh"; pick another name, or sign that one in again with `shore provider claude_agent auth fresh --login`');
    expect(await add("flat")).toThrow(`${join(w.root, "flat")} is already there, so a new login can't use that name`);
    expect(w.started).toEqual([]);
  });

  test("signing in an existing login needs its name, and one there isn't is refused saying how to add it", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent" }))).toThrow("name the login to sign in, or add a new one with `shore provider claude_agent auth --add NAME`");
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "nobody" }))).toThrow('claude_agent has no login named "nobody"; add it with `shore provider claude_agent auth --add nobody`');
    expect(w.started).toEqual([]);
  });

  test("a sign-in Claude won't start leaves nothing behind and says why", async () => {
    const w = await world();
    w.claude.down = "the sign-in page is down";
    const refused = await rejectionOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true }));
    expect([refused instanceof CommandError && refused.code, (refused as Error).message]).toEqual(["provider_error", "Couldn't start signing in: the sign-in page is down"]);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(statSync(join(w.root, ".signing-in")).mode & 0o777).toBe(0o700);
    w.claude.clears = true;
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true })), "Claude cleared the folder itself").toThrow(/^Couldn't start signing in: the sign-in page is down$/);
    w.claude.down = undefined;
    expect((await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true })).url).toBe("https://claude.example/authorize?state=state-1");
  });

  test("a sign-in folder left over from before is cleared for the new sign-in, which keeps its folder to itself", async () => {
    const w = await world();
    mkdirSync(join(w.root, ".signing-in", "work"), { recursive: true });
    writeFileSync(join(w.root, ".signing-in", "work", "stale.json"), "{}");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(readdirSync(join(w.root, ".signing-in", "work"))).toEqual([]);
  });

  test("stopping a sign-in says whether one was waiting, even when its folder has gone already", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    rmSync(join(w.root, ".signing-in", "work"), { recursive: true });
    expect(cancelSignIn(w.ctx, { provider: "claude_agent", credential: "work" })).toEqual({ provider: "claude_agent", credential: "work", message: 'Stopped signing in "work"; nothing changed' });
    expect(cancelSignIn(w.ctx, { provider: "claude_agent", credential: "work" })).toEqual({ provider: "claude_agent", credential: "work", message: 'No sign-in was waiting for "work"' });
  });

  test("the first login signed in takes over from the daemon's own, unless that one is signed out or another login is there already", async () => {
    const finish = async (w: World) => {
      await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
      return (await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })).message;
    };
    const first = await world();
    expect(await finish(first)).toBe(`Signed in "work" (work@example.com, pro); claude_agent now uses the logins in ${first.root} instead of the daemon's own Claude login`);
    const out = await world(CONFIG, { subscription: { status: "logged_out" } });
    await testCredential(out.ctx, { provider: "claude_agent", credential: "subscription" });
    expect(await finish(out)).toBe('Signed in "work" (work@example.com, pro)');
    const second = await world();
    signedIn(second, "a", "a@example.com");
    expect(await finish(second)).toBe('Signed in "work" (work@example.com, pro)');
  });

  test("a code Claude refuses is refused in Claude's words", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "refused#state-1" }))).toThrow(
      /^Claude didn't accept that code \(Request failed with status code 400\), and nothing changed\. A code works once and soon expires, so sign in again$/,
    );
  });

  test("a new login whose folder turns up while it signs in adds nothing and clears its sign-in", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    mkdirSync(join(w.root, "work"));
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })))
      .toThrow(`${join(w.root, "work")} appeared while you were signing in, so nothing was added; pick another name`);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(readdirSync(join(w.root, "work"))).toEqual([]);
  });

  test("a new login whose name the config can't take goes by its email and says why", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    const failing = spyOn(configCommands, "commitConfigEdits").mockImplementation(() => { throw new Error("the config is read-only"); });
    let message: string;
    try {
      message = (await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })).message;
    } finally { failing.mockRestore(); }
    expect(message).toBe("Signed in \"work@example.com\" (pro); it goes by its email because shore couldn't save the name: the config is read-only");
    expect(logins(w).map((login) => login.name)).toEqual(["a@example.com", "work@example.com"]);
  });

  test("a signed-out login signed back in keeps its name, and one whose folder is gone isn't taken for a login it shares an email with", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "other", "work@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })).message).toBe('Signed in "work" (work@example.com, pro)');
    mkdirSync(join(w.root, "expired"));
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "expired" });
    w.signingInAs.email = "expired@example.com";
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "expired", code: "the-code#state-2" })).message).toBe('Signed in "expired" (expired@example.com, pro)');
  });

  test("a sign-in code stays out of the browser's request history", () => {
    const request = inspectableRequest({ type: "command", name: "finish_sign_in", args: { provider: "claude_agent", credential: "work", code: "the-code#state" } });
    expect(JSON.stringify(request)).not.toContain("the-code");
  });

  test("the Agent SDK's own Claude Code offers a sign-in that returns its code here, without opening a browser", async () => {
    const base = await mkdtemp(testTmp("shore-logins-real-"));
    const configDir = join(base, "login");
    const bin = join(base, "bin");
    await mkdir(configDir, { recursive: true });
    await mkdir(bin, { recursive: true });
    const opener = join(bin, "xdg-open");
    await writeFile(opener, `#!/bin/sh\ntouch ${join(base, "browser-opened")}\n`, { mode: 0o755 });
    const env = claudeAgentEnvironment(undefined, "", configDir);
    const flow = await startClaudeSignIn(query, { ...env, HOME: base, PATH: `${bin}:${env.PATH ?? ""}`, BROWSER: opener });
    try {
      const url = new URL(flow.url);
      expect(url.protocol).toBe("https:");
      expect(url.searchParams.get("code_challenge")).toBeTruthy();
      expect(url.searchParams.get("state")).toBe(flow.state);
      expect(url.searchParams.get("redirect_uri")).not.toContain("localhost");
      expect(existsSync(join(base, "browser-opened"))).toBe(false);
    } finally {
      flow.close();
    }
  }, 60_000);
});

describe("choosing a login", () => {
  test("a pin holds until --auto, by name or email, and a pin's login must be able to work", async () => {
    const w = await world(CONFIG, { out: { status: "logged_out" } });
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });

    const pinned = selectCredential(w.ctx, { provider: "claude_agent", credential: "WORK@example.com" });
    expect(pinned.provider.pinned).toBe("work");
    expect(pinned.provider.credentials.find((login) => login.name === "work")).toMatchObject({ pinned: true, in_use: true });
    expect(order()).toEqual(["work"]);

    selectCredential(w.ctx, { provider: "claude_agent", credential: null });
    expect(order().length).toBeGreaterThan(1);

    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: "nobody" })).toThrow("no login named");
    mkdirSync(join(w.root, "out"));
    expect(await testCredential(w.ctx, { provider: "claude_agent", credential: "out" })).toMatchObject({ ok: false, standing: "signed_out" });
    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: "out" })).toThrow("isn't signed in");
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com", enabled: false });
    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" })).toThrow('"a@example.com" is disabled; enable it before using only it');
  });

  test("pinning a login named by its email ties the setting to its folder", async () => {
    const w = await world();
    signedIn(w, "keysmash", "a@example.com");
    signedIn(w, "other", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const text = await readFile(w.configPath, "utf8");
    expect(text).toContain('name = "a@example.com"\ndir = "keysmash"');
    expect(text).toContain('pin = "a@example.com"');
    expect(providerDetail(w.ctx, { provider: "claude_agent" }).pinned).toBe("a@example.com");
    expect(order()).toEqual(["a@example.com"]);
  });

  test("a disabled login gets no calls, and disabling the pinned one unpins it", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const disabled = await updateCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com", enabled: false });
    expect(disabled.provider.pinned).toBeNull();
    expect(disabled.provider.credentials.find((login) => login.name === "a@example.com")?.enabled).toBe(false);
    expect(order()).toEqual(["b@example.com"]);

    await updateCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com", enabled: false });
    expect(order()).toEqual([]);

    await updateCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com", enabled: true });
    expect(order()).toEqual(["a@example.com"]);
  });

  test("renaming a login keeps its folder, its pin and the fact that it's in use", async () => {
    const w = await world();
    signedIn(w, "keysmash", "a@example.com");
    signedIn(w, "other", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const renamed = await updateCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com", rename: "personal" });
    expect(renamed.provider.pinned).toBe("personal");
    expect(renamed.provider.credentials.find((login) => login.name === "personal")).toMatchObject({ hint: "a@example.com", in_use: true });
    expect(existsSync(join(w.root, "keysmash"))).toBe(true);
    expect(order()).toEqual(["personal"]);
    expect(await outcomeOf(updateCredential(w.ctx, { provider: "claude_agent", credential: "personal", rename: "b@example.com" }))).toThrow("already has a login");
  });

  test("a provider says why its login is the one in use: the only one, the one in use while it may have room, or the one it's set to use alone", async () => {
    const w = await world();
    const detail = () => providerDetail(w.ctx, { provider: "claude_agent" }).selection_detail;
    signedIn(w, "a", "a@example.com");
    expect(detail()).toBe('"a@example.com" is the only Claude login');
    signedIn(w, "b", "b@example.com");
    expect(detail()).toBe('"a@example.com" not checked yet');
    selectCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    expect(detail()).toBe('set to use only "b@example.com"');
  });

  test("a pin written into the config by hand takes calls over from the login in use", async () => {
    const w = await world(`${CONFIG}pin = "zed"\n\n[[providers.claude_agent.keys]]\nname = "zed"\ndir = "z"\n`);
    signedIn(w, "a", "a@example.com");
    signedIn(w, "z", "z@example.com");
    expect(order()).toEqual(["zed"]);
    expect(logins(w).map((login) => [login.name, login.in_use])).toEqual([["a@example.com", false], ["zed", true]]);
  });

  test("changing a login says what changed, and what a login doesn't have is refused", async () => {
    const w = await world();
    const change = async (args: Omit<Parameters<typeof updateCredential>[1], "provider">) => (await updateCredential(w.ctx, { provider: "claude_agent", ...args })).message;
    expect(await outcomeOf(change({ credential: "subscription", rename: "mine" }))).toThrow(`"subscription" is the daemon's own Claude login and keeps that name`);
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    expect(await outcomeOf(change({ credential: "a@example.com", secret: "sk-0123456789abcdef" }))).toThrow(
      'claude_agent signs in with Claude logins, so "a@example.com" has no key to replace; sign it in again with `shore provider claude_agent auth a@example.com --login`',
    );
    expect(await outcomeOf(change({ credential: "a@example.com", warn_on_fallback: true }))).toThrow("a Claude login has no fallback warning; logins move on by room left");
    expect(await outcomeOf(change({ credential: "a@example.com", rename: "a@example.com" }))).toThrow("nothing to change");
    expect(await change({ credential: "a@example.com", enabled: true })).toBe('claude_agent login "a@example.com": already enabled');
    expect(await change({ credential: "a@example.com", enabled: false })).toBe('claude_agent login "a@example.com": disabled: nothing new starts on it');
    expect(await change({ credential: "a@example.com", enabled: true })).toBe('claude_agent login "a@example.com": enabled');
    expect(await change({ credential: "a@example.com", enabled: false })).toBe('claude_agent login "a@example.com": disabled: nothing new starts on it');
    selectCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    expect(await change({ credential: "b@example.com", enabled: false })).toBe('claude_agent login "b@example.com": disabled: nothing new starts on it, no longer the only login used');
  });

  test("a renamed login names its folder in the config only when the folder goes by another name", async () => {
    const w = await world();
    signedIn(w, "b", "b@example.com");
    signedIn(w, "c", "c@example.com");
    const renamed = await updateCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com", rename: "personal" });
    expect(renamed.message).toBe('claude_agent login "b@example.com": renamed to "personal" (earlier usage stays under "b@example.com")');
    expect(renamed.provider.pinned).toBeNull();
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "c@example.com", rename: "c" });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "personal"\ndir = "b"\n\n[[providers.claude_agent.keys]]\nname = "c"\n`);
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "personal", rename: "b" });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "b"\n\n[[providers.claude_agent.keys]]\nname = "c"\n`);
    expect(logins(w).map((login) => [login.name, login.hint, login.standing])).toEqual([["b", "b@example.com", "not_checked"], ["c", "c@example.com", "not_checked"]]);

    selectCredential(w.ctx, { provider: "claude_agent", credential: "c" });
    const off = await updateCredential(w.ctx, { provider: "claude_agent", credential: "c", enabled: false, rename: "see" });
    expect(off.message).toBe('claude_agent login "c": disabled: nothing new starts on it, no longer the only login used, renamed to "see" (earlier usage stays under "c")');
    expect(off.provider.pinned).toBeNull();
  });

  test("a login the config doesn't name yet is written in by its name alone when its folder goes by that name", async () => {
    const w = await world();
    mkdirSync(join(w.root, "fresh"), { recursive: true });
    signedIn(w, "a", "a@example.com");
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "fresh", enabled: false });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "fresh"\nenabled = false\n`);
  });

  test("a renamed login takes its place by its new name among the logins at once", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    for (const credential of ["a@example.com", "b@example.com"]) await updateCredential(w.ctx, { provider: "claude_agent", credential, enabled: false });
    const entry = w.session.config.providers.get("claude_agent");
    if (entry === undefined) throw new Error("claude_agent isn't configured");
    updateLogin(w.ctx, { provider: "claude_agent", entry, file: w.configPath }, { provider: "claude_agent", credential: "a@example.com", rename: "zed" });
    expect(noClaudeLoginReason()).toBe('no Claude login can be used ("b@example.com": disabled; "zed": disabled). Sign one in with `shore provider claude_agent auth --add NAME`');
  });

  test("logins have no order or keys of their own", async () => {
    const w = await world();
    expect(() => orderCredentials(w.ctx, { provider: "claude_agent", order: ["a"] })).toThrow("no order of logins");
    expect(await outcomeOf(addCredential(w.ctx, { provider: "claude_agent", secret: "sk-0123456789abcdef" }))).toThrow("signs in with Claude logins");
  });
});

describe("limits", () => {
  test("a login's limits are written as fractions, replace the switch points for that login alone, and move it aside at once", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.6, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, "a@example.com");
    observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.6, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, "b@example.com");
    expect(order()).toEqual(["a@example.com", "b@example.com"]);

    const limited = setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", windows: [{ window: "session", limit: 0.8 }, { window: "weekly", limit: 0.5 }] });
    expect(limited.message).toContain("weekly limit 50%");
    expect(await readFile(w.configPath, "utf8")).toContain("session_limit = 0.8\nweekly_limit = 0.5");
    const a = limited.provider.credentials.find((login) => login.name === "a@example.com");
    expect(a?.standing).toBe("over_quota");
    expect(a?.windows.find((window) => window.label === "weekly")).toMatchObject({ limit: 0.5, limit_set: true, at_limit: true });
    expect(limited.provider.credentials.find((login) => login.name === "b@example.com")?.windows.find((window) => window.label === "weekly")).toMatchObject({ limit: 0.98, limit_set: false, at_limit: false });
    expect(order()).toEqual(["b@example.com"]);

    setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", windows: [{ window: "weekly", limit: null }] });
    expect(order()).toContain("a@example.com");
  });

  test("a login's own limit shows its window before anything is read, and a reading right at a limit is at it", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    const windows = () => logins(w).find((login) => login.name === "a@example.com")?.windows;
    expect(windows()).toEqual([]);
    setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", windows: [{ window: "weekly", limit: 0.5 }] });
    expect(windows()).toEqual([{ window: "seven_day", label: "weekly", percent_used: 0, resets_at: null, limit: 0.5, limit_set: true, at_limit: false }]);
    observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.5 }, "a@example.com");
    expect(windows()).toEqual([{ window: "seven_day", label: "weekly", percent_used: 0.5, resets_at: null, limit: 0.5, limit_set: true, at_limit: true }]);
  });

  test("setting a limit says where calls go past it: to another login with room, or nowhere when there is none or the login is the only one used", async () => {
    const w = await world(CONFIG, { c: { status: "logged_out" } });
    signedIn(w, "a", "a@example.com");
    const limit = (credential: string, windows: { window: string; limit: number | null }[]) => setCredentialLimit(w.ctx, { provider: "claude_agent", credential, windows }).message;
    const REFUSED = "; past a limit its calls are refused";
    const MOVES = "; past a limit calls move on to a login with room, or are refused if none has any";
    expect(limit("a@example.com", [{ window: "session", limit: 1 }])).toBe(`claude_agent login "a@example.com": session limit 100%${REFUSED}`);
    signedIn(w, "b", "b@example.com");
    expect(limit("a@example.com", [{ window: "weekly", limit: 0.5 }])).toBe(`claude_agent login "a@example.com": weekly limit 50%${MOVES}`);
    mkdirSync(join(w.root, "c"));
    await testCredential(w.ctx, { provider: "claude_agent", credential: "c" });
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com", enabled: false });
    expect(limit("a@example.com", [{ window: "weekly", limit: 0.6 }]), "b is disabled and c isn't signed in").toBe(`claude_agent login "a@example.com": weekly limit 60%${REFUSED}`);
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com", enabled: true });
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(limit("a@example.com", [{ window: "weekly", limit: 0.7 }])).toBe(`claude_agent login "a@example.com": weekly limit 70%${REFUSED}`);
  });

  test("clearing a login's limits says so, and it is judged by its own limits, not another login's", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    const limit = (credential: string, windows: { window: string; limit: number | null }[]) => setCredentialLimit(w.ctx, { provider: "claude_agent", credential, windows }).message;
    const MOVES = "; past a limit calls move on to a login with room, or are refused if none has any";
    const NONE = "; shore moves off it near the end of a window when another login has room";
    expect(limit("a@example.com", [{ window: "weekly", limit: 0.5 }])).toBe(`claude_agent login "a@example.com": weekly limit 50%${MOVES}`);
    expect(limit("b@example.com", [{ window: "session", limit: 0.5 }])).toBe(`claude_agent login "b@example.com": session limit 50%${MOVES}`);
    expect(limit("b@example.com", [{ window: "session", limit: null }])).toBe(`claude_agent login "b@example.com": no session limit of its own${NONE}`);
    expect(limit("a@example.com", [{ window: "five_hour", limit: 0.4 }, { window: "seven_day", limit: null }])).toBe(`claude_agent login "a@example.com": session limit 40%, no weekly limit of its own${MOVES}`);
    expect(() => limit("a@example.com", [])).toThrow("say which window to limit: session or weekly");
  });

  test("nonsense limits are refused, a login has no spend limit, and a key has no windows", async () => {
    const w = await world("[providers.claude_agent]\ndiscover = false\n\n[providers.openrouter]\ndiscover = false\n");
    signedIn(w, "a", "a@example.com");
    for (const limit of [0, -1, 1.5]) {
      expect(() => setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", windows: [{ window: "weekly", limit }] })).toThrow("at most 100%");
    }
    expect(() => setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", windows: [{ window: "monthly", limit: 0.5 }] })).toThrow("session and weekly");
    expect(() => setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", cost_usd: 5 })).toThrow("no spending to limit");
    expect(() => setCredentialLimit(w.ctx, { provider: "openrouter", credential: "k", windows: [{ window: "weekly", limit: 0.5 }] })).toThrow("only a Claude login");
    expect(() => ProviderRegistry.fromSection({ openrouter: { keys: [{ name: "k", weekly_limit: 0.5 }] } })).toThrow("only a login");
    expect(() => ProviderRegistry.fromSection({ claude_agent: { keys: [{ name: "k", weekly_limit: 50 }] } })).toThrow("at most 1");
  });
});

describe("removing a login", () => {
  test("removing the login in use moves calls to the next, deletes its saved sign-in and keeps the rest of its folder aside", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const removed = removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const [aside] = readdirSync(join(w.root, ".removed"));
    expect(removed.message).toBe(
      `Removed claude_agent login "a@example.com": its saved sign-in is deleted, and the rest of its folder moved to ${join(w.root, ".removed", String(aside))}, and it's no longer the only login used; calls now go to "b@example.com"`,
    );
    expect(removed.provider.pinned).toBeNull();
    expect(removed.provider.credentials.map((login) => [login.name, login.in_use])).toEqual([["b@example.com", true]]);
    expect(existsSync(join(w.root, "a"))).toBe(false);
    expect(statSync(join(w.root, ".removed")).mode & 0o777).toBe(0o700);
    expect(aside).toStartWith("a-");
    expect(existsSync(join(w.root, ".removed", String(aside), ".claude.json"))).toBe(true);
    expect(existsSync(join(w.root, ".removed", String(aside), ".credentials.json"))).toBe(false);
    expect(await readFile(w.configPath, "utf8")).not.toContain("a@example.com");
    expect(order()).toEqual(["b@example.com"]);
  });

  test("removing a login not in use leaves calls where they are, and each folder removed, signed in or not, is kept aside", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    mkdirSync(join(w.root, "fresh"));
    const removed = removeCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    const [aside] = readdirSync(join(w.root, ".removed"));
    expect(removed.message).toBe(`Removed claude_agent login "b@example.com": its saved sign-in is deleted, and the rest of its folder moved to ${join(w.root, ".removed", String(aside))}`);
    removeCredential(w.ctx, { provider: "claude_agent", credential: "fresh" });
    expect(readdirSync(join(w.root, ".removed")).map((folder) => folder.slice(0, folder.indexOf("-"))).sort()).toEqual(["b", "fresh"]);
    expect(logins(w).map((login) => [login.name, login.in_use])).toEqual([["a@example.com", true]]);
  });

  test("a login the config names whose folder is gone, or isn't a folder, is only taken out of the config", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n\n[[providers.claude_agent.keys]]\nname = "flat"\n`);
    signedIn(w, "other", "other@example.com");
    writeFileSync(join(w.root, "flat"), "not a folder");
    expect(removeCredential(w.ctx, { provider: "claude_agent", credential: "work" }).message).toBe('Removed claude_agent login "work": its saved sign-in is deleted');
    expect(removeCredential(w.ctx, { provider: "claude_agent", credential: "flat" }).message).toBe('Removed claude_agent login "flat": its saved sign-in is deleted; calls now go to "other@example.com"');
    expect(readFileSync(join(w.root, "flat"), "utf8")).toBe("not a folder");
    expect(existsSync(join(w.root, ".removed"))).toBe(false);
    expect(logins(w).map((login) => login.name)).toEqual(["other@example.com"]);
  });

  test("a removal the config can't take puts the login's folder back, still signed in", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    const failing = spyOn(configCommands, "commitConfigEdits").mockImplementation(() => { throw new Error("the config is read-only"); });
    try {
      expect(() => removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" })).toThrow("the config is read-only");
    } finally { failing.mockRestore(); }
    expect(existsSync(join(w.root, "a", ".credentials.json"))).toBe(true);
    expect(readdirSync(join(w.root, ".removed"))).toEqual([]);
    expect(logins(w).map((login) => login.name)).toEqual(["a@example.com", "b@example.com"]);
  });

  test("removing a login ends a sign-in waiting for it", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(w.closed).toEqual(["state-1"]);
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "a@example.com", code: "the-code#state-1" }))).toThrow("no sign-in is waiting");
  });

  test("a login something is running on isn't removed", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    const release = holdClaudeAccount({ configDir: join(w.root, "a") });
    expect(() => removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" })).toThrow("right now");
    expect(existsSync(join(w.root, "a", ".credentials.json"))).toBe(true);
    release();
    removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(existsSync(join(w.root, "a"))).toBe(false);
  });

  test("the last login hands over to the daemon's own, which itself isn't shore's to remove", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    const removed = removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(removed.message).toContain("daemon's own Claude login");
    expect(removed.provider.credentials.map((login) => login.name)).toEqual(["subscription"]);
    expect(() => removeCredential(w.ctx, { provider: "claude_agent", credential: "subscription" })).toThrow("leaves it alone");
  });
});

describe("a login provider's status", () => {
  test("a login provider uses whichever login has room, says which, and has no keys or spending of its own", async () => {
    const w = await world("");
    expect(addProvider(w.ctx, { name: "claude_agent" }).message).toBe("Added provider claude_agent; sign a Claude login in with `shore provider claude_agent auth --add NAME`");
    signedIn(w, "a", "a@example.com");
    const status = providerDetail(w.ctx, { provider: "claude_agent" });
    expect([status.selection, status.credential_kind, status.selection_detail, status.keys]).toEqual(["room", "login", '"a@example.com" is the only Claude login', []]);
    expect(status.credentials.map((login) => [login.name, login.kind, login.warn_on_fallback, login.limit, login.env])).toEqual([["a@example.com", "login", false, null, null]]);
  });

  test("listing providers starts a check of each login's plan, and a provider's refreshed detail waits for it", async () => {
    const asked: string[] = [];
    const checks = new Proxy({}, { get: (_target, name) => { asked.push(String(name)); return undefined; } });
    const w = await world(CONFIG, checks);
    signedIn(w, "a", "a@example.com");
    expect(providerDetail(w.ctx, { provider: "claude_agent" }).credentials.map((login) => login.plan)).toEqual([undefined]);
    listProviderStatuses(w.ctx);
    expect(asked).toEqual(["a@example.com"]);
    const other = await world(CONFIG);
    signedIn(other, "b", "b@example.com");
    expect((await refreshedProviderDetail(other.ctx, { provider: "claude_agent" })).credentials.map((login) => [login.name, login.plan])).toEqual([["b@example.com", "pro"]]);
  });

  test("logins are managed only on the provider that holds their settings", async () => {
    const w = await world(`${CONFIG}\n[providers.work]\nsdk = "claude_agent"\n`);
    expect(await outcomeOf(Promise.resolve().then(() => startSignIn(w.ctx, { provider: "work", add: true })))).toThrow("Claude logins are managed on claude_agent, which holds their settings; use `shore provider claude_agent auth`");
  });
});
