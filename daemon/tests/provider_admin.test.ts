import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import * as configCommands from "../src/commands/config.ts";
import { config, type ConfigContext } from "../src/commands/config.ts";
import {
  addCredential, addProvider, cancelSignIn, finishSignIn, listProviderStatuses, orderCredentials, providerDetail, providerPresets, providerUsers, refreshedProviderDetail, removeCredential, removeProvider,
  selectCredential, setCredentialLimit, startSignIn, testCredential, updateCredential, updateProvider, type ProviderAdminContext,
} from "../src/commands/provider_admin.ts";
import { loadConfig } from "../src/config/loader.ts";
import { characterPreferencesPath, emptyPreferences, globalPreferencesPath, saveCharacterPreferences, saveGlobalPreferences } from "../src/config/preferences.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { Ledger } from "../src/ledger/store.ts";
import { toCredentialsEntry } from "../src/config/providers.ts";
import { agyAccount, configureAgyAccount, refreshAgyAccount } from "../src/llm/agy_account.ts";
import { readCandidateEnv, resolveKeyCandidates } from "../src/llm/credentials.ts";
import { AGY_SIGNED_OUT, type AgyAccount } from "../src/llm/providers/agy_usage.ts";
import type { SignInFlow } from "../src/llm/claude_sign_in.ts";
import { closeSignIns } from "../src/llm/sign_in.ts";
import { SDK_VARIANTS } from "../src/llm/types.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { configureSecretStore, secretStoreFor } from "../src/llm/secret_store.ts";
import { configureCredentialStanding } from "../src/llm/credential_standing.ts";
import { openLedger } from "./support/ledger_fixture.ts";
import { outcomeOf } from "./support/outcome.ts";
import { GOOGLE_REJECTS_KEY } from "./support/google.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

afterAll(() => {
  restoreTestEnv();
  configureAgyAccount();
  configureSecretStore(undefined);
  configureCredentialStanding(undefined);
});

const SECRET = "sk-or-v1-0123456789abcdefWXYZ";

interface World { ctx: ProviderAdminContext; session: ConfigContext; configPath: string; seen: string[] }

type Answer = (url: URL) => Response | Promise<Response>;

const roster = (models = 2): Response => Response.json({ data: Array.from({ length: models }, (_, i) => ({ id: `m${String(i)}` })) });

function provider(status = 200, answer?: Answer): { fetchImpl: typeof fetch; seen: string[] } {
  const seen: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const headers = new Headers(init?.headers);
    seen.push(`${url.toString()} ${headers.get("authorization") ?? headers.get("x-api-key") ?? headers.get("x-goog-api-key") ?? ""}`);
    if (answer !== undefined) return await answer(url);
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status });
    return roster();
  }) as typeof fetch;
  return { fetchImpl, seen };
}

