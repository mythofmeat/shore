import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup, type Lookup } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { parse } from "../src/cli/parse.ts";
import { credentialTested, loginWindows, providerChanged, providerDetail, providerList, providerModels, providerPresets, providerRefreshed, providerRemoved, providersRefreshed } from "../src/cli/providers.ts";
import { tinted } from "../src/cli/vocab.ts";
import type { CredentialStatus, CredentialWindow, ProviderStatus } from "../src/protocol/operations.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };
const ESC = String.fromCharCode(27);

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function credential(name: string, kind: CredentialStatus["kind"], standing: CredentialStatus["standing"], extra: Partial<CredentialStatus> = {}): CredentialStatus {
  return { name, kind, enabled: true, standing, detail: null, hint: null, env: null, checked_at: null, pinned: false, in_use: false, warn_on_fallback: false, limit: null, usage: null, windows: [], ...extra };
}

const NO_CACHE = { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null };

function provider(name: string, more: Partial<ProviderStatus> = {}): ProviderStatus {
  return { name, enabled: true, sdk: "openai", base_url: null, discovery_enabled: false, keys: [], ignore_models: [], subscription: false, no_auth: false, selection: "order", pinned: null, credentials: [], cache: NO_CACHE, ...more };
}

function changed(status: ProviderStatus = provider("openrouter")): Record<string, unknown> {
  return { provider: status, message: "Changed openrouter", file: "/cfg/providers.toml" };
}

const MODELS = { provider: "openrouter", discovered: [], hidden: [], static: [], include_hidden: false, cache: { fetched_at: null, model_count: 0 } };
const REFRESHED = { provider: "openrouter", model_count: 3, fetched_at: "2026-12-01T00:00:00Z", cache_path: "/cache/openrouter.json" };
const STARTED = { provider: "claude_agent", credential: "main", url: "https://claude.example/sign-in", expires_at: "2026-12-05T01:00:00Z", message: "Open this link to sign in" };

function answer(call: Call, detail: ProviderStatus = provider("openrouter")): unknown {
  switch (call.name) {
    case "list_providers": return { providers: [] };
    case "list_provider_models": return MODELS;
    case "refresh_provider_models": return REFRESHED;
    case "refresh_all_provider_models": return { results: [], skipped: [] };
    case "provider_detail": return detail;
    case "provider_presets": return { presets: [], sdks: [] };
    case "remove_provider": return { provider: "openrouter", keys_removed: 0, limits_removed: 0, file: "/cfg/providers.toml" };
    case "test_credential": return { provider: "openrouter", credential: "work", ok: true, standing: "works", detail: "3 models", model_count: 3 };
    case "start_sign_in": return STARTED;
    case "cancel_sign_in": return { provider: "claude_agent", credential: "main", message: "Stopped." };
    default: return changed();
  }
}

function answering(data: (call: Call) => unknown = (call) => answer(call)): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function failing(name: string, data: (call: Call) => unknown = (call) => answer(call)): StandIn {
  const daemon = standIn((call) => (call.name === name ? [{ type: "error", code: "provider_error", message: `${name} failed` }] : output(call, data(call))));
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

describe("each provider command line sends the daemon exactly this command", () => {
  const cases: readonly (readonly [readonly string[], string, Record<string, unknown>])[] = [
    [["provider"], "list_providers", {}],
    [["provider", "models", "openrouter"], "list_provider_models", { provider: "openrouter", include_hidden: false }],
    [["provider", "models", "openrouter", "--all"], "list_provider_models", { provider: "openrouter", include_hidden: true }],
    [["provider", "refresh", "openrouter"], "refresh_provider_models", { provider: "openrouter" }],
    [["provider", "refresh"], "refresh_all_provider_models", {}],
    [["provider", "add"], "provider_presets", {}],
    [["provider", "add", "local", "--sdk", "openai", "--base-url", "http://localhost:11434/v1", "--no-auth"], "add_provider", { name: "local", sdk: "openai", base_url: "http://localhost:11434/v1", no_auth: true }],
    [["provider", "add", "local", "--base-url", "http://x/v1", "--no-key", "--no-discover"], "add_provider", { name: "local", base_url: "http://x/v1", discover: false }],
    [["provider", "add", "claude_agent"], "add_provider", { name: "claude_agent" }],
    [["provider", "add", "mine", "--sdk", "claude_agent"], "add_provider", { name: "mine", sdk: "claude_agent" }],
    [["provider", "claude-agent"], "provider_detail", { provider: "claude-agent" }],
    [["provider", "openrouter", "set", "base-url", "https://example.com/v1"], "update_provider", { provider: "openrouter", base_url: "https://example.com/v1" }],
    [["provider", "openrouter", "set", " sdk ", "anthropic"], "update_provider", { provider: "openrouter", sdk: "anthropic" }],
    [["provider", "openrouter", "set", "discover", "off"], "update_provider", { provider: "openrouter", discover: false }],
    [["provider", "openrouter", "set", "subscription", " YES "], "update_provider", { provider: "openrouter", subscription: true }],
    [["provider", "openrouter", "set", "no-auth", "1"], "update_provider", { provider: "openrouter", no_auth: true }],
    [["provider", "openrouter", "set", "enabled", "no"], "update_provider", { provider: "openrouter", enabled: false }],
    [["provider", "openrouter", "set", "discover", "on"], "update_provider", { provider: "openrouter", discover: true }],
    [["provider", "openrouter", "set", "discover", "true"], "update_provider", { provider: "openrouter", discover: true }],
    [["provider", "openrouter", "set", "discover", "0"], "update_provider", { provider: "openrouter", discover: false }],
    [["provider", "openrouter", "set", "discover", "false"], "update_provider", { provider: "openrouter", discover: false }],
    [["provider", "openrouter", "set", "Discover-It", "x"], "update_provider", { provider: "openrouter", setting: "Discover_It", value: "x" }],
    [["provider", "openrouter", "set", "max-output-tokens", "8192"], "update_provider", { provider: "openrouter", setting: "max_output_tokens", value: "8192" }],
    [["provider", "openrouter", "set", "system-prompt", "be", "brief"], "update_provider", { provider: "openrouter", setting: "system_prompt", value: "be brief" }],
    [["provider", "openrouter", "set", "ignore-models", "gpt-*,", "claude-2,,"], "update_provider", { provider: "openrouter", ignore_models: ["gpt-*", "claude-2"] }],
    [["provider", "openrouter", "unset", "base-url"], "update_provider", { provider: "openrouter", setting: "base_url", value: null }],
    [["provider", "openrouter", "enable"], "update_provider", { provider: "openrouter", enabled: true }],
    [["provider", "openrouter", "disable"], "update_provider", { provider: "openrouter", enabled: false }],
    [["provider", "openrouter", "remove", "--yes"], "remove_provider", { provider: "openrouter" }],
    [["provider", "openrouter", "remove", "-y"], "remove_provider", { provider: "openrouter" }],
    [["provider", "openrouter", "auth"], "provider_detail", { provider: "openrouter" }],
    [["provider", "openrouter", "auth", "work"], "test_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "openrouter", "auth", "work", "--test"], "test_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "openrouter", "auth", "work", "--rename", "office"], "update_credential", { provider: "openrouter", credential: "work", rename: "office" }],
    [["provider", "openrouter", "auth", "work", "--disable"], "update_credential", { provider: "openrouter", credential: "work", enabled: false }],
    [["provider", "openrouter", "auth", "work", "--enable"], "update_credential", { provider: "openrouter", credential: "work", enabled: true }],
    [["provider", "openrouter", "auth", "work", "--remove", "--yes"], "remove_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "openrouter", "auth", "--order", "work,personal"], "order_credentials", { provider: "openrouter", order: ["work", "personal"] }],
    [["provider", "openrouter", "auth", "--order", "work"], "order_credentials", { provider: "openrouter", order: ["work"] }],
    [["provider", "openrouter", "auth", "--order", "work", "--order", "personal,spare"], "order_credentials", { provider: "openrouter", order: ["work", "personal", "spare"] }],
    [["provider", "openrouter", "use", "work"], "select_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "openrouter", "use", "--auto"], "select_credential", { provider: "openrouter", credential: null }],
    [["provider", "openrouter", "limit", "work", "--spend", "20/month"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 20, period: "month" }],
    [["provider", "openrouter", "limit", "work", "--spend", "off"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "openrouter", "limit", "work", "--spend", " none "], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "openrouter", "limit", "work", "--spend", "$0"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "openrouter", "limit", "work", "--spend", "$$5"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 5 }],
    [["provider", "openrouter", "limit", "work", "--spend", " 2.5 / d "], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 2.5, period: "day" }],
    [["provider", "openrouter", "limit", "work", "--spend", "1e1/hourly"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 10, period: "hour" }],
    [["provider", "openrouter", "limit", "work", "--spend", ".5/wk"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 0.5, period: "week" }],
    [["provider", "openrouter", "limit", "work", "--spend", "inf/month"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null, period: "month" }],
    [["provider", "openrouter", "limit", "work", "--spend=-NaN"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "openrouter", "limit", "work", "--spend", "+3./mo"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 3, period: "month" }],
    [["provider", "claude_agent", "limit", "main", "--session", "80%", "--weekly", " 50 "], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: 0.8 }, { window: "weekly", limit: 0.5 }] }],
    [["provider", "claude_agent", "limit", "main", "--session", "0.5%"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: 0.005 }] }],
    [["provider", "claude_agent", "limit", "main", "--weekly", "100%%"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "weekly", limit: 1 }] }],
    [["provider", "claude_agent", "limit", "main", "--session", "off"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: null }] }],
    [["provider", "claude_agent", "limit", "main", "--weekly", "none", "--session", " default "], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: null }, { window: "weekly", limit: null }] }],
    [["provider", "openrouter", "models"], "list_provider_models", { provider: "openrouter", include_hidden: false }],
    [["provider", "openrouter", "models", "--all"], "list_provider_models", { provider: "openrouter", include_hidden: true }],
    [["provider", "openrouter", "refresh"], "refresh_provider_models", { provider: "openrouter" }],
  ];
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const daemon = answering();
      const ran = await daemon.run(argv);
      expect([ran.code, ran.stderr]).toEqual([0, ""]);
      expect(sent(daemon)).toEqual([[name, body]]);
    });
  }
});

