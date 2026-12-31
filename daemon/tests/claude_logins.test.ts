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
import { claudeLoginForCalls, claudeLogins, configureClaudePlanLimits, holdClaudeAccount, observeClaudeRateLimit, rescanClaudeAccounts, type ClaudePlanCheck } from "../src/ledger/plan_limits.ts";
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
  signingInAs: { email: string; unsaid?: boolean };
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
    runtime: { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} },
  };
  const home = join(base, "home");
  await mkdir(home, { recursive: true });
  const started: (string | undefined)[] = [];
  const closed: string[] = [];
  const signingInAs: World["signingInAs"] = { email: "work@example.com" };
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
          writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ firstStart: "just now", oauthAccount: { emailAddress: signingInAs.email } }), { mode: 0o600 });
          writeFileSync(join(configDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "secret-token" } }), { mode: 0o600 });
        }
        return Promise.resolve({ ...(signingInAs.unsaid === true ? {} : { email: signingInAs.email }), plan: "pro" });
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
const using = () => claudeLoginForCalls().name;

describe("signing a login in", () => {
  test("a new login shows only once it's signed in, then keeps the name it was given, with its email beside it, at once, while calls stay on the login in use", async () => {
    const w = await world();
    signedIn(w, "keysmash", "old@example.com");
    const started = await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(started.url).toBe("https://claude.example/authorize?state=state-1");
    expect(logins(w).map((login) => login.name)).toEqual(["old@example.com"]);

    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    expect(finished.message).toBe('Signed in "work" (work@example.com, pro); claude_agent still uses "old@example.com"');
    expect(finished.provider.credentials.find((login) => login.name === "work")).toMatchObject({ kind: "login", hint: "work@example.com", plan: "pro", standing: "works", in_use: false });
    expect(using()).toBe("old@example.com");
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
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "half-a-code" }))).toThrow("Incomplete authorization code");
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-99" }))).toThrow("state mismatch");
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
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "refused#state-2" }))).toThrow("Claude rejected the authorization code");
    expect(existsSync(join(w.root, "work"))).toBe(false);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(await readFile(w.configPath, "utf8")).toBe(CONFIG);
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-2" }))).toThrow("No pending sign-in");
  });

  test("signing in to a Claude account that's already a login adds nothing", async () => {
    const w = await world();
    signedIn(w, "keysmash", "work@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" }))).toThrow("already configured as");
    expect(existsSync(join(w.root, "work"))).toBe(false);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
  });

  test("a folder that isn't signed in leaves the daemon's own login in use, signs in where it is, and shore can't be sent outside its logins folder", async () => {
    const w = await world();
    mkdirSync(join(w.root, "expired"), { recursive: true });
    expect(logins(w).map((login) => [login.name, login.standing, login.in_use])).toEqual([["expired", "signed_out", false], ["subscription", "not_checked", true]]);
    expect(using()).toBe("subscription");
    const started = await startSignIn(w.ctx, { provider: "claude_agent", credential: "expired" });
    expect(started.message).toBe('Open this URL, sign in to the Claude account for "expired", and paste the authorization code');
    expect(w.started).toEqual([join(w.root, ".signing-in", "expired")]);
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "expired", code: "the-code#state-1" });
    expect(finished.message).toBe(`Signed in "work@example.com" (pro); claude_agent now uses managed logins in ${w.root} instead of the daemon's default login`);
    expect(finished.provider.credentials.map((login) => [login.name, login.in_use])).toEqual([["work@example.com", true]]);
    expect(readdirSync(w.root).sort()).toEqual([".signing-in", "expired"]);
    expect(readdirSync(join(w.root, "expired")).sort()).toEqual([".claude.json", ".credentials.json"]);

    for (const name of ["../outside", "a/b", ".hidden", "..", "subscription"]) {
      expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: name, add: true }))).toThrow();
    }
    expect(w.started).toHaveLength(1);
    for (const key of [{ name: "x", dir: "../outside" }, { name: "../outside" }, { name: "x", dir: "a/b" }, { name: ".signing-in" }]) {
      expect(() => ProviderRegistry.fromSection({ claude_agent: { keys: [key] } })).toThrow("must name a folder");
    }
  });

  test("signing a login in again renews its sign-in, and leaves its name and the rest of its folder as they are", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "work", "work@example.com");
    const dir = join(w.root, "work");
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ firstStart: "long ago", oauthAccount: { emailAddress: "work@example.com", organization: "old" } }));
    writeFileSync(join(dir, ".credentials.json"), "the sign-in that ran out");
    mkdirSync(join(dir, "projects"));
    const started = await startSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect(started.message).toBe("Open this URL, sign in to work@example.com, and paste the authorization code");
    expect(readFileSync(join(dir, ".credentials.json"), "utf8")).toBe("the sign-in that ran out");

    w.signingInAs.email = "Work@Example.com";
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    expect(finished.message).toBe('Signed in "work" (Work@Example.com, pro)');
    expect(finished.provider.credentials.map((login) => [login.name, login.standing, login.in_use])).toEqual([["work", "works", true]]);
    expect(readFileSync(join(dir, ".claude.json"), "utf8")).toBe('{\n  "firstStart": "long ago",\n  "oauthAccount": {\n    "emailAddress": "Work@Example.com"\n  }\n}');
    expect(readFileSync(join(dir, ".credentials.json"), "utf8")).toContain("secret-token");
    expect([".claude.json", ".credentials.json"].map((file) => statSync(join(dir, file)).mode & 0o777)).toEqual([0o600, 0o600]);
    expect(readdirSync(dir).sort()).toEqual([".claude.json", ".credentials.json", "projects"]);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
  });

  test("a login can't be signed in again as another account, and stays as it was", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\ndir = "keysmash"\n`);
    signedIn(w, "keysmash", "work@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "work" });
    w.signingInAs.email = "roof@example.com";
    const files = () => ["keysmash", "b"].map((folder) => [".claude.json", ".credentials.json"].map((file) => readFileSync(join(w.root, folder, file), "utf8")));
    const before = files();
    const again = async (credential: string) => {
      const { url } = await startSignIn(w.ctx, { provider: "claude_agent", credential });
      return await finishSignIn(w.ctx, { provider: "claude_agent", credential, code: `the-code#${new URL(url).searchParams.get("state") ?? ""}` });
    };
    expect(await outcomeOf(again("work"))).toThrow(
      'Signed in to roof@example.com, but "work" is work@example.com; no changes made. Choose work@example.com on Claude\'s page, or add roof@example.com as another login',
    );
    expect(await outcomeOf(again("b@example.com"))).toThrow(
      "Signed in to roof@example.com, not b@example.com; no changes made. Choose b@example.com on Claude's page, or add roof@example.com as another login",
    );
    expect(files()).toEqual(before);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(logins(w).map((login) => [login.name, login.hint, login.in_use])).toEqual([["b@example.com", "b@example.com", false], ["work", "work@example.com", true]]);
    w.signingInAs.unsaid = true;
    expect((await again("work")).message, "Claude didn't say which account it is").toBe('Signed in "work" (pro)');
  });

  test("a folder signed in to an account that is a login already is told of by the login that is listed", async () => {
    const w = await world();
    signedIn(w, "b", "work@example.com");
    mkdirSync(join(w.root, "x"));
    mkdirSync(join(w.root, "y"));
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "x" });
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "x", code: "the-code#state-1" })).message).toBe('Signed in "work@example.com" (pro)');
    w.signingInAs.unsaid = true;
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "y" });
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "y", code: "the-code#state-2" })).message).toBe('Signed in "y" (pro); claude_agent still uses "work@example.com"');
  });

  test("the daemon's own login is signed in again where Claude Code keeps it, as whichever account is chosen", async () => {
    const w = await world(CONFIG, { subscription: { status: "ok", email: "own@example.com", poll: { subscription_type: "pro", five_hour: null, seven_day: null } } });
    await testCredential(w.ctx, { provider: "claude_agent", credential: "subscription" });
    expect(logins(w).map((login) => login.hint)).toEqual(["own@example.com"]);
    const started = await startSignIn(w.ctx, { provider: "claude_agent", credential: "subscription" });
    expect(started.message).toBe('Open this URL, sign in to the Claude account for "subscription", and paste the authorization code');
    expect(w.started).toEqual([undefined]);
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "subscription", code: "the-code#state-1" })).message).toBe('Signed in "subscription" (work@example.com, pro)');
    expect(existsSync(w.root)).toBe(false);
  });

  test("a login the config names but whose folder is gone shows as signed out, gets no calls, and signs back in to the same folder", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "other", "other@example.com");
    expect(logins(w).find((login) => login.name === "work")).toMatchObject({ standing: "signed_out", login_command: "shore provider auth login claude_agent work" });
    expect(using()).toBe("other@example.com");
    expect(existsSync(join(w.root, "work"))).toBe(false);

    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect(existsSync(join(w.root, "work"))).toBe(false);
    const finished = await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    expect(finished.provider.credentials.find((login) => login.name === "work")).toMatchObject({ standing: "works", hint: "work@example.com" });
    expect(existsSync(join(w.root, "work", ".credentials.json"))).toBe(true);
    expect((await readFile(w.configPath, "utf8")).match(/name = "work"/g)).toHaveLength(1);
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
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "work", "garden@example.com");
    signedIn(w, "a", "a@example.com");
    mkdirSync(join(w.root, "fresh"));
    writeFileSync(join(w.root, "flat"), "not a login");
    const add = async (credential: string) => await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential, add: true }));
    expect(await add("a")).toThrow('claude_agent already has a login named "a@example.com" (a@example.com); choose another name or re-authenticate with `shore provider auth login claude_agent a@example.com`');
    for (const name of ["work", "WORK"]) expect(await add(name), name).toThrow('claude_agent already has a login named "work" (garden@example.com); choose another name or re-authenticate with `shore provider auth login claude_agent work`');
    expect(await add("fresh")).toThrow('claude_agent already has a login named "fresh"; choose another name or re-authenticate with `shore provider auth login claude_agent fresh`');
    expect(await add("flat")).toThrow(`Directory ${join(w.root, "flat")} already exists; choose another login name`);
    expect(w.started).toEqual([]);
  });

  test("signing in an existing login needs its name, and one there isn't is refused saying how to add it", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent" }))).toThrow("Specify a login name to sign in, or add a new one with `shore provider auth add claude_agent`");
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "nobody" }))).toThrow('claude_agent has no login named "nobody"; add it with `shore provider auth add claude_agent nobody`');
    expect(w.started).toEqual([]);
  });

  test("a sign-in Claude won't start leaves nothing behind and says why", async () => {
    const w = await world();
    w.claude.down = "the sign-in page is down";
    const refused = await rejectionOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true }));
    expect([refused instanceof CommandError && refused.code, (refused as Error).message]).toEqual(["provider_error", "Failed to start sign-in: the sign-in page is down"]);
    expect(readdirSync(join(w.root, ".signing-in"))).toEqual([]);
    expect(statSync(join(w.root, ".signing-in")).mode & 0o777).toBe(0o700);
    w.claude.clears = true;
    expect(await outcomeOf(startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true })), "Claude cleared the folder itself").toThrow(/^Failed to start sign-in: the sign-in page is down$/);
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
    expect(cancelSignIn(w.ctx, { provider: "claude_agent", credential: "work" })).toEqual({ provider: "claude_agent", credential: "work", message: 'Cancelled sign-in for "work"; no changes made' });
    expect(cancelSignIn(w.ctx, { provider: "claude_agent", credential: "work" })).toEqual({ provider: "claude_agent", credential: "work", message: 'No pending sign-in for "work"' });
  });

  test("a login signed in takes over from the daemon's own, or from a login in use that is signed out, and otherwise calls stay where they are", async () => {
    const finish = async (w: World) => {
      await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
      return (await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })).message;
    };
    const first = await world();
    expect(await finish(first)).toBe(`Signed in "work" (work@example.com, pro); claude_agent now uses managed logins in ${first.root} instead of the daemon's default login`);
    expect(using()).toBe("work");
    const out = await world(CONFIG, { subscription: { status: "logged_out" } });
    await testCredential(out.ctx, { provider: "claude_agent", credential: "subscription" });
    expect(await finish(out)).toBe('Signed in "work" (work@example.com, pro)');
    expect(using()).toBe("work");
    const second = await world();
    signedIn(second, "a", "a@example.com");
    expect(await finish(second)).toBe('Signed in "work" (work@example.com, pro); claude_agent still uses "a@example.com"');
    expect(using()).toBe("a@example.com");
    const replaced = await world(CONFIG, { "a@example.com": { status: "logged_out" } });
    signedIn(replaced, "a", "a@example.com");
    await testCredential(replaced.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(await finish(replaced)).toBe('Signed in "work" (work@example.com, pro)');
    expect(using()).toBe("work");
  });

  test("a code Claude refuses is refused in Claude's words", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "refused#state-1" }))).toThrow(
      /^Claude rejected the authorization code \(Request failed with status code 400\); no changes made\. Codes are single-use and expire quickly; start sign-in again\.$/,
    );
  });

  test("a new login whose folder turns up while it signs in adds nothing and clears its sign-in", async () => {
    const w = await world();
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    mkdirSync(join(w.root, "work"));
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })))
      .toThrow(`Directory ${join(w.root, "work")} was created concurrently; no login added. Choose another name.`);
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
    expect(message).toBe("Signed in \"work@example.com\" (pro); using email as name because saving the custom name failed: the config is read-only; claude_agent still uses \"a@example.com\"");
    expect(logins(w).map((login) => login.name)).toEqual(["a@example.com", "work@example.com"]);
  });

  test("a login of the config signed back in keeps its name, though it shares an email with another, and one that isn't in the config goes by its email", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n`);
    signedIn(w, "other", "work@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work" });
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" })).message).toBe('Signed in "work" (work@example.com, pro); claude_agent still uses "work@example.com"');
    mkdirSync(join(w.root, "expired"));
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "expired" });
    w.signingInAs.email = "expired@example.com";
    expect((await finishSignIn(w.ctx, { provider: "claude_agent", credential: "expired", code: "the-code#state-2" })).message).toBe('Signed in "expired@example.com" (pro); claude_agent still uses "work@example.com"');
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
  test("a login is chosen by name or email and takes calls at once, and one that can't work isn't chosen", async () => {
    const w = await world(CONFIG, { out: { status: "logged_out" } });
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    await startSignIn(w.ctx, { provider: "claude_agent", credential: "work", add: true });
    await finishSignIn(w.ctx, { provider: "claude_agent", credential: "work", code: "the-code#state-1" });
    const config = await readFile(w.configPath, "utf8");

    const chosen = selectCredential(w.ctx, { provider: "claude_agent", credential: "WORK@example.com" });
    expect(chosen.message).toBe('claude_agent now uses "work"');
    expect(chosen.provider.pinned).toBeNull();
    expect(chosen.provider.credentials.map((login) => [login.name, login.in_use])).toEqual([["a@example.com", false], ["b@example.com", false], ["work", true]]);
    expect(using()).toBe("work");
    expect(await readFile(w.configPath, "utf8")).toBe(config);

    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: null })).toThrow(
      "claude_agent uses the login you choose; specify one with `shore provider auth use claude_agent <name>`",
    );
    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: "nobody" })).toThrow("no login named");
    mkdirSync(join(w.root, "out"));
    expect(await testCredential(w.ctx, { provider: "claude_agent", credential: "out" })).toMatchObject({ ok: false, standing: "signed_out" });
    expect(() => selectCredential(w.ctx, { provider: "claude_agent", credential: "out" })).toThrow("is signed out");
    expect(using()).toBe("work");
  });

  test("a login chosen is checked at once, so its limits are known", async () => {
    const asked: string[] = [];
    const checks = new Proxy({}, { get: (_target, name) => { asked.push(String(name)); return undefined; } });
    const w = await world(CONFIG, checks);
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    expect(asked).toEqual(["b@example.com"]);
  });

  test("the login chosen stays in use when it reaches its limits", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    observeClaudeRateLimit({ status: "rejected", rateLimitType: "seven_day", utilization: 1 }, "b@example.com");
    expect(using()).toBe("b@example.com");
    expect(logins(w).map((login) => [login.name, login.in_use, login.standing])).toEqual([["a@example.com", false, "not_checked"], ["b@example.com", true, "over_quota"]]);
  });

  test("renaming a login keeps its folder and the fact that it's in use", async () => {
    const w = await world();
    signedIn(w, "keysmash", "a@example.com");
    signedIn(w, "other", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const renamed = await updateCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com", rename: "personal" });
    expect(renamed.provider.credentials.find((login) => login.name === "personal")).toMatchObject({ hint: "a@example.com", in_use: true });
    expect(existsSync(join(w.root, "keysmash"))).toBe(true);
    expect(using()).toBe("personal");
    expect(await outcomeOf(updateCredential(w.ctx, { provider: "claude_agent", credential: "personal", rename: "b@example.com" }))).toThrow("already has a login");
  });

  test("a login can only be renamed, and anything else asked of it is refused, saying how to sign it in again", async () => {
    const w = await world();
    const change = async (args: Omit<Parameters<typeof updateCredential>[1], "provider">) => (await updateCredential(w.ctx, { provider: "claude_agent", ...args })).message;
    expect(await outcomeOf(change({ credential: "subscription", rename: "mine" }))).toThrow(`"subscription" is the daemon's default Claude login and cannot be renamed`);
    signedIn(w, "a", "a@example.com");
    const refusal = 'Logins of claude_agent can be renamed, and have nothing else to change; to sign "a@example.com" in again, use `shore provider auth login claude_agent a@example.com`';
    for (const args of [{ secret: "sk-0123456789abcdef" }, { warn_on_fallback: true }, { enabled: false }, { enabled: true }, {}, { enabled: false, rename: "see" }]) {
      expect(await outcomeOf(change({ credential: "a@example.com", ...args }))).toThrow(refusal);
    }
    expect(await outcomeOf(change({ credential: "a@example.com", rename: "a@example.com" }))).toThrow("No changes specified");
    expect(await readFile(w.configPath, "utf8")).toBe(CONFIG);
  });

  test("a renamed login names its folder in the config only when the folder goes by another name", async () => {
    const w = await world();
    signedIn(w, "b", "b@example.com");
    signedIn(w, "c", "c@example.com");
    const renamed = await updateCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com", rename: "personal" });
    expect(renamed.message).toBe('claude_agent login "b@example.com": renamed to "personal" (earlier usage stays under "b@example.com")');
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "c@example.com", rename: "c" });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "personal"\ndir = "b"\n\n[[providers.claude_agent.keys]]\nname = "c"\n`);
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "personal", rename: "b" });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "b"\n\n[[providers.claude_agent.keys]]\nname = "c"\n`);
    await updateCredential(w.ctx, { provider: "claude_agent", credential: "c", rename: "carol" });
    expect(await readFile(w.configPath, "utf8")).toBe(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "b"\n\n[[providers.claude_agent.keys]]\nname = "carol"\ndir = "c"\n`);
    expect(logins(w).map((login) => [login.name, login.hint, login.standing])).toEqual([["b", "b@example.com", "not_checked"], ["carol", "c@example.com", "not_checked"]]);
  });

  test("a renamed login takes its place by its new name among the logins at once", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    const entry = w.session.config.providers.get("claude_agent");
    if (entry === undefined) throw new Error("claude_agent isn't configured");
    updateLogin(w.ctx, { provider: "claude_agent", entry, file: w.configPath }, { provider: "claude_agent", credential: "a@example.com", rename: "zed" });
    expect(claudeLogins().map((login) => [login.account.name, login.in_use])).toEqual([["b@example.com", false], ["zed", true]]);
    expect(using()).toBe("zed");
  });

  test("logins have no order, keys or limits of their own", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    expect(() => orderCredentials(w.ctx, { provider: "claude_agent", order: ["a"] })).toThrow(
      "claude_agent uses the login you choose; specify one with `shore provider auth use claude_agent <name>`",
    );
    expect(await outcomeOf(addCredential(w.ctx, { provider: "claude_agent", secret: "sk-0123456789abcdef" }))).toThrow("uses Claude logins");
    expect(() => setCredentialLimit(w.ctx, { provider: "claude_agent", credential: "a@example.com", cost_usd: 5 })).toThrow("claude_agent uses Claude logins, which have no limits to set");
  });
});

describe("removing a login", () => {
  test("removing the login in use moves calls to another, deletes its saved sign-in and keeps the rest of its folder aside", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    selectCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    await refreshedProviderDetail(w.ctx, { provider: "claude_agent" });
    const removed = await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    const [aside] = readdirSync(join(w.root, ".removed"));
    expect(removed.message).toBe(
      `Removed claude_agent login "a@example.com" (credentials deleted, remaining files archived to ${join(w.root, ".removed", String(aside))}); active login switched to "b@example.com"`,
    );
    expect(removed.provider.credentials.map((login) => [login.name, login.in_use])).toEqual([["b@example.com", true]]);
    expect(existsSync(join(w.root, "a"))).toBe(false);
    expect(statSync(join(w.root, ".removed")).mode & 0o777).toBe(0o700);
    expect(aside).toStartWith("a-");
    expect(existsSync(join(w.root, ".removed", String(aside), ".claude.json"))).toBe(true);
    expect(existsSync(join(w.root, ".removed", String(aside), ".credentials.json"))).toBe(false);
    expect(await readFile(w.configPath, "utf8")).not.toContain("a@example.com");
    expect(using()).toBe("b@example.com");
  });

  test("removing the login in use moves calls to a login that is signed in, passing over one that is signed out", async () => {
    const w = await world(CONFIG, { "b@example.com": { status: "logged_out" } });
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    signedIn(w, "c", "c@example.com");
    await testCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    const removed = await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(removed.message).toEndWith('; active login switched to "c@example.com"');
    expect(using()).toBe("c@example.com");
  });

  test("removing a login not in use leaves calls where they are, and each folder removed, signed in or not, is kept aside", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    mkdirSync(join(w.root, "fresh"));
    const removed = await removeCredential(w.ctx, { provider: "claude_agent", credential: "b@example.com" });
    const [aside] = readdirSync(join(w.root, ".removed"));
    expect(removed.message).toBe(`Removed claude_agent login "b@example.com" (credentials deleted, remaining files archived to ${join(w.root, ".removed", String(aside))})`);
    await removeCredential(w.ctx, { provider: "claude_agent", credential: "fresh" });
    expect(readdirSync(join(w.root, ".removed")).map((folder) => folder.slice(0, folder.indexOf("-"))).sort()).toEqual(["b", "fresh"]);
    expect(logins(w).map((login) => [login.name, login.in_use])).toEqual([["a@example.com", true]]);
  });

  test("removing the only login that is signed in moves calls to the daemon's own, beside those that aren't signed in", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    mkdirSync(join(w.root, "fresh"));
    const removed = await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(removed.message).toEndWith('; active login switched to "subscription"');
    expect(removed.provider.credentials.map((login) => [login.name, login.in_use])).toEqual([["fresh", false], ["subscription", true]]);
    expect((await removeCredential(w.ctx, { provider: "claude_agent", credential: "fresh" })).message).toEndWith(`; no managed logins remain in ${w.root}, falling back to the daemon's default Claude login`);
  });

  test("a login the config names whose folder is gone, or isn't a folder, is only taken out of the config", async () => {
    const w = await world(`${CONFIG}\n[[providers.claude_agent.keys]]\nname = "work"\n\n[[providers.claude_agent.keys]]\nname = "flat"\n`);
    signedIn(w, "other", "other@example.com");
    writeFileSync(join(w.root, "flat"), "not a folder");
    expect((await removeCredential(w.ctx, { provider: "claude_agent", credential: "work" })).message).toBe('Removed claude_agent login "work" (credentials deleted)');
    expect((await removeCredential(w.ctx, { provider: "claude_agent", credential: "flat" })).message).toBe('Removed claude_agent login "flat" (credentials deleted)');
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
      expect(await outcomeOf(removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" }))).toThrow("the config is read-only");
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
    await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(w.closed).toEqual(["state-1"]);
    expect(await outcomeOf(finishSignIn(w.ctx, { provider: "claude_agent", credential: "a@example.com", code: "the-code#state-1" }))).toThrow("No pending sign-in");
  });

  test("a login something is running on isn't removed", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    signedIn(w, "b", "b@example.com");
    const release = holdClaudeAccount({ configDir: join(w.root, "a") });
    expect(await outcomeOf(removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" }))).toThrow("currently in use");
    expect(existsSync(join(w.root, "a", ".credentials.json"))).toBe(true);
    release();
    await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(existsSync(join(w.root, "a"))).toBe(false);
  });

  test("the last login hands over to the daemon's own, which itself isn't shore's to remove", async () => {
    const w = await world();
    signedIn(w, "a", "a@example.com");
    const removed = await removeCredential(w.ctx, { provider: "claude_agent", credential: "a@example.com" });
    expect(removed.message).toContain("daemon's default Claude login");
    expect(removed.provider.credentials.map((login) => login.name)).toEqual(["subscription"]);
    expect(await outcomeOf(removeCredential(w.ctx, { provider: "claude_agent", credential: "subscription" }))).toThrow("cannot be removed by Shore; run `claude auth logout` on the daemon host to sign out");
  });
});

describe("a login provider's status", () => {
  test("a login provider uses the login chosen, its logins are always on and never pinned, and it has no keys or spending of its own", async () => {
    const w = await world("");
    expect(addProvider(w.ctx, { name: "claude_agent" }).message).toBe("Added provider claude_agent; add a Claude login with `shore provider auth add claude_agent`");
    signedIn(w, "a", "a@example.com");
    const status = providerDetail(w.ctx, { provider: "claude_agent" });
    expect([status.selection, status.credential_kind, status.pinned, status.keys]).toEqual(["manual", "login", null, []]);
    expect(status.credentials.map((login) => [login.name, login.kind, login.enabled, login.pinned, login.warn_on_fallback, login.limit, login.env])).toEqual([["a@example.com", "login", true, false, false, null, null]]);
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
    expect(await outcomeOf(Promise.resolve().then(() => startSignIn(w.ctx, { provider: "work", add: true })))).toThrow("Claude logins are managed under provider claude_agent; specify claude_agent instead (e.g. `shore provider auth add claude_agent`)");
  });
});