async function world(toml: string, options: { status?: number; answer?: Answer; env?: Record<string, string>; files?: Record<string, string> } = {}): Promise<World> {
  const root = await mkdtemp(testTmp("shore-provider-admin-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(configPath, toml);
  for (const [file, text] of Object.entries(options.files ?? {})) {
    await mkdir(dirname(join(root, "config", file)), { recursive: true });
    await writeFile(join(root, "config", file), text);
  }
  const env = {
    XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data-home"), XDG_CACHE_HOME: join(root, "cache-home"), XDG_RUNTIME_DIR: join(root, "run-home"),
  };
  for (const [name, value] of Object.entries(options.env ?? {})) setTestEnv(name, value);
  const loaded = loadConfig(configPath, { env, onWarn: () => {} });
  await mkdir(loaded.dirs.data, { recursive: true });
  configureSecretStore(loaded.dirs.data);
  configureCredentialStanding(loaded.dirs.cache);
  const session: ConfigContext = {
    config: loaded, configPath, characterName: undefined, activeModel: undefined, env,
    runtime: { reloadRuntimeConfig: () => {}, adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} },
  };
  const { fetchImpl, seen } = provider(options.status ?? 200, options.answer);
  return { ctx: { config: session, fetchImpl }, session, configPath, seen };
}

const NOW = Date.UTC(2026, 11, 1, 12);

const clocked = (w: World): ProviderAdminContext => ({ ...w.ctx, now: () => NOW });

const usedKey = (w: World, name: string): string | undefined => {
  const entry = w.session.config.providers.get(name);
  const [first] = resolveKeyCandidates(name, entry === undefined ? undefined : toCredentialsEntry(entry));
  return first === undefined ? undefined : readCandidateEnv(first);
};

describe("adding providers", () => {
  test("a known provider needs only its name and is usable at once", async () => {
    const w = await world("[chat]\nmodel = \"x:y\"\n");
    const added = addProvider(w.ctx, { name: "openrouter" });
    expect(added.provider.name).toBe("openrouter");
    expect(added.provider.sdk).toBe("openrouter");
    expect(added.provider.discovery_enabled).toBe(true);
    expect(w.session.config.providers.get("openrouter")).toBeDefined();
    expect(await readFile(w.configPath, "utf8")).toBe("[chat]\nmodel = \"x:y\"\n\n[providers.openrouter]\ndiscover = true\n");
  });

  test("a provider of the user's own needs an sdk and, for openai, a base url", async () => {
    const w = await world("");
    expect(() => addProvider(w.ctx, { name: "local" })).toThrow("no preset");
    expect(() => addProvider(w.ctx, { name: "local", sdk: "openai" })).toThrow("needs a base url");
    const added = addProvider(w.ctx, { name: "local", sdk: "openai", base_url: "http://localhost:11434/v1/", no_auth: true });
    expect(added.provider.base_url).toBe("http://localhost:11434/v1");
    expect(await readFile(w.configPath, "utf8")).toContain("[providers.local]\nsdk = \"openai\"\nbase_url = \"http://localhost:11434/v1\"\n");
    expect(added.provider.credentials.map((c) => c.kind)).toEqual(["none"]);
    expect(usedKey(w, "local")).toBe("");
  });

  test("any name is free now that the command comes first, but one taken with - and _ swapped is refused", async () => {
    const w = await world("[providers.opencode-go]\ndiscover = true\n");
    for (const name of ["add", "models", "refresh"]) expect(addProvider(w.ctx, { name, sdk: "openai", base_url: "http://localhost:11434/v1" }).message).toBe(`Added provider ${name}`);
    expect(() => addProvider(w.ctx, { name: "opencode_go" })).toThrow("provider \"opencode-go\" is already configured; change it with `shore provider set opencode-go`");
    expect(providerDetail(w.ctx, { provider: "opencode_go" }).name).toBe("opencode-go");
  });
});

describe("where a provider's requests go", () => {
  test("a known provider with no base url of its own shows its vendor's address, and one shore has no address for shows none", async () => {
    const known = {
      anthropic: "https://api.anthropic.com",
      openai: "https://api.openai.com/v1",
      deepseek: "https://api.deepseek.com",
      openrouter: "https://openrouter.ai/api/v1",
      moonshot: "https://api.moonshot.ai/v1",
      moonshotai: "https://api.moonshot.ai/v1",
      xai: "https://api.x.ai/v1",
      zhipuai: "https://open.bigmodel.cn/api/paas/v4",
      "zai-api": "https://api.z.ai/api/paas/v4",
      "zai-sub": "https://api.z.ai/api/coding/paas/v4",
      nanogpt: "https://nano-gpt.com/api/v1",
      "opencode-go": "https://opencode.ai/zen/go/v1",
      gemini: null,
      mine: "http://127.0.0.1:9/v1",
    };
    const sections = Object.keys(known).map((name) => `[providers.${name}]\n${name === "mine" ? "sdk = \"openai\"\nbase_url = \"http://127.0.0.1:9/v1\"\n" : ""}`);
    const w = await world(sections.join("\n"));
    expect(Object.fromEntries(listProviderStatuses(w.ctx).providers.map((p) => [p.name, p.base_url]))).toEqual(known);
  });
});

describe("keys", () => {
  test("a key typed into shore is checked, kept out of the config and shown only by its last four characters", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    const added = await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: ` ${SECRET}\n` });
    expect(added.message).toContain("works · 2 models");
    expect(w.seen.every((line) => line.endsWith(`Bearer ${SECRET}`))).toBe(true);
    const text = await readFile(w.configPath, "utf8");
    expect(text).not.toContain(SECRET);
    expect(text).toContain("[[providers.openrouter.keys]]\nname = \"work\"\n");
    const file = join(w.session.config.dirs.data, "provider_secrets.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toContain(SECRET);
    const [work] = added.provider.credentials;
    expect(work).toMatchObject({ name: "work", kind: "api_key", standing: "works", hint: "…WXYZ", env: null, in_use: true });
    expect(JSON.stringify(listProviderStatuses(w.ctx))).not.toContain(SECRET);
    expect(JSON.stringify(config(w.session, {}))).not.toContain(SECRET);
    expect(usedKey(w, "openrouter")).toBe(SECRET);
  });

  test("a key is checked against the endpoint its provider answers on, and only a clear answer is remembered", async () => {
    const at = (path: string, reply: () => Response): Answer => (url) => (url.pathname.endsWith(path) ? reply() : roster());
    const gemini = { models: [
      { name: "models/gemini-3-pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
    ] };
    const keyed = (url: string): string => `${url} ${SECRET}`;
    const bearer = (url: string): string => `${url} Bearer ${SECRET}`;
    const nano = '[providers.mygpt]\nsdk = "nanogpt"\nbase_url = "https://nano.example/api/v1"\n';
    const unsaved = "; the key wasn't saved. Skipping the check (--no-check) saves it";
    const rows: [string, string, Answer, string, string[], (string | null)[] | null][] = [
      ["[providers.gemini]\n", "gemini", () => Response.json(gemini), "works · 1 models",
        [keyed("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000")], ["1 models"]],
      ["[providers.gemini]\n", "gemini", () => Response.json(GOOGLE_REJECTS_KEY, { status: 400 }), `gemini rejected: HTTP 400${unsaved} anyway`,
        [keyed("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000")], null],
      ["[providers.anthropic]\n", "anthropic", () => roster(), "works · 2 models", [keyed("https://api.anthropic.com/v1/models")], ["2 models"]],
      ["[providers.openrouter]\n", "openrouter", at("/key", () => { throw new Error("connection reset"); }),
        `couldn't check: connection reset${unsaved} without asking`, [bearer("https://openrouter.ai/api/v1/key")], null],
      ["[providers.openrouter]\n", "openrouter", at("/key", () => Response.json({}, { status: 400 })),
        `couldn't check: provider openrouter: discovery HTTP 400${unsaved} without asking`, [bearer("https://openrouter.ai/api/v1/key")], null],
      [nano, "mygpt", at("/usage", () => Response.json({ active: true, state: "active" })), "works · 2 models",
        [bearer("https://nano.example/api/subscription/v1/usage"), bearer("https://nano.example/api/v1/models")], ["2 models"]],
      [nano, "mygpt", at("/usage", () => Response.json({}, { status: 401 })), `mygpt rejected: HTTP 401${unsaved} anyway`,
        [bearer("https://nano.example/api/subscription/v1/usage")], null],
      ['[providers.bare]\nsdk = "openai"\n', "bare", () => roster(), "not checked · not checked: this provider has no endpoint shore can ask", [], [null]],
    ];
    const outcomes: unknown[] = [];
    for (const [toml, name, answer] of rows) {
      const w = await world(toml, { answer });
      try {
        const added = await addCredential(w.ctx, { provider: name, name: "work", secret: SECRET });
        outcomes.push([added.message.slice(added.message.indexOf(" · ") + 3), w.seen, added.provider.credentials.map((c) => c.detail)]);
      } catch (e) {
        outcomes.push([e instanceof Error ? e.message : String(e), w.seen, null]);
      }
    }
    expect(outcomes).toEqual(rows.map(([, , , said, seen, details]) => [said, seen, details]));
  });

  test("a key the provider rejects is not saved", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n", { status: 401 });
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET }))).toThrow("rejected: HTTP 401");
    expect(await readFile(w.configPath, "utf8")).not.toContain("keys");
    expect(await outcomeOf(stat(join(w.session.config.dirs.data, "provider_secrets.json")))).toThrow();
    const unchecked = await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    expect(unchecked.provider.credentials[0]?.standing).toBe("not_checked");
  });

  test("a second key keeps the environment key first, and order, pin and removal all change which key calls use", async () => {
    const w = await world("[providers.deepseek]\napi_key_env = \"SHORE_PROVIDER_ADMIN_DEEPSEEK_KEY\"\n", { env: { SHORE_PROVIDER_ADMIN_DEEPSEEK_KEY: "sk-env-key-0000000001" } });
    await addCredential(w.ctx, { provider: "deepseek", name: "spare", secret: SECRET, no_check: true });
    expect(w.session.config.providers.get("deepseek")?.keys.map((k) => k.name)).toEqual(["default", "spare"]);
    expect(usedKey(w, "deepseek")).toBe("sk-env-key-0000000001");

    orderCredentials(w.ctx, { provider: "deepseek", order: ["spare"] });
    expect(w.session.config.providers.get("deepseek")?.keys.map((k) => k.name)).toEqual(["spare", "default"]);
    expect(usedKey(w, "deepseek")).toBe(SECRET);

    const pinned = selectCredential(w.ctx, { provider: "deepseek", credential: "default" });
    expect(pinned.provider.pinned).toBe("default");
    const entry = w.session.config.providers.get("deepseek");
    expect(resolveKeyCandidates("deepseek", entry === undefined ? undefined : toCredentialsEntry(entry)).map((c) => c.name)).toEqual(["default"]);

    const removed = removeCredential(w.ctx, { provider: "deepseek", credential: "default" });
    expect(removed.provider.pinned).toBeNull();
    expect(usedKey(w, "deepseek")).toBe(SECRET);
    expect(await readFile(w.configPath, "utf8")).not.toContain("pin");
  });

  test("an order names each key once, and says the order it set and the key a pin still keeps to", async () => {
    const w = await world('[providers.openrouter]\n[[providers.openrouter.keys]]\nname = "a"\napi_key_env = "SHORE_TEST_KEY_A"\n[[providers.openrouter.keys]]\nname = "b"\napi_key_env = "SHORE_TEST_KEY_B"\n');
    expect(() => orderCredentials(w.ctx, { provider: "openrouter", order: ["b", " b "] })).toThrow("each key can appear once in the order");
    expect(orderCredentials(w.ctx, { provider: "openrouter", order: ["b"] }).message).toBe("openrouter tries its keys in this order: b, a");
    selectCredential(w.ctx, { provider: "openrouter", credential: "a" });
    const pinned = orderCredentials(w.ctx, { provider: "openrouter", order: ["a"] });
    expect([pinned.message, pinned.provider.pinned]).toEqual(['openrouter tries its keys in this order: a, b (but uses only "a")', "a"]);
  });

  test("going back from one key to all of them says so and takes the pin out, and a disabled key can't be the only one", async () => {
    const w = await world('[providers.openrouter]\n[[providers.openrouter.keys]]\nname = "a"\napi_key_env = "SHORE_TEST_KEY_A"\n[[providers.openrouter.keys]]\nname = "b"\napi_key_env = "SHORE_TEST_KEY_B"\n');
    selectCredential(w.ctx, { provider: "openrouter", credential: "a" });
    await updateCredential(w.ctx, { provider: "openrouter", credential: "b", enabled: false });
    expect(() => selectCredential(w.ctx, { provider: "openrouter", credential: "b" })).toThrow('"b" is disabled; enable it before using only it');
    const auto = selectCredential(w.ctx, { provider: "openrouter", credential: null });
    expect([auto.message, auto.provider.pinned]).toEqual(["openrouter picks its key automatically again: the first one that works, in order", null]);
    expect(await readFile(w.configPath, "utf8")).not.toContain("pin");
  });

  test("removing a key forgets its saved value and what was known of it, so a key added again under its name starts unchecked", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET });
    removeCredential(w.ctx, { provider: "openrouter", credential: "work" });
    expect(secretStoreFor(w.session.config.dirs.data).get("openrouter", "work")).toBeUndefined();
    const again = await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: `${SECRET}2`, no_check: true });
    expect(again.provider.credentials.map((c) => [c.name, c.standing])).toEqual([["work", "not_checked"]]);
  });

  test("a key added to a provider already reading its default variable goes after it, under a name of its own", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n", { env: { OPENROUTER_API_KEY: "sk-or-env-0000000000001" } });
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "default", secret: SECRET, no_check: true }))).toThrow("reads from OPENROUTER_API_KEY");
    const added = await addCredential(w.ctx, { provider: "openrouter", secret: SECRET, no_check: true });
    expect(added.provider.credentials.map((c) => [c.name, c.kind])).toEqual([["default", "env"], ["key2", "api_key"]]);
    expect(usedKey(w, "openrouter")).toBe("sk-or-env-0000000000001");
  });

  test("renaming a stored key keeps its value, and disabling the pinned key unpins it", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    await addCredential(w.ctx, { provider: "openrouter", name: "home", secret: `${SECRET}2`, no_check: true });
    selectCredential(w.ctx, { provider: "openrouter", credential: "work" });
    const renamed = await updateCredential(w.ctx, { provider: "openrouter", credential: "work", rename: "office" });
    expect(renamed.provider.pinned).toBe("office");
    expect(usedKey(w, "openrouter")).toBe(SECRET);
    const disabled = await updateCredential(w.ctx, { provider: "openrouter", credential: "office", enabled: false });
    expect(disabled.provider.pinned).toBeNull();
    expect(usedKey(w, "openrouter")).toBe(`${SECRET}2`);
  });

  test("a key that can't be added says why: no key needed, both or neither of a key and a variable, a name that won't do or is taken", async () => {
    const free = await world("[providers.openrouter]\nno_auth = true\n");
    expect(await outcomeOf(addCredential(free.ctx, { provider: "openrouter", secret: SECRET }))).toThrow("openrouter is set to need no key; turn that off first with `shore provider set openrouter --auth`");
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    for (const args of [{ provider: "openrouter" }, { provider: "openrouter", secret: SECRET, env: "SHORE_ADMIN_KEY" }]) {
      expect(await outcomeOf(addCredential(w.ctx, args))).toThrow("give the key itself or the name of an environment variable that holds it, not both");
    }
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "bad name", secret: SECRET, no_check: true }))).toThrow('key names use letters, digits, ., _, @ and -: "bad name"');
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "Work", secret: SECRET, no_check: true }))).toThrow('openrouter already has a key named "Work"; pick another name or replace it with `auth Work --replace`');
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "env", env: " 1BAD " }))).toThrow('" 1BAD " isn\'t an environment variable name');
  });

  test("a key read from a variable is named by it, trimmed, and says whether the daemon has it yet", async () => {
    unsetTestEnv("SHORE_ADMIN_UNSET_KEY");
    const w = await world("[providers.openrouter]\ndiscover = true\n", { env: { SHORE_ADMIN_EMPTY_KEY: "", SHORE_ADMIN_SET_KEY: SECRET } });
    const unset = await addCredential(w.ctx, { provider: "openrouter", name: "later", env: " SHORE_ADMIN_UNSET_KEY " });
    expect(unset.message).toContain('Added key "later" to openrouter, read from SHORE_ADMIN_UNSET_KEY, which isn\'t set on the daemon yet');
    expect(await readFile(w.configPath, "utf8")).toContain('api_key_env = "SHORE_ADMIN_UNSET_KEY"');
    const empty = await addCredential(w.ctx, { provider: "openrouter", name: "blank", env: "SHORE_ADMIN_EMPTY_KEY" });
    expect(empty.message).toContain("read from SHORE_ADMIN_EMPTY_KEY, which isn't set on the daemon yet");
    const set = await addCredential(w.ctx, { provider: "openrouter", name: "now", env: "SHORE_ADMIN_SET_KEY" });
    expect(set.message).toContain('Added key "now" to openrouter, read from SHORE_ADMIN_SET_KEY · works');
    const typed = await addCredential(w.ctx, { provider: "openrouter", name: "typed", secret: SECRET, no_check: true });
    expect(typed.message).toContain('Added key "typed" to openrouter, saved on the daemon (…WXYZ) · not checked');
  });

  test("a key whose config can't be written isn't kept, and a replacement whose config can't be written puts the old key back", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    const store = () => secretStoreFor(w.session.config.dirs.data);
    const failing = spyOn(configCommands, "commitConfigEdits").mockImplementation(() => { throw new Error("the config is read-only"); });
    try {
      expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true }))).toThrow("the config is read-only");
    } finally { failing.mockRestore(); }
    expect(store().get("openrouter", "work")).toBeUndefined();
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    await addCredential(w.ctx, { provider: "openrouter", name: "lost", secret: `${SECRET}2`, no_check: true });
    store().remove("openrouter", "lost");
    const failingAgain = spyOn(configCommands, "commitConfigEdits").mockImplementation(() => { throw new Error("the config is read-only"); });
    try {
      for (const credential of ["work", "lost"]) expect(await outcomeOf(updateCredential(w.ctx, { provider: "openrouter", credential, secret: `${SECRET}9`, no_check: true }))).toThrow("the config is read-only");
    } finally { failingAgain.mockRestore(); }
    expect([store().get("openrouter", "work"), store().get("openrouter", "lost")]).toEqual([SECRET, undefined]);
  });

  test("changing a key says what changed: on or off, how it moves on, its name, its pin and its value", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET });
    await addCredential(w.ctx, { provider: "openrouter", name: "home", secret: `${SECRET}2`, no_check: true });
    selectCredential(w.ctx, { provider: "openrouter", credential: "home" });
    const change = async (args: Omit<Parameters<typeof updateCredential>[1], "provider">) => (await updateCredential(w.ctx, { provider: "openrouter", ...args })).message;
    expect(await change({ credential: "work", enabled: false })).toBe('openrouter key "work": disabled');
    expect(await change({ credential: "work", enabled: true })).toBe('openrouter key "work": enabled');
    expect(await change({ credential: "home", enabled: true })).toBe('openrouter key "home": enabled');
    expect(await change({ credential: "work", warn_on_fallback: true })).toBe('openrouter key "work": warns when calls move past it');
    expect(await readFile(w.configPath, "utf8")).toContain("warn_on_fallback = true");
    expect(await change({ credential: "work", warn_on_fallback: false })).toBe('openrouter key "work": moves on quietly');
    expect(await readFile(w.configPath, "utf8")).toContain("warn_on_fallback = false");
    expect(await outcomeOf(change({ credential: "work", rename: "no good" }))).toThrow('key names use letters, digits, ., _, @ and -: "no good"');
    expect(await outcomeOf(change({ credential: "work", rename: "HOME" }))).toThrow('openrouter already has a key named "HOME"');
    expect(await change({ credential: "work", rename: "work" })).toBe('openrouter key "work": renamed to "work" (earlier usage stays under "work")');
    const renamed = await updateCredential(w.ctx, { provider: "openrouter", credential: "work", rename: "office" });
    expect([renamed.provider.pinned, renamed.provider.credentials.find((c) => c.name === "office")?.standing]).toEqual(["home", "works"]);
    expect(await change({ credential: "home", enabled: false })).toBe('openrouter key "home": disabled, no longer the only key used');
    expect(await outcomeOf(change({ credential: "office" }))).toThrow("nothing to change");
  });

  test("a replaced key is checked unless told not to, and what is known of it follows the check", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET });
    const standing = () => providerDetail(w.ctx, { provider: "openrouter" }).credentials[0]?.standing;
    expect(standing()).toBe("works");
    const asked = w.seen.length;
    const unchecked = await updateCredential(w.ctx, { provider: "openrouter", credential: "work", secret: `${SECRET}2`, no_check: true });
    expect([unchecked.message, w.seen.length, standing(), secretStoreFor(w.session.config.dirs.data).get("openrouter", "work")]).toEqual(['openrouter key "work": key replaced (…XYZ2) · not checked', asked, "not_checked", `${SECRET}2`]);
    const checked = await updateCredential(w.ctx, { provider: "openrouter", credential: "work", secret: SECRET });
    expect([checked.message.startsWith('openrouter key "work": key replaced (…WXYZ) · works'), w.seen.length > asked, standing()]).toEqual([true, true, "works"]);
    const rejecting = await world("[providers.openrouter]\ndiscover = true\n", { status: 401 });
    await addCredential(rejecting.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    expect(await outcomeOf(updateCredential(rejecting.ctx, { provider: "openrouter", credential: "work", secret: `${SECRET}3` }))).toThrow("the key wasn't replaced. Skipping the check (--no-check) replaces it anyway");
    expect(secretStoreFor(rejecting.session.config.dirs.data).get("openrouter", "work")).toBe(SECRET);
  });

  test("a spend limit is a budget for that key alone, and stays out of the reported budgets", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    const limited = setCredentialLimit(w.ctx, { provider: "openrouter", credential: "work", cost_usd: 20, period: "week" });
    expect(limited.provider.credentials[0]?.limit).toMatchObject({ cost_usd: 20, period: "week" });
    expect(w.session.config.app.budgets.map((b) => ({ provider: b.provider, api_key: b.api_key, cost_usd: b.cost_usd, period: b.period, limit_action: b.limit_action })))
      .toEqual([{ provider: "openrouter", api_key: "work", cost_usd: 20, period: "week", limit_action: "block" }]);
    expect((config(w.session, { key: "budgets" }) as { config: unknown }).config).toEqual([]);
    expect(await readFile(w.configPath, "utf8")).toContain("spend_limit_usd = 20.0\nspend_period = \"week\"");
    setCredentialLimit(w.ctx, { provider: "openrouter", credential: "work", cost_usd: null });
    expect(w.session.config.app.budgets).toEqual([]);
  });

  test("each key's spending limit reports that key's own spend, whatever other budgets and other providers' keys there are", async () => {
    const w = await world([
      "[providers.openrouter]", "[[providers.openrouter.keys]]", 'name = "work"', 'api_key_env = "SHORE_TEST_OR_WORK"', "spend_limit_usd = 20",
      "[[providers.openrouter.keys]]", 'name = "home"', 'api_key_env = "SHORE_TEST_OR_HOME"', "spend_limit_usd = 20",
      "[providers.deepseek]", "[[providers.deepseek.keys]]", 'name = "work"', 'api_key_env = "SHORE_TEST_DS_WORK"', "spend_limit_usd = 5",
      "[[budgets]]", 'name = "nobody"', "cost_usd = 1", 'period = "month"', 'provider = "openrouter"', 'api_key = "work"', 'character = "nobody"', "",
    ].join("\n"));
    const ledgerPath = join(w.session.config.dirs.data, "ledger.db");
    Ledger.create(ledgerPath).close();
    const db = openLedger(ledgerPath);
    for (const [spender, key, cost] of [["openrouter", "work", 3], ["openrouter", "home", 1], ["deepseek", "work", 7]] as const) {
      db.query(
        `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
         VALUES (?1, 'ada', ?2, ?3, 'm', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', ?4)`,
      ).run(new Date().toISOString(), spender, key, cost);
    }
    db.close();
    try {
      const spent = listProviderStatuses({ ...w.ctx, ledgerPath }).providers.flatMap((status) =>
        status.credentials.map((credential) => [status.name, credential.name, credential.limit?.spent_usd, credential.limit?.at_limit]));
      expect(spent).toEqual([["deepseek", "work", 7, true], ["openrouter", "work", 3, false], ["openrouter", "home", 1, false]]);
    } finally {
      closeLedgers();
    }
  });

  test("testing a key records what the provider said", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n", { status: 401 });
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    expect(await testCredential(w.ctx, { provider: "openrouter", credential: "work" })).toMatchObject({ ok: false, standing: "invalid" });
    expect(providerDetail(w.ctx, { provider: "openrouter" }).credentials[0]?.standing).toBe("invalid");
  });
});