describe("refused provider command lines", () => {
  const refusals: readonly (readonly [readonly string[], string])[] = [
    [["provider", "claude_agent", "limit", "main", "--session", "0%"], "--session takes a percentage above 0 and at most 100, or off; got \"0%\""],
    [["provider", "claude_agent", "limit", "main", "--session", "100.5"], "--session takes a percentage above 0 and at most 100, or off; got \"100.5\""],
    [["provider", "claude_agent", "limit", "main", "--session", "lots"], "--session takes a percentage like 80%, or off; got \"lots\""],
    [["provider", "claude_agent", "limit", "main", "--weekly", "nan"], "--weekly takes a percentage above 0 and at most 100, or off; got \"nan\""],
    [["provider", "claude_agent", "limit", "main", "--weekly=-inf"], "--weekly takes a percentage above 0 and at most 100, or off; got \"-inf\""],
    [["provider", "claude_agent", "limit", "main", "--weekly", "Infinity"], "--weekly takes a percentage above 0 and at most 100, or off; got \"Infinity\""],
    [["provider", "claude_agent", "limit", "main", "--weekly=-1"], "--weekly takes a percentage above 0 and at most 100, or off; got \"-1\""],
    [["provider", "openrouter", "limit", "work", "--spend", "lots"], "--spend takes an amount in dollars and a period, like 20/month, or off; got \"lots\""],
    [["provider", "openrouter", "limit", "work", "--spend", "/month"], "--spend takes an amount in dollars and a period, like 20/month, or off; got \"/month\""],
    [["provider", "openrouter", "limit", "work", "--spend", "0x10"], "--spend takes an amount in dollars and a period, like 20/month, or off; got \"0x10\""],
    [["provider", "openrouter", "limit", "work", "--spend", "20/fortnight"], "--spend periods are hour, day, week or month; got \"fortnight\""],
    [["provider", "openrouter", "limit", "work", "--spend", "20/toString"], "--spend periods are hour, day, week or month; got \"toString\""],
    [["provider", "openrouter", "limit", "work"], "say what to limit: --spend for a key, --session or --weekly for a login"],
    [["provider", "openrouter", "use"], "name the key or login to use, or --auto: `shore provider openrouter use <name>`"],
    [["provider", "openrouter", "set", "discover", " Maybe "], "discover is on or off; got \"maybe\""],
    [["provider", "openrouter", "set", "discover", "constructor"], "discover is on or off; got \"constructor\""],
    [["provider", "openrouter", "auth", "work", "--test", "--remove"], "pick one of --test, --replace, --disable, --enable, --rename, --login and --remove"],
    [["provider", "openrouter", "auth", "work", "--rename", "x", "--login"], "pick one of --test, --replace, --disable, --enable, --rename, --login and --remove"],
    [["provider", "openrouter", "auth", "work", "--replace", "--env", "KEY"], "--replace takes the new key itself; to read one from the environment, remove this key and add it with --env"],
  ];
  for (const [argv, problem] of refusals) {
    test(argv.join(" "), async () => {
      const daemon = answering();
      const ran = await daemon.run(argv);
      expect(ran).toEqual({ code: 1, stdout: "", stderr: `error: ${problem}\n` });
      expect(daemon.calls).toEqual([]);
    });
  }

  test("flags that can't go together, or that need a key or login named, are refused before anything is sent", async () => {
    const daemon = answering();
    for (const [argv, problem] of [
      [["provider", "openrouter", "auth", "--test"], "the following required arguments were not provided:\n  <CREDENTIAL>"],
      [["provider", "openrouter", "auth", "--rename", "x"], "the following required arguments were not provided:\n  <CREDENTIAL>"],
      [["provider", "openrouter", "auth", "work", "--add", "x"], "the argument '--add [<NAME>]' cannot be used with '[CREDENTIAL]'"],
      [["provider", "openrouter", "auth", "work", "--order", "a,b"], "the argument '--order <NAMES>' cannot be used with '[CREDENTIAL]'"],
      [["provider", "openrouter", "auth", "--add", "--order", "a"], "the argument '--order <NAMES>' cannot be used with '--add [<NAME>]'"],
      [["provider", "openrouter", "auth", "work", "--disable", "--enable"], "the argument '--disable' cannot be used with '--enable'"],
      [["provider", "openrouter", "auth", "--stdin", "--env", "KEY"], "the argument '--stdin' cannot be used with '--env <VAR>'"],
      [["provider", "openrouter", "use", "work", "--auto"], "the argument '--auto' cannot be used with '[CREDENTIAL]'"],
      [["provider", "openrouter", "limit", "work", "--spend", "1", "--weekly", "5"], "the argument '--spend <USD[/PERIOD]>' cannot be used with '--weekly <PERCENT>'"],
      [["provider", "add", "x", "--no-auth", "--no-key"], "the argument '--no-auth' cannot be used with '--no-key'"],
      [["provider", "add", "x", "--no-key", "--stdin"], "the argument '--no-key' cannot be used with '--stdin'"],
      [["provider", "openrouter", "set", "discover"], "the following required arguments were not provided:\n  <VALUE>..."],
    ] as const) {
      const ran = await daemon.run(argv);
      expect([argv, ran.code, ran.stderr.split("\n\nUsage:")[0]]).toEqual([argv, 2, `error: ${problem}`]);
    }
    expect(daemon.calls).toEqual([]);
  });

  test("--add takes the next word as its name unless that is a flag, and an empty name is a name left out", () => {
    const values = (argv: readonly string[]): Record<string, unknown> => {
      const parsed = parse(ROOT, argv, {});
      return parsed.kind === "mistake" ? { mistake: parsed.message } : Object.fromEntries(parsed.values);
    };
    expect(values(["provider", "openrouter", "auth", "--add", "work"])).toEqual({ name: "openrouter", add: "work" });
    expect(values(["provider", "openrouter", "auth", "--add", "--stdin"])).toEqual({ name: "openrouter", add: "", stdin: true });
    expect(values(["provider", "openrouter", "auth", "--add"])).toEqual({ name: "openrouter", add: "" });
    expect(values(["provider", "openrouter", "auth", "--add=work"])).toEqual({ name: "openrouter", add: "work" });
  });
});