describe("keys read from the daemon's environment", () => {
  const TOML = [
    "[providers.deepseek]", "[providers.openrouter]", "[[providers.openrouter.keys]]", 'name = "ci"', 'api_key_env = "SHORE_TEST_UNSET_OPENROUTER_KEY"',
    "[[providers.openrouter.keys]]", 'name = "saved"', "",
  ].join("\n");

  test("a provider with no keys of its own says which variable it reads, and a key that reads a variable says to change it there", async () => {
    const w = await world(TOML);
    expect(await outcomeOf(updateCredential(w.ctx, { provider: "deepseek", credential: "work", enabled: false }))).toThrow(
      "deepseek has no keys of its own yet; it reads DEEPSEEK_API_KEY from the daemon's environment. Add one with `shore provider auth add deepseek`",
    );
    expect(await outcomeOf(updateCredential(w.ctx, { provider: "openrouter", credential: "work", enabled: false }))).toThrow(
      'openrouter has no key named "work"; its keys are ci, saved',
    );
    expect(await outcomeOf(updateCredential(w.ctx, { provider: "openrouter", credential: "ci", secret: SECRET, no_check: true }))).toThrow(
      '"ci" reads SHORE_TEST_UNSET_OPENROUTER_KEY from the daemon\'s environment; change it there, or remove it and add the key itself',
    );
    const replaced = await updateCredential(w.ctx, { provider: "openrouter", credential: "saved", secret: SECRET, no_check: true });
    expect(replaced.provider.credentials.map((credential) => [credential.name, credential.kind, credential.env])).toEqual([["ci", "env", "SHORE_TEST_UNSET_OPENROUTER_KEY"], ["saved", "api_key", null]]);
  });

  test("testing a key that has nothing behind it says what is missing without asking the provider", async () => {
    const w = await world(TOML);
    expect(await testCredential(w.ctx, { provider: "openrouter", credential: "ci" })).toEqual({
      provider: "openrouter", credential: "ci", ok: false, standing: "missing", detail: "SHORE_TEST_UNSET_OPENROUTER_KEY is not set on the daemon", model_count: null,
    });
    expect(await testCredential(w.ctx, { provider: "openrouter", credential: "saved" })).toEqual({
      provider: "openrouter", credential: "saved", ok: false, standing: "missing", detail: "no key saved on the daemon", model_count: null,
    });
    expect(w.seen).toEqual([]);
  });

  test("a provider's status shows the variable it reads when it has no keys of its own, and what each key is missing", async () => {
    const w = await world(TOML);
    const shown = (name: string): unknown[] => providerDetail(w.ctx, { provider: name }).credentials.map((credential) =>
      [credential.name, credential.kind, credential.enabled, credential.standing, credential.detail, credential.env, credential.in_use, credential.warn_on_fallback]);
    unsetTestEnv("DEEPSEEK_API_KEY");
    expect(shown("deepseek")).toEqual([["default", "env", true, "missing", "DEEPSEEK_API_KEY is not set on the daemon", "DEEPSEEK_API_KEY", false, false]]);
    setTestEnv("DEEPSEEK_API_KEY", "sk-ds-env-0000000000003");
    expect(shown("deepseek")).toEqual([["default", "env", true, "not_checked", null, "DEEPSEEK_API_KEY", true, false]]);
    expect(shown("openrouter")).toEqual([
      ["ci", "env", true, "missing", "SHORE_TEST_UNSET_OPENROUTER_KEY is not set on the daemon", "SHORE_TEST_UNSET_OPENROUTER_KEY", false, false],
      ["saved", "api_key", true, "missing", "no key saved on the daemon", null, false, false],
    ]);
  });

  test("removing a provider's last key says which variable it reads from then on", async () => {
    const w = await world('[providers.openrouter]\n[[providers.openrouter.keys]]\nname = "a"\napi_key_env = "SHORE_TEST_KEY_A"\n[[providers.openrouter.keys]]\nname = "b"\napi_key_env = "SHORE_TEST_KEY_B"\n');
    expect(removeCredential(w.ctx, { provider: "openrouter", credential: "a" }).message).toBe('Removed key "a" from openrouter');
    expect(removeCredential(w.ctx, { provider: "openrouter", credential: "b" }).message)
      .toBe('Removed key "b" from openrouter; openrouter now reads OPENROUTER_API_KEY from the daemon\'s environment');
  });

  test("a provider's status counts the models it has found and how many of them ignore_models hides", async () => {
    const w = await world('[providers.openrouter]\ndiscover = true\nignore_models = ["tucked-*"]\n[providers.deepseek]\n');
    await writeCache(cachePath(w.session.config.dirs.cache, "openrouter"), {
      version: CACHE_VERSION, provider_key: "openrouter", fetched_at: "2026-11-12T10:00:00Z",
      models: ["open-a", "open-b", "tucked-away"].map((id) => ({ provider_key: "openrouter", model_id: id, sdk: "openai", discovered_at: "2026-11-12T10:00:00Z" })),
    });
    expect(providerDetail(w.ctx, { provider: "openrouter" })).toMatchObject({
      discovery_enabled: true, ignore_models: ["tucked-*"], cache: { present: true, models: 3, visible: 2, hidden: 1, fetched_at: "2026-11-12T10:00:00Z" },
    });
    expect(providerDetail(w.ctx, { provider: "deepseek" })).toMatchObject({
      discovery_enabled: false, ignore_models: [], cache: { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null },
    });
  });

  test("turning no_auth off says keys are needed again and takes the line out of the file", async () => {
    const w = await world('[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\nno_auth = true\n');
    expect(updateProvider(w.ctx, { provider: "local", base_url: "http://127.0.0.1:8/v1" }).message).toBe("local: base url http://127.0.0.1:8/v1");
    expect(updateProvider(w.ctx, { provider: "local", no_auth: false }).message).toBe("local: keys needed again");
    expect(await readFile(w.configPath, "utf8")).toBe('[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:8/v1"\n');
  });
});

describe("removing providers", () => {
  test("a provider still in use is not removed, and the refusal names what uses it", async () => {
    const w = await world("[chat]\nmodel = \"openrouter:anthropic/claude\"\n\n[providers.openrouter]\ndiscover = true\n");
    expect(() => removeProvider(w.ctx, { provider: "openrouter" })).toThrow("chat.model (openrouter:anthropic/claude)");
  });

  test("what uses a provider is every config, character overlay, character's pick, live thread and default pick that names it, each once, and anything that can't be read", async () => {
    const w = await world('[chat]\nmodel = "x:y"\n\n[triggers]\nmodel = "openrouter:t"\n\n[providers.openrouter]\ndiscover = true\n');
    const configDir = w.session.config.dirs.config;
    const data = w.session.config.dirs.data;
    const overlay = async (character: string, toml: string) => {
      await mkdir(join(configDir, "characters", character), { recursive: true });
      await writeFile(join(configDir, "characters", character, "config.toml"), toml);
    };
    await overlay("ada", '[chat]\nmodel = "openrouter:a"\n');
    await overlay("bo", '[triggers]\nmodel = "openrouter:t"\n\n[subagents]\nmodel = "openrouter:i"\n');
    await overlay("cy", "[chat\n");
    await mkdir(join(configDir, "characters", "dee"), { recursive: true });
    saveCharacterPreferences(data, "ada", { ...emptyPreferences(), selected: { provider: "openrouter", modelId: "m" } });
    saveCharacterPreferences(data, "bo", { ...emptyPreferences(), selected: { provider: "deepseek", modelId: "chat" } });
    await mkdir(join(data, "dee", "preferences"), { recursive: true });
    await writeFile(characterPreferencesPath(data, "dee"), "[selected\n");
    saveGlobalPreferences(data, { ...emptyPreferences(), selected: { provider: "openrouter", modelId: "d" } });
    const threads: Record<string, { id: string; chat_model?: string; archived?: string }[]> = {
      ada: [{ id: "main" }, { id: "story", chat_model: "openrouter:s" }, { id: "old", chat_model: "openrouter:o", archived: "2026-11-27T10:00:00Z" }, { id: "other", chat_model: "deepseek:chat" }],
      cy: [{ id: "lamp", chat_model: "openrouter:c" }],
      dee: [{ id: "ring", chat_model: "openrouter:r" }],
    };
    const ctx = { ...w.ctx, threads: { listThreads: (character: string) => threads[character] ?? [] } };

    expect(providerUsers(ctx, "openrouter")).toEqual([
      "triggers.model (openrouter:t)",
      "ada's chat.model (openrouter:a)",
      "ada's model (openrouter:m)",
      "ada's thread story (openrouter:s)",
      "bo's subagents.model (openrouter:i)",
      "cy's config, which can't be read",
      "cy's thread lamp (openrouter:c)",
      "dee's model preferences, which can't be read",
      "dee's thread ring (openrouter:r)",
      "the default model (openrouter:d)",
    ]);
    await writeFile(globalPreferencesPath(data), "[selected\n");
    expect(providerUsers(ctx, "openrouter").slice(-3)).toEqual(["dee's model preferences, which can't be read", "dee's thread ring (openrouter:r)", "the default model preferences, which can't be read"]);
  });

  test("a provider only sub-agents run on is still in use", async () => {
    const w = await world("[subagents]\nmodel = \"openrouter:anthropic/claude\"\n\n[providers.openrouter]\ndiscover = true\n");
    expect(() => removeProvider(w.ctx, { provider: "openrouter" })).toThrow("subagents.model (openrouter:anthropic/claude)");
  });

  test("removing a provider takes its tables, keys and limits with it and leaves the rest of the file alone", async () => {
    const w = await world("# mine\n[chat]\nmodel = \"x:y\"\n\n[providers.openrouter]\ndiscover = true\nmax_output_tokens = 4096\n\n[providers.deepseek]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    setCredentialLimit(w.ctx, { provider: "openrouter", credential: "work", cost_usd: 5 });
    const removed = removeProvider(w.ctx, { provider: "openrouter" });
    expect(removed).toMatchObject({ provider: "openrouter", keys_removed: 1, limits_removed: 1 });
    expect(await readFile(w.configPath, "utf8")).toBe("# mine\n[chat]\nmodel = \"x:y\"\n\n[providers.deepseek]\ndiscover = true\n");
    expect(w.session.config.providers.get("openrouter")).toBeUndefined();
    expect(await readFile(join(w.session.config.dirs.data, "provider_secrets.json"), "utf8")).not.toContain(SECRET);
  });
});

describe("presets", () => {
  test("each preset says how it signs in, where it's reached, which variable holds its key, and whether it's configured already", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    const listed = providerPresets({ config: w.session.config });
    expect(listed.presets.map((preset) => preset.name)).toEqual([
      "anthropic", "openrouter", "openai", "deepseek", "moonshotai", "gemini", "xai", "zhipuai", "zai-api", "zai-sub", "nanogpt", "opencode-go", "claude_agent", "agy",
    ]);
    const shown = Object.fromEntries(listed.presets.map((preset) => [preset.name, preset]));
    expect(shown["agy"]).toEqual({ name: "agy", sdk: "agy", base_url: null, credential_kind: "none", api_key_env: null, discover: true, configured: false });
    expect([shown["openrouter"], shown["anthropic"], shown["claude_agent"]]).toEqual([
      { name: "openrouter", sdk: "openrouter", base_url: "https://openrouter.ai/api/v1", credential_kind: "api_key", api_key_env: "OPENROUTER_API_KEY", discover: true, configured: true },
      { name: "anthropic", sdk: "anthropic", base_url: "https://api.anthropic.com", credential_kind: "api_key", api_key_env: "ANTHROPIC_API_KEY", discover: true, configured: false },
      { name: "claude_agent", sdk: "claude_agent", base_url: null, credential_kind: "login", api_key_env: null, discover: true, configured: false },
    ]);
    expect(listed.sdks).toEqual([...SDK_VARIANTS]);
  });
});