describe("keys", () => {
  test("a key is asked for without echo and travels only in the request", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "openrouter", "auth", "--add", "work"], { inTerminal: true, secrets: [" sk-typed "] });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe("openrouter key work (not shown as you type): ");
    expect(sent(daemon)).toEqual([["provider_detail", { provider: "openrouter" }], ["add_credential", { provider: "openrouter", name: "work", secret: "sk-typed" }]]);
    expect(ran.stdout).toStartWith("Changed openrouter\n\n── provider · openrouter ");
    const unnamed = answering();
    const bare = await unnamed.run(["provider", "openrouter", "auth", "--add"], { inTerminal: true, secrets: ["sk-1"] });
    expect(bare.stderr).toBe("openrouter API key (not shown as you type): ");
    expect(sent(unnamed).at(-1)).toEqual(["add_credential", { provider: "openrouter", secret: "sk-1" }]);
  });

  test("a key can be piped in, or left in the daemon's environment, without asking whether the provider signs in", async () => {
    const piped = answering();
    expect((await piped.run(["provider", "openrouter", "auth", "--add", "--stdin", "--no-check"], { input: "  sk-piped\n" })).code).toBe(0);
    expect(sent(piped)).toEqual([["add_credential", { provider: "openrouter", no_check: true, secret: "sk-piped" }]]);
    const env = answering();
    await env.run(["provider", "openrouter", "auth", "--add", "ci", "--env", "OPENROUTER_CI_KEY"]);
    expect(sent(env)).toEqual([["add_credential", { provider: "openrouter", name: "ci", env: "OPENROUTER_CI_KEY" }]]);
    const plain = answering();
    await plain.run(["provider", "openrouter", "auth", "--stdin"], { input: "sk-2" });
    await plain.run(["provider", "openrouter", "auth", "--env", "KEY"]);
    expect(sent(plain)).toEqual([["add_credential", { provider: "openrouter", secret: "sk-2" }], ["add_credential", { provider: "openrouter", env: "KEY" }]]);
  });

  test("--replace asks for the new key and changes the stored one", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "openrouter", "auth", "work", "--replace"], { inTerminal: true, secrets: ["sk-new"] });
    expect(ran.stderr).toBe("openrouter key work (not shown as you type): ");
    expect(sent(daemon)).toEqual([["update_credential", { provider: "openrouter", credential: "work", secret: "sk-new" }]]);
    const piped = answering();
    await piped.run(["provider", "openrouter", "auth", "work", "--replace", "--stdin", "--no-check"], { input: "sk-3" });
    expect(sent(piped)).toEqual([["update_credential", { provider: "openrouter", no_check: true, secret: "sk-3", credential: "work" }]]);
  });

  test("a key that can't be asked for, isn't typed, or doesn't come in changes nothing", async () => {
    const daemon = answering();
    expect(await daemon.run(["provider", "openrouter", "auth", "--add", "work"])).toEqual({ code: 1, stdout: "", stderr: "error: there's no terminal to ask for the key on; pipe it in with --stdin, or point at an environment variable with --env\n" });
    expect((await daemon.run(["provider", "openrouter", "auth", "--add", "work"], { inTerminal: true, secrets: ["  "] })).stderr).toEndWith("error: no key was typed; nothing changed\n");
    expect((await daemon.run(["provider", "openrouter", "auth", "--stdin"], { input: " \n" })).stderr).toBe("error: nothing came in on standard input\n");
    expect(sent(daemon).filter(([name]) => name !== "provider_detail")).toEqual([]);
  });
});