describe("finding a provider and its file", () => {
  test("a provider that isn't configured is refused with the names of those that are", async () => {
    const none = await world("");
    expect(() => providerDetail(none.ctx, { provider: "openrouter" })).toThrow('no provider named "openrouter" (none are configured yet); add one with `shore provider add openrouter`');
    const some = await world("[providers.openrouter]\n[providers.deepseek]\n");
    expect(() => providerDetail(some.ctx, { provider: "mine" })).toThrow('no provider named "mine" (configured: deepseek, openrouter); add one with `shore provider add mine`');
    expect(providerDetail(some.ctx, { provider: " openrouter " }).name).toBe("openrouter");
  });

  test("a provider is changed in the last file that writes it, and removed from every file that does", async () => {
    const local = '[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n';
    const w = await world("[providers.openrouter]\ndiscover = true\n", { files: { "conf.d/local.toml": local, "conf.d/more.toml": "[providers.openrouter]\nmax_output_tokens = 4096\n" } });
    const confd = join(dirname(w.configPath), "conf.d");
    const changed = updateProvider(w.ctx, { provider: "local", discover: false });
    expect([changed.file, await readFile(join(confd, "local.toml"), "utf8")]).toEqual([join(confd, "local.toml"), `${local}discover = false\n`]);
    expect(updateProvider(w.ctx, { provider: "openrouter", subscription: true }).file).toBe(join(confd, "more.toml"));
    const removed = removeProvider(w.ctx, { provider: "openrouter" });
    expect(removed.file).toBe(w.configPath);
    expect([await readFile(w.configPath, "utf8"), await readFile(join(confd, "more.toml"), "utf8")]).toEqual(["", ""]);
  });

  test("a provider written as an inline table is changed in the main config file and can't be removed by shore", async () => {
    const w = await world('providers = { inline = { sdk = "openai", base_url = "http://127.0.0.1:9/v1" } }\n');
    expect(() => updateProvider(w.ctx, { provider: "inline", discover: false })).toThrow("`providers.inline.discover` lives inside the value of `providers` on line 1; edit that line by hand");
    expect(() => removeProvider(w.ctx, { provider: "inline" })).toThrow("inline isn't written in any config file shore can edit");
  });

  test("a change after which the provider can't be found says it's no longer configured", async () => {
    const w = await world("");
    const unwritten = spyOn(configCommands, "commitConfigEdits").mockImplementation(() => ({ fresh: w.session.config, restart_required: [] }));
    try {
      expect(() => addProvider(w.ctx, { name: "openrouter" })).toThrow('provider "openrouter" is no longer configured');
    } finally { unwritten.mockRestore(); }
  });
});

describe("adding and changing providers", () => {
  test("a provider that can't be added says why: its name, its sdk, its address, or a key it can't do without", async () => {
    const w = await world("");
    expect(() => addProvider(w.ctx, { name: "My Models" })).toThrow('provider names use lowercase letters, digits, - and _, starting with a letter or digit: "My Models"');
    expect(() => addProvider(w.ctx, { name: "local", sdk: "cobol" })).toThrow(`unknown sdk "cobol"; expected one of ${SDK_VARIANTS.join(", ")}`);
    expect(() => addProvider(w.ctx, { name: "local", sdk: "openai", base_url: "models.example" })).toThrow('base url "models.example" is not a URL');
    expect(() => addProvider(w.ctx, { name: "local", sdk: "openai", base_url: "ftp://models.example" })).toThrow("base url must start with http:// or https://");
    expect(() => addProvider(w.ctx, { name: "local", sdk: "nanogpt" })).toThrow("a provider on the nanogpt sdk needs a base url, e.g. --base-url http://localhost:11434/v1");
    expect(() => addProvider(w.ctx, { name: "claude_agent", no_auth: true })).toThrow("claude_agent signs in with a login; --no-auth doesn't apply");
    expect(await readFile(w.configPath, "utf8")).toBe("");
  });

  test("adding a provider writes only what its preset doesn't already say", async () => {
    const w = await world("");
    expect(addProvider(w.ctx, { name: "openrouter", sdk: "openrouter", discover: false }).message).toBe("Added provider openrouter");
    addProvider(w.ctx, { name: "deepseek", sdk: "openai" });
    addProvider(w.ctx, { name: "mine", sdk: "anthropic" });
    expect(addProvider(w.ctx, { name: "secure", sdk: "openai", base_url: "https://models.example/v1" }).provider.base_url).toBe("https://models.example/v1");
    expect(await readFile(w.configPath, "utf8")).toBe([
      "[providers.openrouter]", "discover = false", "",
      "[providers.deepseek]", 'sdk = "openai"', "discover = true", "",
      "[providers.mine]", 'sdk = "anthropic"', "discover = true", "",
      "[providers.secure]", 'sdk = "openai"', 'base_url = "https://models.example/v1"', "discover = true", "",
    ].join("\n"));
  });

  test("adding agy writes no key setting and says where to sign in, under its own name or another", async () => {
    const w = await world("");
    const added = addProvider(w.ctx, { name: "agy" });
    expect(added.message).toBe("Added provider agy; it uses agy's own sign-in, so if agy isn't signed in yet, run `shore provider auth login agy`");
    expect([added.provider.sdk, added.provider.no_auth, added.provider.credential_kind, added.provider.subscription, added.provider.base_url]).toEqual(["agy", true, "none", true, null]);
    expect(added.provider.credentials.map((credential) => [credential.name, credential.kind, credential.in_use])).toEqual([["google", "none", true]]);
    expect(addProvider(w.ctx, { name: "google", sdk: "agy" }).message).toBe("Added provider google; it uses agy's own sign-in, so if agy isn't signed in yet, run `shore provider auth login google`");
    expect(await readFile(w.configPath, "utf8")).toBe(["[providers.agy]", "discover = true", "", "[providers.google]", 'sdk = "agy"', "discover = true", ""].join("\n"));
    expect(toCredentialsEntry(w.session.config.providers.get("google") as never).no_auth).toBe(true);
  });

  test("a provider on agy shows agy's sign-in as its one credential: not checked until Shore has read it, then how it stands and each limit as the share used", async () => {
    const w = await world('[providers.agy]\n[providers.local]\nsdk = "openai"\nbase_url = "http://localhost:1/v1"\nno_auth = true\n');
    const at = Date.parse("2026-12-07T09:00:00Z");
    let account: AgyAccount = { signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 77, resetsAt: "2026-12-14T04:39:11Z" }] };
    configureAgyAccount(() => Promise.resolve(account));
    const row = { name: "google", kind: "none" as const, enabled: true, hint: null, env: null, pinned: false, in_use: true, warn_on_fallback: false, limit: null, usage: null };
    const shown = async (next: AgyAccount) => {
      account = next;
      await refreshAgyAccount(0, at);
      return providerDetail(w.ctx, { provider: "agy" }).credentials;
    };
    expect(providerDetail(w.ctx, { provider: "agy" }).credentials).toEqual([{ ...row, standing: "not_checked", detail: null, checked_at: null, windows: [] }]);
    expect(await shown(account)).toEqual([{
      ...row, standing: "works", detail: null, checked_at: "2026-12-07T09:00:00+00:00",
      windows: [{ window: "Gemini Models weekly limit", label: "Gemini Models weekly limit", percent_used: 0.23, resets_at: "2026-12-14T04:39:11Z", limit: 1, limit_set: false, at_limit: false }],
    }]);
    expect(await shown({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] })).toStrictEqual([{ ...row, standing: "signed_out", detail: AGY_SIGNED_OUT, checked_at: "2026-12-07T09:00:00+00:00", windows: [], login_command: "shore provider auth login agy" }]);
    expect(await shown({ signedIn: undefined, detail: "`agy usage` failed: exit code 2", limits: [] })).toEqual([{ ...row, standing: "not_checked", detail: "`agy usage` failed: exit code 2", checked_at: "2026-12-07T09:00:00+00:00", windows: [] }]);
    const spent = await shown({ signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "5-Hour Limit", percentLeft: 1, resetsAt: undefined }, { group: "", label: "Weekly REMAINING", percentLeft: 0, resetsAt: undefined }] });
    expect(spent.map((credential) => [credential.standing, credential.windows])).toEqual([["over_quota", [
      { window: "Gemini Models 5-hour limit", label: "Gemini Models 5-hour limit", percent_used: 0.99, resets_at: null, limit: 1, limit_set: false, at_limit: false },
      { window: "weekly", label: "weekly", percent_used: 1, resets_at: null, limit: 1, limit_set: false, at_limit: false },
    ]]]);
    expect((await shown({ signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 1, resetsAt: undefined }] }))[0]?.standing).toBe("works");
    expect(providerDetail(w.ctx, { provider: "local" }).credentials.map((credential) => [credential.name, credential.kind, credential.standing, credential.windows])).toEqual([["none", "none", "not_checked", []]]);
  });

  test("listing the providers reads agy's account behind the answer, showing one waits for it, and testing agy's sign-in always reads it again", async () => {
    const at = Date.parse("2026-12-07T09:00:00Z");
    const signedIn: AgyAccount = { signedIn: true, detail: "", limits: [] };
    const answers: AgyAccount[] = [];
    let reads = 0;
    const reader = (): Promise<AgyAccount> => {
      reads += 1;
      return Promise.resolve(answers.shift() ?? signedIn);
    };
    const without = await world('[providers.local]\nsdk = "openai"\nbase_url = "http://localhost:1/v1"\nno_auth = true\n');
    configureAgyAccount(reader);
    listProviderStatuses({ ...without.ctx, now: () => at });
    await refreshedProviderDetail({ ...without.ctx, now: () => at }, { provider: "local" });
    expect(reads).toBe(0);

    const w = await world('[providers.google]\nsdk = "agy"\n');
    const ctx = { ...w.ctx, now: () => at };
    expect(listProviderStatuses(ctx).providers.map((status) => status.credentials[0]?.standing)).toEqual(["not_checked"]);
    expect(reads).toBe(1);
    await refreshAgyAccount(60_000, at);
    expect([reads, agyAccount()?.checkedAt]).toEqual([1, at]);

    configureAgyAccount(reader);
    expect((await refreshedProviderDetail(ctx, { provider: "google" })).credentials[0]?.standing).toBe("works");
    expect(reads).toBe(2);
    await refreshedProviderDetail(ctx, { provider: "google" });
    expect(reads).toBe(2);

    answers.push({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] });
    expect(await testCredential(ctx, { provider: "google", credential: "google" })).toEqual({ provider: "google", credential: "google", ok: false, standing: "signed_out", detail: AGY_SIGNED_OUT, model_count: null });
    expect(await testCredential(ctx, { provider: "google", credential: "anything" })).toEqual({ provider: "google", credential: "google", ok: true, standing: "works", detail: "signed in", model_count: null });
    expect(reads).toBe(4);
  });

  test("a provider on agy signs in through agy itself: Shore hands out agy's link, gives agy the pasted code as one line, and reads the account again", async () => {
    const w = await world('[providers.google]\nsdk = "agy"\n');
    const at = Date.parse("2026-12-07T09:00:00Z");
    const ctx = { ...w.ctx, now: () => at };
    const signedOut: AgyAccount = { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] };
    let account = signedOut;
    let after: AgyAccount = { signedIn: true, detail: "", limits: [] };
    let refusal: Error | undefined;
    const flows: { submitted: unknown[]; closed: number }[] = [];
    const starter = (): Promise<SignInFlow> => {
      const flow = { submitted: [] as unknown[], closed: 0 };
      flows.push(flow);
      return Promise.resolve({
        url: `https://accounts.google.test/${String(flows.length)}`,
        state: "",
        submit: (code, state) => {
          flow.submitted.push([code, state]);
          if (refusal !== undefined) return Promise.reject(refusal);
          account = after;
          return Promise.resolve({});
        },
        close: () => {
          flow.closed += 1;
        },
      });
    };
    const finish = (code: string) => finishSignIn(ctx, { provider: "google", credential: "google", code });
    configureAgyAccount(() => Promise.resolve(account), starter);
    try {
      expect(await startSignIn(ctx, { provider: "google", credential: "anything", add: true })).toStrictEqual({
        provider: "google", credential: "google", url: "https://accounts.google.test/1", expires_at: "2026-12-07T09:15:00+00:00",
        message: "Open this link, sign in to the Google account agy should use, and paste back the code the page shows, or the address of the page you land on",
      });
      expect([(await startSignIn(ctx, { provider: "google" })).url, flows.length]).toStrictEqual(["https://accounts.google.test/1", 1]);

      for (const bad of ["  ", "two words", "4/abc\nmore"]) {
        expect(await outcomeOf(finish(bad))).toThrow("paste the code the page shows, or the whole address of the page you land on, as one line");
      }
      expect(flows[0]?.submitted).toStrictEqual([]);

      refusal = new Error("login failed: invalid_grant");
      expect(await outcomeOf(finish(" 4/wrong \n"))).toThrow("agy didn't take that code (login failed: invalid_grant), and nothing changed. A code works once and soon expires, so sign in again");
      expect([flows[0]?.submitted, agyAccount()]).toStrictEqual([[["4/wrong", ""]], undefined]);
      expect(await outcomeOf(finish("4/again"))).toThrow("no sign-in is waiting for google; it may have timed out. Start again with `shore provider auth login google`");

      refusal = undefined;
      await startSignIn(ctx, { provider: "google" });
      const done = await finish("https://antigravity.google/oauth-callback?code=4/right");
      expect([done.message, done.file, done.provider.name, done.provider.credentials[0]?.standing, flows[1]?.submitted, flows.map((flow) => flow.closed)]).toStrictEqual([
        "Signed google in to Google", w.configPath, "google", "works", [["https://antigravity.google/oauth-callback?code=4/right", ""]], [0, 0],
      ]);

      const finished = async (next: AgyAccount) => {
        after = next;
        await startSignIn(ctx, { provider: "google" });
        return (await finish("4/code")).message;
      };
      expect(await finished({ signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 0, resetsAt: undefined }] })).toBe("Signed google in to Google");
      expect(await finished(signedOut)).toBe("agy took the code, but Shore could not confirm the sign-in: agy is not signed in to a Google account");
      expect(await finished({ signedIn: undefined, detail: "`agy usage` failed: exit code 2", limits: [] })).toBe("agy took the code, but Shore could not confirm the sign-in: `agy usage` failed: exit code 2");

      expect(cancelSignIn(ctx, { provider: "google", credential: "google" })).toStrictEqual({ provider: "google", credential: "google", message: "No sign-in was waiting for google" });
      await startSignIn(ctx, { provider: "google" });
      expect(cancelSignIn(ctx, { provider: "google", credential: "anything" })).toStrictEqual({ provider: "google", credential: "google", message: "Stopped signing google in; nothing changed" });
      expect(flows.map((flow) => flow.closed)).toStrictEqual([0, 0, 0, 0, 0, 1]);

      configureAgyAccount(undefined, starter);
      await startSignIn(ctx, { provider: "google" });
      expect((await finish("4/code")).message).toBe("agy took the code, but Shore could not confirm the sign-in: agy's account was not read");
      configureAgyAccount(() => Promise.resolve(account));
      expect(await outcomeOf(startSignIn(ctx, { provider: "google" }))).toThrow("Couldn't start signing in: this daemon has no agy to sign in");
    } finally {
      closeSignIns();
      configureAgyAccount();
    }
  });

  test("a provider on agy takes no key and has no no_auth to turn on or off", async () => {
    const w = await world('[providers.agy]\n[providers.google]\nsdk = "agy"\n');
    expect(await outcomeOf(addCredential(w.ctx, { provider: "agy", secret: SECRET }))).toThrow("agy uses agy's own sign-in and takes no key; sign in with `shore provider auth login agy`");
    expect(await outcomeOf(addCredential(w.ctx, { provider: "google", env: "GOOGLE_KEY" }))).toThrow("google uses agy's own sign-in and takes no key; sign in with `shore provider auth login google`");
    expect(() => updateProvider(w.ctx, { provider: "google", no_auth: false })).toThrow("google uses agy's own sign-in; no_auth doesn't apply");
    expect(() => updateProvider(w.ctx, { provider: "agy", no_auth: true })).toThrow("agy uses agy's own sign-in; no_auth doesn't apply");
    expect(updateProvider(w.ctx, { provider: "agy", discover: true }).message).toBe("agy: model discovery on");
  });

  test("adding a provider on agy with no_auth is refused, since its sign-in is agy's own, and nothing is written", async () => {
    const w = await world("");
    expect(() => addProvider(w.ctx, { name: "agy", no_auth: true })).toThrow("agy uses its own sign-in; --no-auth doesn't apply");
    expect(() => addProvider(w.ctx, { name: "google", sdk: "agy", no_auth: true })).toThrow("agy uses its own sign-in; --no-auth doesn't apply");
    expect(await readFile(w.configPath, "utf8")).toBe("");
    expect(addProvider(w.ctx, { name: "google", sdk: "agy", no_auth: false }).provider.no_auth).toBe(true);
    expect(addProvider(w.ctx, { name: "local", sdk: "openai", base_url: "http://localhost:1/v1", no_auth: true }).provider.no_auth).toBe(true);
  });

  test("a provider on agy has no keys to change, remove, order, pick or limit: each is refused with where to sign in, and the config is left as it was", async () => {
    const toml = '[providers.agy]\n[providers.google]\nsdk = "agy"\n';
    const w = await world(toml);
    const refusal = (name: string): string => `${name} uses agy's own sign-in and has no keys to change; sign in with \`shore provider auth login ${name}\``;
    for (const name of ["agy", "google"]) {
      expect(await outcomeOf(updateCredential(w.ctx, { provider: name, credential: "google", enabled: false })), name).toThrow(refusal(name));
      expect(() => removeCredential(w.ctx, { provider: name, credential: "google" }), name).toThrow(refusal(name));
      expect(() => orderCredentials(w.ctx, { provider: name, order: ["google"] }), name).toThrow(refusal(name));
      expect(() => selectCredential(w.ctx, { provider: name, credential: "google" }), name).toThrow(refusal(name));
      expect(() => selectCredential(w.ctx, { provider: name, credential: null }), name).toThrow(refusal(name));
      expect(() => setCredentialLimit(w.ctx, { provider: name, credential: "google", cost_usd: 5 }), name).toThrow(refusal(name));
      expect(() => setCredentialLimit(w.ctx, { provider: name, credential: "google", windows: { session: 50 } } as never), name).toThrow(refusal(name));
    }
    expect(await readFile(w.configPath, "utf8")).toBe(toml);
  });

  test("each change to a provider is written to its file and said back", async () => {
    const w = await world('[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n');
    const change = (args: Omit<Parameters<typeof updateProvider>[1], "provider">) => updateProvider(w.ctx, { provider: "local", ...args }).message;
    const written = () => readFile(w.configPath, "utf8");
    expect(change({ enabled: false })).toBe("local: disabled");
    expect(await written()).toContain("enabled = false");
    expect(change({ enabled: true, discover: true, subscription: true })).toBe("local: enabled, model discovery on, billed as a subscription");
    expect(await written()).toContain("enabled = true\ndiscover = true\nsubscription = true");
    expect(change({ discover: false, subscription: false })).toBe("local: model discovery off, billed per call");
    expect(await written()).toContain("discover = false\nsubscription = false");
    expect(change({ ignore_models: [" tucked-* ", "", "old"] })).toBe("local: ignoring tucked-*, old");
    expect(await written()).toContain('ignore_models = ["tucked-*", "old"]');
    expect(change({ ignore_models: [" "] })).toBe("local: no models ignored");
    expect(await written()).toContain("ignore_models = []");
    expect(change({ sdk: "anthropic" })).toBe("local: sdk anthropic");
    expect(await written()).toContain('sdk = "anthropic"');
    expect(change({ no_auth: true })).toBe("local: no key needed");
    expect(await written()).toContain("no_auth = true");
    expect(change({ setting: "max-output-tokens", value: "4096" })).toBe("local: max-output-tokens = 4096");
    expect(await written()).toContain("max_output_tokens = 4096");
    expect(change({ setting: "max-output-tokens", value: null })).toBe("local: max-output-tokens cleared");
    expect(await written()).not.toContain("max_output_tokens");
  });

  test("a provider's sdk and address go back to their defaults when cleared", async () => {
    const w = await world('[providers.deepseek]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n');
    const cleared = updateProvider(w.ctx, { provider: "deepseek", sdk: null, base_url: null });
    expect([cleared.message, cleared.provider.sdk, cleared.provider.base_url]).toEqual(["deepseek: sdk back to its default, base url back to its default", "deepseek", "https://api.deepseek.com"]);
    expect(await readFile(w.configPath, "utf8")).toBe("[providers.deepseek]\n");
  });

  test("a change a provider can't take says why", async () => {
    const w = await world('[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n[providers.deepseek]\n[[providers.deepseek.keys]]\nname = "work"\napi_key_env = "SHORE_TEST_DS_WORK"\n[providers.claude_agent]\n');
    const refusal = (name: string, args: Omit<Parameters<typeof updateProvider>[1], "provider">) => {
      try {
        updateProvider(w.ctx, { provider: name, ...args });
        return "changed";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    expect([
      refusal("local", {}),
      refusal("local", { sdk: "cobol" }),
      refusal("local", { setting: "max-output-tokens" }),
      refusal("local", { setting: "keys", value: "[]" }),
      refusal("local", { setting: "colour", value: "red" }),
      refusal("local", { setting: "max-output-tokens", value: "lots" }),
      refusal("deepseek", { no_auth: true }),
      refusal("claude_agent", { no_auth: true }),
    ]).toEqual([
      "nothing to change",
      `unknown sdk "cobol"; expected one of ${SDK_VARIANTS.join(", ")}`,
      "a setting needs a value, or null to clear it",
      'providers have no setting "keys"; `shore config keys providers.local` lists them',
      'providers have no setting "colour"; `shore config keys providers.local` lists them',
      'max-output-tokens: expected a whole number, got "lots"',
      "deepseek has keys; remove them before turning on no_auth",
      "claude_agent signs in with a login; no_auth doesn't apply",
    ]);
    expect(updateProvider(w.ctx, { provider: "deepseek", no_auth: false }).message).toBe("deepseek: keys needed again");
  });
});