describe("signing in", () => {
  const signing = (credentials: CredentialStatus[] = []): StandIn => answering((call) => answer(call, provider("claude_agent", { sdk: "claude_agent", credential_kind: "login", credentials })));

  test("--login signs a login in again through a link and the code pasted back", async () => {
    const daemon = signing();
    const ran = await daemon.run(["provider", "claude_agent", "auth", "main", "--login"], { input: " CODE-1 \n" });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe("Open this link to sign in:\n\nhttps://claude.example/sign-in\n\nPaste the code here: ");
    expect(sent(daemon)).toEqual([["start_sign_in", { provider: "claude_agent", credential: "main" }], ["finish_sign_in", { provider: "claude_agent", credential: "main", code: "CODE-1" }]]);
    expect(ran.stdout).toStartWith("Changed openrouter\n");
    const json = await daemon.run(["provider", "claude_agent", "auth", "main", "--login", "--json"], { input: "CODE-2" });
    expect(JSON.parse(json.stdout)).toEqual(changed());
  });

  test("adding to a provider that signs in starts a sign-in, named only when a name was given", async () => {
    const daemon = signing();
    await daemon.run(["provider", "claude_agent", "auth", "--add"], { input: "C" });
    await daemon.run(["provider", "claude_agent", "auth", "--add", "work"], { input: "C" });
    expect(sent(daemon).filter(([name]) => name === "start_sign_in")).toEqual([["start_sign_in", { provider: "claude_agent", add: true }], ["start_sign_in", { provider: "claude_agent", credential: "work", add: true }]]);
    const piped = signing();
    await piped.run(["provider", "claude_agent", "auth", "--add", "work", "--stdin"], { input: "sk" });
    expect(sent(piped)).toEqual([["add_credential", { provider: "claude_agent", name: "work", secret: "sk" }]]);
  });

  test("no code, or an interrupt, cancels the sign-in", async () => {
    const daemon = signing();
    const empty = await daemon.run(["provider", "claude_agent", "auth", "main", "--login"], { input: "  \n" });
    expect([empty.code, empty.stderr.endsWith("Paste the code here: error: stopped signing in; nothing changed\n")]).toEqual([1, true]);
    expect(sent(daemon).at(-1)).toEqual(["cancel_sign_in", { provider: "claude_agent", credential: "main" }]);
    const stopped = await daemon.run(["provider", "claude_agent", "auth", "main", "--login"], { input: "CODE", interrupt: true });
    expect(stopped.stderr).toEndWith("Paste the code here: \nerror: stopped signing in; nothing changed\n");
    expect(sent(daemon).map(([name]) => name)).toEqual(["start_sign_in", "cancel_sign_in", "start_sign_in", "cancel_sign_in"]);
    const refused = failing("cancel_sign_in");
    expect((await refused.run(["provider", "claude_agent", "auth", "main", "--login"])).stderr).toEndWith("error: stopped signing in; nothing changed\n");
  });

  test("a sign-in that fails to finish says how to pick it back up", async () => {
    const daemon = failing("finish_sign_in");
    const ran = await daemon.run(["provider", "claude_agent", "auth", "main", "--login"], { input: "CODE" });
    expect(ran.code).toBe(1);
    expect(ran.stderr).toEndWith("error: finish_sign_in failed\nRun the same command again to pick the sign-in back up\n");
  });
});

describe("removing", () => {
  test("asks first on a terminal, and only a yes goes ahead", async () => {
    const daemon = answering();
    for (const answered of ["y", " YES "]) {
      const ran = await daemon.run(["provider", "openrouter", "remove"], { inTerminal: true, input: answered });
      expect(ran).toEqual({ code: 0, stdout: "Removed provider openrouter from /cfg/providers.toml\n", stderr: "Remove provider openrouter, its stored keys and their limits? [y/N]\n" });
    }
    expect(await daemon.run(["provider", "openrouter", "auth", "work", "--remove"], { inTerminal: true, input: "n" })).toEqual({ code: 0, stdout: "", stderr: "Remove work from openrouter? [y/N]\nLeft as it was\n" });
    expect(sent(daemon)).toEqual([["remove_provider", { provider: "openrouter" }], ["remove_provider", { provider: "openrouter" }]]);
  });

  test("without a terminal it needs --yes", async () => {
    const daemon = answering();
    expect(await daemon.run(["provider", "openrouter", "remove"])).toEqual({ code: 1, stdout: "", stderr: "error: removing provider openrouter can't be undone; run it again with --yes\n" });
    expect(daemon.calls).toEqual([]);
  });
});

describe("adding a provider", () => {
  test("a known provider goes on to ask for its key", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "add", "openrouter"], { inTerminal: true, secrets: ["sk-k"] });
    expect(ran.stderr).toBe("openrouter API key (not shown as you type): ");
    expect(ran.stdout).toContain("── keys");
    expect(ran.stdout).toContain("(none)\n\nChanged openrouter\n");
    expect(sent(daemon)).toEqual([["add_provider", { name: "openrouter" }], ["add_credential", { provider: "openrouter", secret: "sk-k" }]]);
    const piped = answering();
    await piped.run(["provider", "add", "openrouter", "--stdin", "--no-check"], { input: "sk-p" });
    expect(sent(piped)).toEqual([["add_provider", { name: "openrouter" }], ["add_credential", { provider: "openrouter", no_check: true, secret: "sk-p" }]]);
  });

  test("without a terminal, or for JSON, it says how to add the key instead", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "add", "openrouter"]);
    expect(ran.stdout).toEndWith("(none)\n\nAdd its key with `shore provider openrouter auth --add`, or pipe one in with --stdin\n");
    const json = await daemon.run(["provider", "add", "openrouter", "--json"], { inTerminal: true });
    expect(json.stdout).toEndWith("}\n\nAdd its key with `shore provider openrouter auth --add`, or pipe one in with --stdin\n");
    expect(sent(daemon).map(([name]) => name)).toEqual(["add_provider", "add_provider"]);
  });

  test("a key already found in the daemon's environment is used rather than asked for", async () => {
    const reading = (env: string | null): StandIn => answering(() => changed(provider("openrouter", { credentials: [credential("missing", "env", "missing"), credential("default", "env", "works", { env })] })));
    const found = await reading("OPENROUTER_API_KEY").run(["provider", "add", "openrouter"], { inTerminal: true });
    expect(found.stdout).toEndWith("\n\nIt reads $OPENROUTER_API_KEY from the daemon's environment; add another key with `shore provider openrouter auth --add`\n");
    const piped = reading("OPENROUTER_API_KEY");
    await piped.run(["provider", "add", "openrouter", "--stdin"], { input: "sk-mine" });
    expect(sent(piped).at(-1)).toEqual(["add_credential", { provider: "openrouter", secret: "sk-mine" }]);
    expect((await reading(null).run(["provider", "add", "openrouter"])).stdout).toEndWith("It reads $its key from the daemon's environment; add another key with `shore provider openrouter auth --add`\n");
  });

  test("a provider without auth, signed in with logins, or told not to, asks for no key", async () => {
    for (const argv of [["provider", "add", "local", "--no-auth"], ["provider", "add", "claude_agent"], ["provider", "add", "mine", "--sdk", "claude_agent"], ["provider", "add", "mine", "--no-key"]]) {
      const daemon = answering();
      const ran = await daemon.run(argv, { inTerminal: true, secrets: ["sk-unasked"] });
      expect([argv, ran.stderr, ran.stdout.includes("Add its key")]).toEqual([argv, "", false]);
      expect(sent(daemon).map(([name]) => name)).toEqual(["add_provider"]);
    }
  });
});