describe("what a provider's status shows", () => {
  test("a provider that needs no key has one credential, always in use, and no keys", async () => {
    const w = await world('[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\nno_auth = true\n');
    const status = providerDetail(w.ctx, { provider: "local" });
    expect([status.keys, status.credential_kind, status.selection, "selection_detail" in status]).toEqual([[], "none", "order", false]);
    expect(status.credentials).toEqual([{
      name: "none", kind: "none", enabled: true, standing: "not_checked", detail: null, hint: null, env: null, checked_at: null,
      pinned: false, in_use: true, warn_on_fallback: false, limit: null, usage: null, windows: [],
    }]);
  });

  test("a provider's keys say whether each is set, which is pinned, and when each was last checked", async () => {
    unsetTestEnv("SHORE_TEST_UNSET_OPENROUTER_KEY");
    const w = await world('[providers.openrouter]\n[[providers.openrouter.keys]]\nname = "ci"\napi_key_env = "SHORE_TEST_UNSET_OPENROUTER_KEY"\nwarn_on_fallback = true\n');
    await addCredential(clocked(w), { provider: "openrouter", name: "work", secret: SECRET });
    const status = selectCredential(w.ctx, { provider: "openrouter", credential: "work" }).provider;
    expect(status.keys).toEqual([{ name: "ci", enabled: true, warn_on_fallback: true, env_set: false }, { name: "work", enabled: true, warn_on_fallback: false, env_set: true }]);
    expect([status.credential_kind, status.selection, status.pinned, "selection_detail" in status]).toEqual(["api_key", "order", "work", false]);
    expect(status.credentials.map((c) => [c.name, c.pinned, c.in_use, c.standing, c.checked_at])).toEqual([
      ["ci", false, false, "missing", null], ["work", true, true, "works", "2026-12-01T12:00:00.000Z"],
    ]);
  });

  test("a key's hint shows its last four characters only once it is twelve characters long", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "twelve", secret: "sk-123456789", no_check: true });
    const added = await addCredential(w.ctx, { provider: "openrouter", name: "eleven", secret: "sk-12345678", no_check: true });
    expect(added.provider.credentials.map((c) => [c.name, c.hint])).toEqual([["twelve", "…6789"], ["eleven", "…"]]);
  });

  test("with no ledger a key's limit shows nothing spent yet, resetting now", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    const limited = setCredentialLimit(clocked(w), { provider: "openrouter", credential: "work", cost_usd: 20, period: "week" });
    expect(limited.provider.credentials.map((c) => [c.limit, c.usage])).toEqual([[{ cost_usd: 20, period: "week", spent_usd: 0, at_limit: false, resets_at: "2026-12-01T12:00:00+00:00" }, null]]);
  });

  test("a key's usage counts what it spent in the last thirty days", async () => {
    const w = await world('[providers.openrouter]\n[[providers.openrouter.keys]]\nname = "work"\napi_key_env = "SHORE_TEST_OR_WORK"\n[[providers.openrouter.keys]]\nname = "home"\napi_key_env = "SHORE_TEST_OR_HOME"\n');
    const ledgerPath = join(w.session.config.dirs.data, "ledger.db");
    Ledger.create(ledgerPath).close();
    const db = openLedger(ledgerPath);
    const day = 24 * 60 * 60 * 1000;
    for (const [spender, key, daysAgo, cost] of [["openrouter", "work", 1, 2], ["openrouter", "work", 29, 3], ["openrouter", "work", 31, 5], ["deepseek", "work", 1, 7]] as const) {
      db.query(
        `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
         VALUES (?1, 'ada', ?2, ?3, 'm', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', ?4)`,
      ).run(new Date(NOW - daysAgo * day).toISOString(), spender, key, cost);
    }
    db.close();
    try {
      const status = providerDetail({ ...clocked(w), ledgerPath }, { provider: "openrouter" });
      expect(status.credentials.map((c) => [c.name, c.usage])).toEqual([["work", { cost_usd: 5, calls: 2, since: "2026-11-01T12:00:00+00:00" }], ["home", null]]);
    } finally {
      closeLedgers();
    }
  });
});