describe("provider output", () => {
  test("the provider list shows each provider with its keys and catalog", () => {
    const data = {
      providers: [
        provider("anthropic", {
          sdk: "anthropic", discovery_enabled: true,
          credentials: [
            credential("work", "api_key", "works", { in_use: true }),
            credential("spare", "api_key", "missing"),
            credential("old", "api_key", "missing", { enabled: false }),
            credential("bad", "api_key", "invalid"),
            credential("gone", "api_key", "signed_out", { enabled: false }),
          ],
        }),
        provider("local", { enabled: false, base_url: "http://localhost:11434/v1", no_auth: true, cache: { present: true, models: 4, visible: 3, hidden: 2, fetched_at: null } }),
        provider("claude", { sdk: "claude-agent", base_url: "", credentials: [credential("max", "login", "works")], cache: { present: true, models: 9, visible: 3, hidden: 2, fetched_at: null } }),
      ],
    };
    expect(shown(providerList(PLAIN, data))).toEqual([
      "── providers",
      "✓ anthropic anthropic · discovery",
      "keys 5 · using work · 1 missing: spare · rejected: bad",
      "catalog not fetched yet",
      "",
      "· local openai",
      "base url http://localhost:11434/v1",
      "keys none needed",
      "catalog 3 shown of 5",
      "",
      "✓ claude claude-agent",
      "logins 1",
      "catalog 3 shown of 9",
    ]);
    expect(shown(providerList(PLAIN, { providers: [] }))).toEqual(["── providers", "(no providers configured; `shore provider add` lists the ones shore knows)"]);
  });

  test("a provider's keys are flagged when one is rejected or none in use is left", () => {
    const tone = (credentials: CredentialStatus[]): boolean => providerList(COLOURED, { providers: [provider("p", { credentials })] }).includes(`${ESC}[38;5;11m${credentials.length}`);
    const works = credential("work", "api_key", "works", { in_use: true });
    const missing = credential("spare", "api_key", "missing");
    const rejected = credential("bad", "api_key", "invalid");
    expect([tone([works, rejected]), tone([missing]), tone([works, missing]), tone([credential("idle", "api_key", "works")]), tone([])]).toEqual([true, true, false, false, false]);
    expect(tone([credential("out", "login", "signed_out")])).toBe(true);
    expect(providerList(COLOURED, { providers: [provider("off", { enabled: false })] })).toContain(`${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8moff${ESC}[0m  ${ESC}[38;5;8mopenai${ESC}[0m`);
    expect(providerList(COLOURED, { providers: [provider("on")] })).toContain(`${ESC}[38;5;10m✓${ESC}[0m on  openai\n`);
  });

  const windowed = (label: string, used: number): CredentialWindow[] => [{ window: label, label, percent_used: used, resets_at: null, limit: 0.8, limit_set: false, at_limit: true }];

  test("provider detail shows how it picks a credential and each one with its windows and sign-in", () => {
    const status = provider("claude", {
      sdk: "claude-agent", ignore_models: ["claude-2", "claude-instant"], subscription: true, selection: "room", selection_detail: "max has the most room",
      cache: { present: true, models: 4, visible: 3, hidden: 1, fetched_at: null },
      credentials: [
        credential("max", "login", "works", {
          in_use: true, hint: "ada@example.com", plan: "max", login_command: "shore provider claude auth max --login",
          windows: [{ window: "five_hour", label: "5-hour", percent_used: 0.25, resets_at: null, limit: 0.8, limit_set: true, at_limit: false }],
        }),
        credential("pro", "login", "over_quota", { detail: "weekly limit", login_command: "shore provider claude auth pro --login" }),
        credential("team", "login", "works", { windows: windowed("weekly", 0.5) }),
        credential("old", "api_key", "invalid", { enabled: false, hint: "sk-…1234" }),
        credential("ci", "env", "not_checked", { env: "ANTHROPIC_API_KEY" }),
      ],
    });
    expect(shown(providerDetail(PLAIN, status))).toEqual([
      "── provider · claude",
      "✓ claude claude-agent",
      "base url (sdk default)",
      "ignores claude-2, claude-instant",
      "billing subscription",
      "uses a login with room, preferring the week that resets soonest",
      "right now max has the most room",
      "catalog 3 shown of 4",
      "",
      "── logins",
      "* max login ada@example.com · works",
      `5-hour ${"█".repeat(5)}${"░".repeat(15)} limit 80% 25%`,
      "sign in with: shore provider claude auth max --login",
      "! pro login · at a limit weekly limit",
      "sign in with: shore provider claude auth pro --login",
      "team login · works",
      `weekly ${"█".repeat(10)}${"░".repeat(10)} moves on when another login has room 50%`,
      "· old stored sk-…1234 · rejected · disabled",
      "ci $ANTHROPIC_API_KEY · not checked yet",
    ]);
  });

  test("a provider's rows sit under its name, and its keys line up with each other", () => {
    const status = provider("p", { ignore_models: ["gpt-3"], credentials: [credential("a", "api_key", "works"), credential("longer", "api_key", "works")] });
    const drawn = providerDetail(PLAIN, status);
    expect(drawn).toContain("\n    base url  (sdk default)\n    ignores   gpt-3\n    uses      first that works, in order\n    catalog   not fetched yet\n");
    expect(drawn).toEndWith("\n  a       stored  · works\n  longer  stored  · works\n");
    expect(providerList(PLAIN, { providers: [provider("on")] })).toEndWith("\n  ✓ on  openai\n    keys     0\n    catalog  not fetched yet\n");
  });

  test("a provider pinned to one key says so and one with no keys says none", () => {
    const pinned = provider("openrouter", { enabled: false, base_url: "https://openrouter.ai/api/v1", discovery_enabled: true, pinned: "work" });
    expect(shown(providerDetail(PLAIN, pinned))).toEqual([
      "── provider · openrouter",
      "· openrouter openai · discovery",
      "base url https://openrouter.ai/api/v1",
      "uses only work",
      "catalog not fetched yet",
      "",
      "── keys",
      "(none)",
    ]);
    expect(shown(providerDetail(PLAIN, provider("openrouter", { pinned: "", selection_detail: "" })))).toContain("uses first that works, in order");
    expect(shown(providerDetail(PLAIN, provider("openrouter")))).not.toContain("right now");
  });

  test("each credential is marked and coloured by how it stands", () => {
    const keys = (credentials: CredentialStatus[]): string => providerDetail(COLOURED, provider("p", { credentials })).split("\n").slice(-2)[0] ?? "";
    expect(keys([credential("a", "api_key", "missing")])).toStartWith(`  ${ESC}[38;5;11m!${ESC}[0m ${ESC}[38;5;9ma${ESC}[0m`);
    expect(keys([credential("a", "api_key", "over_quota")])).toStartWith(`  ${ESC}[38;5;11m!${ESC}[0m ${ESC}[38;5;11ma${ESC}[0m`);
    expect(keys([credential("a", "api_key", "signed_out")])).toStartWith(`  ${ESC}[38;5;11m!${ESC}[0m`);
    expect(keys([credential("a", "api_key", "works")])).toStartWith(`  ${ESC}[38;5;8ma${ESC}[0m  ${ESC}[38;5;10m`);
    expect(keys([credential("a", "api_key", "works", { enabled: false })])).toStartWith(`  ${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8ma${ESC}[0m`);
    expect(keys([credential("a", "api_key", "not_checked")])).toStartWith(`  ${ESC}[38;5;8ma${ESC}[0m  ${ESC}[38;5;8mstored`);
  });

  test("each credential says how it is stored and how it stands", () => {
    const value = (kind: CredentialStatus["kind"], standing: CredentialStatus["standing"], extra: Partial<CredentialStatus>): string => shown(providerDetail(PLAIN, provider("p", { credentials: [credential("max", kind, standing, extra)] }))).at(-1) ?? "";
    expect(value("api_key", "works", { hint: "sk-…abcd", pinned: true })).toBe("max stored sk-…abcd · works · only this key");
    expect(value("api_key", "over_quota", { hint: "sk-…abcd" })).toBe("! max stored sk-…abcd · over quota");
    expect(value("env", "missing", { env: "OPENAI_API_KEY", hint: "sk-…9f" })).toBe("! max $OPENAI_API_KEY sk-…9f · missing");
    expect(value("env", "signed_out", { env: "OPENAI_API_KEY", enabled: false })).toBe("· max $OPENAI_API_KEY · signed out · disabled");
    expect(value("env", "works", { hint: "" })).toBe("max $ · works");
    expect(value("login", "over_quota", { hint: "ada@example.com", plan: "max" })).toBe("! max login ada@example.com · at a limit");
    expect(value("login", "works", { hint: "max", plan: "pro" })).toBe("max login pro · works");
    expect(value("login", "invalid", {})).toBe("! max login · rejected");
    expect(value("none", "not_checked", {})).toBe("max no key · not checked yet");
  });

  test("a credential note shows its problem, its spend limit and its recent use", () => {
    const noted = (standing: CredentialStatus["standing"], extra: Partial<CredentialStatus>): string => shown(providerDetail(PLAIN, provider("p", { credentials: [credential("work", "api_key", standing, { hint: "h", ...extra })] }))).at(-1) ?? "";
    expect(noted("invalid", { detail: "key revoked" })).toBe("! work stored h · rejected key revoked");
    expect(noted("works", { detail: "fine" })).toBe("work stored h · works");
    expect(noted("invalid", { detail: "rejected" })).toBe("! work stored h · rejected");
    expect(noted("invalid", { detail: "" })).toBe("! work stored h · rejected");
    expect(noted("over_quota", {
      limit: { cost_usd: 10, period: "month", spent_usd: 10.5, at_limit: true, resets_at: "2026-12-01T00:00:00Z" },
      usage: { cost_usd: 1.25, calls: 42, since: "2026-11-01T00:00:00Z" },
    })).toBe("! work stored h · over quota $10.50 of $10.00/month (at limit) · $1.25 in 30d, 42 calls");
    expect(noted("works", { limit: { cost_usd: 5, period: "week", spent_usd: 1, at_limit: false, resets_at: "2026-12-01T00:00:00Z" } })).toBe("work stored h · works $1.00 of $5.00/week");
    expect(noted("works", { usage: { cost_usd: 0.005, calls: 0, since: "" } })).toBe("work stored h · works $0.01 in 30d, — calls");
  });

  test("a login's windows say when they reset and what limit was set on them", () => {
    const windows: CredentialWindow[] = [
      { window: "five_hour", label: "5-hour", percent_used: 0.85, resets_at: "soon", limit: 0.8, limit_set: true, at_limit: true },
      { window: "seven_day", label: "weekly", percent_used: 0.2, resets_at: null, limit: 0, limit_set: false, at_limit: false },
      { window: "x", label: "x", percent_used: 0, resets_at: "", limit: 0.505, limit_set: true, at_limit: false },
    ];
    expect(shown(loginWindows(PLAIN, windows))).toEqual([
      `5-hour ${"█".repeat(17)}${"░".repeat(3)} resets soon · limit 80%, reached 85%`,
      `weekly ${"█".repeat(4)}${"░".repeat(16)} 20%`,
      `x ${"░".repeat(20)} limit 51% 0%`,
    ]);
    expect(loginWindows(PLAIN, windows).split("\n")[1]).toStartWith("  weekly  ");
  });

  test("a reset time is the local weekday and clock", () => {
    const at = new Date(2026, 11, 7, 0, 5);
    const noon = new Date(2026, 11, 8, 12, 30);
    const evening = new Date(2026, 11, 9, 21, 0);
    const reset = (date: Date): string => loginWindows(PLAIN, [{ window: "w", label: "w", percent_used: 0, resets_at: date.toISOString(), limit: 0, limit_set: false, at_limit: false }]);
    expect([reset(at), reset(noon), reset(evening)].map((line) => /resets (.*?) {2}/.exec(line)?.[1])).toEqual(["Mon 12:05 AM", "Tue 12:30 PM", "Wed 9:00 PM"]);
  });

  test("known providers say how each signs in and which are added", () => {
    const data = {
      presets: [
        { name: "anthropic", sdk: "anthropic", base_url: null, credential_kind: "api_key" as const, api_key_env: "ANTHROPIC_API_KEY", discover: true, configured: true },
        { name: "claude", sdk: "claude-agent", base_url: null, credential_kind: "login" as const, api_key_env: null, discover: false, configured: false },
        { name: "odd", sdk: "openai", base_url: null, credential_kind: "api_key" as const, api_key_env: null, discover: false, configured: false },
      ],
      sdks: [],
    };
    expect(shown(providerPresets(PLAIN, data))).toEqual([
      "── known providers",
      "✓ anthropic anthropic · key in $ANTHROPIC_API_KEY added",
      "claude claude-agent · Claude login",
      "odd openai · key in $",
      "",
      "Add one with `shore provider add <name>`, or your own with `shore provider add <name> --sdk openai --base-url <url>`",
    ]);
    expect(providerPresets(COLOURED, data)).toContain(`${ESC}[38;5;8manthropic${ESC}[0m`);
    expect(providerPresets(COLOURED, data)).toContain(`claude${ESC}[0m     claude-agent · Claude login\n`);
  });

  test("testing a credential says whether it works and why", () => {
    const tested = (ok: boolean, standing: CredentialStatus["standing"], detail: string): string[] => shown(credentialTested(PLAIN, { provider: "anthropic", credential: "work", ok, standing, detail, model_count: null }));
    expect(tested(true, "works", "3 models")).toEqual(["✓ anthropic work works 3 models"]);
    expect(tested(false, "invalid", "401 from the api")).toEqual(["! anthropic work rejected 401 from the api"]);
    expect(credentialTested(COLOURED, { provider: "a", credential: "w", ok: false, standing: "over_quota", detail: "", model_count: null })).toContain(`${ESC}[38;5;11mover quota${ESC}[0m`);
  });

  test("a changed provider says what changed and shows the provider", () => {
    expect(shown(providerChanged(PLAIN, { message: "Added openrouter to /cfg/providers.toml", provider: provider("openrouter"), file: "/cfg/providers.toml" })).slice(0, 4)).toEqual([
      "Added openrouter to /cfg/providers.toml",
      "",
      "── provider · openrouter",
      "✓ openrouter openai",
    ]);
  });

  test("removing a provider counts the keys and limits that went with it", () => {
    const removed = (keys: number, limits: number): string[] => shown(providerRemoved(PLAIN, { provider: "openrouter", keys_removed: keys, limits_removed: limits, file: "/cfg/providers.toml" }));
    expect(removed(2, 1)).toEqual(["Removed provider openrouter with its 2 stored keys and 1 spend limit from /cfg/providers.toml"]);
    expect(removed(1, 3)).toEqual(["Removed provider openrouter with its 1 stored key and 3 spend limits from /cfg/providers.toml"]);
    expect(removed(0, 0)).toEqual(["Removed provider openrouter from /cfg/providers.toml"]);
  });

  test("a provider's discovered models say whether the subscription covers them", () => {
    const model = (model_id: string, display_name: string | null, included?: boolean): Record<string, unknown> => ({
      source: "discovered", model_id, display_name, sdk: "openai", owned_by: null, context_length: null, max_output_tokens: null, supports_tools: null, supports_images: null, supports_reasoning: null, supports_prompt_cache: null,
      discovered_at: "2026-12-01T00:00:00Z", ...(included === undefined ? {} : { subscription_included: included }),
    });
    const data = { ...MODELS, discovered: [model("llama-3", "Llama 3", true), model("gpt-x", null, false), model("mistral", "Mistral")], hidden: [model("old-1", null), model("old-2", null)] };
    expect(shown(providerModels(PLAIN, data as never))).toEqual([
      "── models · openrouter",
      "MODEL ID NAME SUBSCRIPTION",
      "llama-3 Llama 3 included",
      "gpt-x paid",
      "mistral Mistral",
      "",
      "2 hidden · --all to include",
    ]);
    expect(shown(providerModels(PLAIN, MODELS as never))).toEqual(["── models · openrouter", "(nothing discovered yet)"]);
    expect(shown(providerModels(PLAIN, { ...MODELS, discovered: [model("a", null), model("b", "")] } as never))).toEqual(["── models · openrouter", "MODEL ID", "a", "b"]);
  });

  test("a refresh says how many models it found, and refreshing them all says which failed or were skipped", () => {
    expect(providerRefreshed(REFRESHED)).toBe("Refreshed openrouter: 3 models\n");
    expect([1, 2].map((model_count) => providerRefreshed({ ...REFRESHED, model_count }))).toEqual(["Refreshed openrouter: 1 model\n", "Refreshed openrouter: 2 models\n"]);
    const all = {
      results: [{ ...REFRESHED, ok: true as const }, { provider: "gone", ok: false as const, error: "401" }],
      skipped: [{ provider: "local", reason: "discovery disabled" as const }],
    };
    expect(providersRefreshed(PLAIN, all)).toBe([
      `── refreshed providers ${"─".repeat(57)}`,
      "  ✓ openrouter  3 models",
      "  ! gone        401",
      "  · local       skipped: discovery disabled",
      "",
    ].join("\n"));
    const toned = providersRefreshed(COLOURED, all);
    expect(toned).toContain(tinted(COLOURED, "bad", "401"));
    expect(toned).not.toContain(tinted(COLOURED, "bad", "3 models"));
    expect(providersRefreshed(PLAIN, { results: [], skipped: [] })).toBe(`── refreshed providers ${"─".repeat(57)}\n  (no provider finds its own models)\n`);
  });

  test("each command draws its answer, or prints it as JSON", async () => {
    const daemon = answering();
    for (const [argv, start] of [
      [["provider"], "── providers "],
      [["provider", "openrouter", "models"], "── models · openrouter "],
      [["provider", "refresh", "openrouter"], "Refreshed openrouter: 3 models"],
      [["provider", "refresh"], "── refreshed providers "],
      [["provider", "add"], "── known providers "],
      [["provider", "openrouter"], "── provider · openrouter "],
      [["provider", "openrouter", "auth", "work"], "  ✓ openrouter work  works  3 models"],
      [["provider", "openrouter", "remove", "-y"], "Removed provider openrouter"],
    ] as const) {
      expect([argv, (await daemon.run(argv)).stdout.slice(0, start.length)]).toEqual([argv, start]);
      expect(JSON.parse((await daemon.run([...argv, "--json"])).stdout)).toEqual(answer(required(daemon.calls.at(-1))));
    }
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing");
  return value;
}

describe("provider help", () => {
  test("the provider command's help lists what can be done to one provider, under its name", async () => {
    const daemon = answering();
    const help = (await daemon.run(["provider", "--help"])).stdout;
    expect(help).toStartWith("List, add or change providers and their keys\n\nUsage: shore provider [OPTIONS] [COMMAND]\n       shore provider <NAME> [COMMAND]\n\nCommands:\n  refresh  Fetch every provider's model list again\n  add      Add a provider, or list the ones Shore knows\n\nCommands for <NAME>:\n  (none)   Show its transport, keys or logins, and models\n  set      Change one of its settings\n");
    expect(help).toEndWith("Examples:\n  shore provider add openrouter\n  shore provider openrouter\n  shore provider openrouter auth work --test\n  shore provider openrouter limit work --spend 20/month\n");
  });

  test("one provider's help names it and lists what can be done to it", async () => {
    const daemon = answering();
    const help = (await daemon.run(["provider", "openrouter", "--help"])).stdout;
    expect(help).toStartWith("Show its transport, keys or logins, and models\n\nUsage: shore provider openrouter [OPTIONS] [COMMAND]\n\nCommands:\n  set      Change one of its settings\n");
    expect(help).toContain("      --json  Output raw JSON\n");
    const auth = (await daemon.run(["provider", "openrouter", "auth", "--help"])).stdout;
    expect(auth).toContain("Usage: shore provider openrouter auth [OPTIONS] [CREDENTIAL]\n");
    expect(auth).toContain("      --add [<NAME>]   Add a key or login; a key is named default, then key2 and so on");
    expect(auth).toContain("      --json           Output raw JSON\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing provider command lines", () => {
  const lookup: Lookup = async (completes, line) => {
    const values: Record<string, string[]> = {
      providers: ["openrouter", "anthropic"],
      credentials: line.given.get("<NAME>") === "openrouter" ? ["work", "personal"] : ["default"],
      "provider-presets": ["gemini"],
      sdks: ["openai", "gemini"],
      "provider-settings": ["discover", "base-url", "sdk"],
      "provider-setting-values": line.given.get("<SETTING>") === "sdk" ? ["openai", "gemini"] : ["true", "false"],
    };
    return (values[completes] ?? []).map((value) => ({ value }));
  };
  const offered = async (input: string): Promise<string[]> => {
    const words = input.split(" ");
    const current = words.pop() ?? "";
    return (await candidates(ROOT, words.filter((word) => word !== ""), current, lookup)).map((candidate) => candidate.value);
  };

  test("each position offers the values it accepts", async () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ["provider ", ["refresh", "add", "openrouter", "anthropic"]],
      ["provider open", ["openrouter"]],
      ["provider openrouter ", ["set", "unset", "enable", "disable", "remove", "auth", "use", "limit", "models", "refresh"]],
      ["provider openrouter auth ", ["work", "personal"]],
      ["provider anthropic auth ", ["default"]],
      ["provider openrouter use ", ["work", "personal"]],
      ["provider openrouter limit ", ["work", "personal"]],
      ["provider openrouter limit work --spend ", ["off"]],
      ["provider openrouter limit work --session ", ["off"]],
      ["provider openrouter auth --order ", ["work", "personal"]],
      ["provider openrouter set ", ["discover", "base-url", "sdk"]],
      ["provider openrouter unset ", ["discover", "base-url", "sdk"]],
      ["provider openrouter set discover ", ["true", "false"]],
      ["provider openrouter set sdk ", ["openai", "gemini"]],
      ["provider add ", ["gemini"]],
      ["provider add --sdk ", ["openai", "gemini"]],
      ["provider models ", ["openrouter", "anthropic"]],
      ["provider refresh ", ["openrouter", "anthropic"]],
    ];
    for (const [input, values] of cases) {
      expect([input, await offered(input)]).toEqual([input, [...values]]);
    }
  });

  test("the daemon supplies providers, their keys or logins, presets, sdks and settings", async () => {
    const schema = (key: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ key, kind: "string", type: "string", settable: true, optional: true, restart_required: false, secret: false, values: [], ...more });
    const daemon = answering((call) => {
      if (call.name === "list_providers") {
        return { providers: [provider("openrouter", { credentials: [credential("work", "api_key", "works"), credential("spare", "login", "over_quota")] }), provider("anthropic", { sdk: "anthropic" })] };
      }
      if (call.name === "provider_presets") {
        return { presets: [{ name: "openrouter", sdk: "openrouter", base_url: null, credential_kind: "api_key", api_key_env: null, discover: true, configured: true }, { name: "gemini", sdk: "gemini", base_url: null, credential_kind: "api_key", api_key_env: null, discover: true, configured: false }], sdks: ["openai", "gemini"] };
      }
      return {
        schema: [
          schema("triggers.enabled", { type: "boolean", values: ["true", "false"] }),
          schema("providers.openrouter.discover", { type: "boolean", values: ["true", "false"] }),
          schema("providers.openrouter.base_url"),
          schema("providers.openrouter.keys", { type: "list of table", settable: false }),
          schema("providers.openrouter.models.x"),
          schema("providers.<name>.base_url"),
          schema("providers.<name>.model", { source: "chat_models", values: ["fallback"] }),
          schema("providers.<name>.reasoning", { source: "tools", values: ["low", "high"] }),
          schema("providers.solo.reasoning", { values: ["mid"] }),
        ],
        sources: { chat_models: ["anthropic:opus"], tools: [], subagents: [], characters: [], providers: [] },
      };
    });
    const lookup2 = daemonLookup(captured(daemon.env));
    const given = (entries: Record<string, string>): { given: ReadonlyMap<string, string> } => ({ given: new Map(Object.entries(entries)) });
    expect(await lookup2("providers", given({}))).toEqual([{ value: "openrouter", help: "openai" }, { value: "anthropic", help: "anthropic" }]);
    expect(await lookup2("credentials", given({ "<NAME>": "OpenRouter" }))).toEqual([{ value: "work", help: "api_key · works" }, { value: "spare", help: "login · over_quota" }]);
    expect(await lookup2("credentials", given({ "<NAME>": "nobody" }))).toEqual([]);
    expect(await lookup2("provider-presets", given({}))).toEqual([{ value: "gemini", help: "gemini" }]);
    expect(await lookup2("sdks", given({}))).toEqual([{ value: "openai" }, { value: "gemini" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "openrouter", "<SETTING>": " sdk " }))).toEqual([{ value: "openai" }, { value: "gemini" }]);
    expect(await lookup2("provider-settings", given({ "<NAME>": "openrouter" }))).toEqual([{ value: "discover", help: "boolean" }, { value: "base-url", help: "string" }]);
    expect(await lookup2("provider-settings", given({ "<NAME>": "local" }))).toEqual([{ value: "base-url", help: "string" }, { value: "model", help: "string" }, { value: "reasoning", help: "string" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "openrouter", "<SETTING>": "discover" }))).toEqual([{ value: "true" }, { value: "false" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "local", "<SETTING>": "model" }))).toEqual([{ value: "anthropic:opus" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "local", "<SETTING>": "reasoning" }))).toEqual([{ value: "low" }, { value: "high" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "local", "<SETTING>": "nothing" }))).toEqual([]);
    expect(await lookup2("provider-settings", given({ "<NAME>": "solo" }))).toEqual([{ value: "reasoning", help: "string" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "solo", "<SETTING>": "reasoning" }))).toEqual([{ value: "mid" }]);
    expect(await lookup2("provider-setting-values", given({ "<NAME>": "openrouter", "<SETTING>": "base-url" }))).toEqual([]);
  });
});