describe("choosing and limiting keys", () => {
  test("a key is found by its exact name first, then by its name in any case", async () => {
    const w = await world([
      "[providers.openrouter]", "[[providers.openrouter.keys]]", 'name = "WORK"', 'api_key_env = "SHORE_TEST_OR_WORK_UPPER"',
      "[[providers.openrouter.keys]]", 'name = "work"', 'api_key_env = "SHORE_TEST_OR_WORK_LOWER"',
      "[[providers.openrouter.keys]]", 'name = "home"', 'api_key_env = "SHORE_TEST_OR_HOME"', "",
    ].join("\n"));
    expect(selectCredential(w.ctx, { provider: "openrouter", credential: "HOME" }).provider.pinned).toBe("home");
    expect(removeCredential(w.ctx, { provider: "openrouter", credential: "work" }).provider.credentials.map((c) => c.name)).toEqual(["WORK", "home"]);
  });

  test("keys added without a name are called default, then key2, key3 and so on", async () => {
    unsetTestEnv("OPENROUTER_API_KEY");
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    for (const n of [1, 2, 3]) await addCredential(w.ctx, { provider: "openrouter", secret: `${SECRET}${String(n)}`, no_check: true });
    expect(w.session.config.providers.get("openrouter")?.keys.map((k) => k.name)).toEqual(["default", "key2", "key3"]);
  });

  test("a key that is blank or has spaces in it is refused before anything is asked or saved", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "work", secret: "  \n" }))).toThrow("the key is empty");
    expect(await outcomeOf(addCredential(w.ctx, { provider: "openrouter", name: "work", secret: "sk-or one" }))).toThrow("the key has spaces or line breaks in it; paste just the key");
    expect([w.seen, await readFile(w.configPath, "utf8")]).toEqual([[], "[providers.openrouter]\ndiscover = true\n"]);
  });

  test("a key over its quota or its budget is recorded as such, one only rate-limited still works, and an outage leaves it unchecked", async () => {
    const replies: [number, string][] = [[402, "payment required"], [429, '{"error":{"code":"insufficient_quota"}}'], [429, '{"error":{"type":"account_rate_limit"}}'], [503, "upstream down"]];
    const outcomes: unknown[] = [];
    for (const [status, body] of replies) {
      const w = await world("[providers.deepseek]\n", { answer: () => new Response(body, { status }) });
      await addCredential(w.ctx, { provider: "deepseek", name: "work", secret: SECRET, no_check: true });
      const tested = await testCredential(w.ctx, { provider: "deepseek", credential: "work" });
      outcomes.push([tested.ok, tested.standing, tested.detail, providerDetail(w.ctx, { provider: "deepseek" }).credentials[0]?.standing]);
    }
    expect(outcomes).toEqual([
      [false, "over_quota", "over quota: HTTP 402", "over_quota"],
      [false, "over_quota", "over quota: HTTP 429", "over_quota"],
      [true, "works", "rate-limited right now", "works"],
      [false, "not_checked", "couldn't check: provider deepseek: discovery HTTP 503", "not_checked"],
    ]);
  });

  test("the key a provider reads from its default variable is tested under the name default", async () => {
    const w = await world("[providers.deepseek]\n", { env: { DEEPSEEK_API_KEY: SECRET } });
    expect(await testCredential(w.ctx, { provider: "deepseek", credential: "default" })).toEqual({ provider: "deepseek", credential: "default", ok: true, standing: "works", detail: "2 models", model_count: 2 });
    expect(w.seen).toEqual([`https://api.deepseek.com/models Bearer ${SECRET}`]);
  });

  test("a spend limit is a positive amount over a known period, and says whether calls move on past it", async () => {
    const keys = (names: [string, boolean][]) => names.map(([name, enabled]) => `[[providers.openrouter.keys]]\nname = "${name}"\napi_key_env = "SHORE_TEST_KEY_${name.toUpperCase()}"\n${enabled ? "" : "enabled = false\n"}`).join("");
    const w = await world(`[providers.openrouter]\n${keys([["a", true], ["b", true], ["c", false]])}`);
    const limit = (args: Omit<Parameters<typeof setCredentialLimit>[1], "provider" | "credential">, credential = "a") => {
      try {
        return setCredentialLimit(w.ctx, { provider: "openrouter", credential, ...args }).message;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    expect([limit({}), ...[0, -5, Number.POSITIVE_INFINITY, Number.NaN].map((cost_usd) => limit({ cost_usd })), limit({ cost_usd: 5, period: "fortnight" as never })]).toEqual([
      "say how much this key may spend, or null to remove its limit",
      ...Array.from({ length: 4 }, () => "a spend limit must be more than $0"),
      "a limit's period is one of hour, day, week, month",
    ]);
    expect(limit({ cost_usd: 0.5 })).toBe('openrouter key "a" may spend $0.50 a month; past that, calls move on to the next key');
    expect(limit({ cost_usd: 30, period: "week" })).toBe('openrouter key "a" may spend $30.00 a week; past that, calls move on to the next key');
    expect(limit({ cost_usd: 12.5 })).toBe('openrouter key "a" may spend $12.50 a week; past that, calls move on to the next key');
    selectCredential(w.ctx, { provider: "openrouter", credential: "a" });
    expect(limit({ cost_usd: 12.5 })).toBe('openrouter key "a" may spend $12.50 a week; past that, its calls are refused');
    const alone = await world(`[providers.openrouter]\n${keys([["x", true], ["y", false]])}`);
    expect(setCredentialLimit(alone.ctx, { provider: "openrouter", credential: "x", cost_usd: 5 }).message).toBe('openrouter key "x" may spend $5.00 a month; past that, its calls are refused');
  });

  test("a provider that uses keys has no sign-in to start", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    expect(await outcomeOf(Promise.resolve().then(() => startSignIn(w.ctx, { provider: "openrouter", add: true })))).toThrow("openrouter uses keys rather than signing in; add one with `shore provider auth add openrouter`");
  });
});

describe("what uses a provider", () => {
  test("a model named without its provider counts as its provider's, and a one-letter provider counts too", async () => {
    const w = await world([
      '[chat]\nmodel = "claude"\n', '[triggers]\nmodel = "deepseek:chat"\n', '[subagents]\nmodel = "a:fast"\n',
      '[chat."openrouter:claude"]\n', '[chat."deepseek:chat"]\n', "[providers.openrouter]\n", "[providers.deepseek]\n", '[providers.a]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n',
    ].join("\n"));
    expect([providerUsers(w.ctx, "openrouter"), providerUsers(w.ctx, "deepseek"), providerUsers(w.ctx, "a")]).toEqual([
      ["chat.model (claude)"], ["triggers.model (deepseek:chat)"], ["subagents.model (a:fast)"],
    ]);
  });

  test("a model reference with nothing before its colon names no provider, not even one with an empty name", async () => {
    const w = await world('[chat]\nmodel = ":orphan"\n\n[providers.""]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\n');
    expect(providerUsers(w.ctx, "")).toEqual([]);
  });

  test("a removed provider's keys are forgotten, so the same key added back starts unchecked", async () => {
    const w = await world("[providers.openrouter]\ndiscover = true\n");
    await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET });
    removeProvider(w.ctx, { provider: "openrouter" });
    addProvider(w.ctx, { name: "openrouter" });
    const again = await addCredential(w.ctx, { provider: "openrouter", name: "work", secret: SECRET, no_check: true });
    expect(again.provider.credentials[0]?.standing).toBe("not_checked");
  });
});
