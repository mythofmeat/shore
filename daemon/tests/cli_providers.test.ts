import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup, type Lookup } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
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
    [["provider", "add", "agy"], "add_provider", { name: "agy" }],
    [["provider", "add", "google", "--sdk", "agy"], "add_provider", { name: "google", sdk: "agy" }],
    [["provider", "show", "claude-agent"], "provider_detail", { provider: "claude-agent" }],
    [["provider", "set", "openrouter", "--base-url", "https://example.com/v1"], "update_provider", { provider: "openrouter", base_url: "https://example.com/v1" }],
    [["provider", "set", "openrouter", "--sdk", "anthropic"], "update_provider", { provider: "openrouter", sdk: "anthropic" }],
    [["provider", "set", "openrouter", "--discover"], "update_provider", { provider: "openrouter", discover: true }],
    [["provider", "set", "openrouter", "--no-discover"], "update_provider", { provider: "openrouter", discover: false }],
    [["provider", "set", "openrouter", "--subscription"], "update_provider", { provider: "openrouter", subscription: true }],
    [["provider", "set", "openrouter", "--no-subscription"], "update_provider", { provider: "openrouter", subscription: false }],
    [["provider", "set", "openrouter", "--no-auth"], "update_provider", { provider: "openrouter", no_auth: true }],
    [["provider", "set", "openrouter", "--auth"], "update_provider", { provider: "openrouter", no_auth: false }],
    [["provider", "set", "openrouter", "--enable"], "update_provider", { provider: "openrouter", enabled: true }],
    [["provider", "set", "openrouter", "--disable"], "update_provider", { provider: "openrouter", enabled: false }],
    [["provider", "set", "openrouter", "--ignore-models", " gpt-*, claude-2,,"], "update_provider", { provider: "openrouter", ignore_models: ["gpt-*", "claude-2"] }],
    [["provider", "set", "openrouter", "--ignore-models", ""], "update_provider", { provider: "openrouter", ignore_models: [] }],
    [["provider", "set", "local", "--sdk", "openai", "--base-url", "http://x/v1", "--no-discover", "--no-auth", "--disable"], "update_provider", { provider: "local", sdk: "openai", base_url: "http://x/v1", discover: false, no_auth: true, enabled: false }],
    [["provider", "set", "openrouter", "--default", "Discover-It=x"], "update_provider", { provider: "openrouter", setting: "Discover_It", value: "x" }],
    [["provider", "set", "openrouter", "--default", "max-output-tokens=8192"], "update_provider", { provider: "openrouter", setting: "max_output_tokens", value: "8192" }],
    [["provider", "set", "openrouter", "--default", "reasoning-effort=high = max"], "update_provider", { provider: "openrouter", setting: "reasoning_effort", value: "high = max" }],
    [["provider", "set", "openrouter", "--reset", "base-url"], "update_provider", { provider: "openrouter", setting: "base_url", value: null }],
    [["provider", "remove", "openrouter", "--yes"], "remove_provider", { provider: "openrouter" }],
    [["provider", "remove", "openrouter", "-y"], "remove_provider", { provider: "openrouter" }],
    [["provider", "auth", "test", "openrouter", "work"], "test_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "auth", "set", "openrouter", "work", "--name", "office"], "update_credential", { provider: "openrouter", credential: "work", rename: "office" }],
    [["provider", "auth", "set", "openrouter", "work", "--disable"], "update_credential", { provider: "openrouter", credential: "work", enabled: false }],
    [["provider", "auth", "set", "openrouter", "work", "--enable"], "update_credential", { provider: "openrouter", credential: "work", enabled: true }],
    [["provider", "auth", "set", "openrouter", "work", "--name", "office", "--disable"], "update_credential", { provider: "openrouter", credential: "work", enabled: false, rename: "office" }],
    [["provider", "auth", "remove", "openrouter", "work", "--yes"], "remove_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "auth", "order", "openrouter", "work", "personal"], "order_credentials", { provider: "openrouter", order: ["work", "personal"] }],
    [["provider", "auth", "order", "openrouter", "work"], "order_credentials", { provider: "openrouter", order: ["work"] }],
    [["provider", "auth", "use", "openrouter", "work"], "select_credential", { provider: "openrouter", credential: "work" }],
    [["provider", "auth", "use", "openrouter", "--auto"], "select_credential", { provider: "openrouter", credential: null }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "20/month"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 20, period: "month" }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "off"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", " none "], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "$0"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "$$5"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 5 }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", " 2.5 / d "], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 2.5, period: "day" }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "1e1/hourly"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 10, period: "hour" }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", ".5/wk"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 0.5, period: "week" }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "inf/month"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null, period: "month" }],
    [["provider", "auth", "set", "openrouter", "work", "--spend=-NaN"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: null }],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "+3./mo"], "set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 3, period: "month" }],
    [["provider", "auth", "set", "claude_agent", "main", "--session", "80%", "--weekly", " 50 "], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: 0.8 }, { window: "weekly", limit: 0.5 }] }],
    [["provider", "auth", "set", "claude_agent", "main", "--session", "0.5%"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: 0.005 }] }],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly", "100%%"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "weekly", limit: 1 }] }],
    [["provider", "auth", "set", "claude_agent", "main", "--session", "off"], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: null }] }],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly", "none", "--session", " default "], "set_credential_limit", { provider: "claude_agent", credential: "main", windows: [{ window: "session", limit: null }, { window: "weekly", limit: null }] }],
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

describe("several changes in one command", () => {
  const said = (message: string): Record<string, unknown> => ({ ...changed(), message });
  let count = 0;
  const numbered = (): StandIn => {
    count = 0;
    return answering((call) => {
      if (call.name !== "update_provider" && call.name !== "update_credential" && call.name !== "set_credential_limit") return answer(call);
      count += 1;
      return said(`change ${String(count)}`);
    });
  };

  test("a provider's flags go in one change, then each default and reset in turn, and each change says what it did", async () => {
    const daemon = numbered();
    const ran = await daemon.run(["provider", "set", "openrouter", "--no-discover", "--default", "max-output-tokens=8000", "--default", "temperature=0.5", "--reset", "top-p"]);
    expect([ran.code, ran.stderr]).toEqual([0, ""]);
    expect(sent(daemon)).toEqual([
      ["update_provider", { provider: "openrouter", discover: false }],
      ["update_provider", { provider: "openrouter", setting: "max_output_tokens", value: "8000" }],
      ["update_provider", { provider: "openrouter", setting: "temperature", value: "0.5" }],
      ["update_provider", { provider: "openrouter", setting: "top_p", value: null }],
    ]);
    expect(ran.stdout).toStartWith("change 1\nchange 2\nchange 3\nchange 4\n\n── provider · openrouter ");
    const json = await numbered().run(["provider", "set", "openrouter", "--default", "a=1", "--reset", "b", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual(said("change 2"));
  });

  test("a key's limit is set before it is renamed or turned off", async () => {
    const daemon = numbered();
    const ran = await daemon.run(["provider", "auth", "set", "openrouter", "work", "--disable", "--spend", "5/day", "--name", "office"]);
    expect(sent(daemon)).toEqual([
      ["set_credential_limit", { provider: "openrouter", credential: "work", cost_usd: 5, period: "day" }],
      ["update_credential", { provider: "openrouter", credential: "work", enabled: false, rename: "office" }],
    ]);
    expect(ran.stdout).toStartWith("change 1\nchange 2\n\n");
    const windows = numbered();
    await windows.run(["provider", "auth", "set", "claude_agent", "main", "--weekly", "50", "--enable"]);
    expect(sent(windows).map(([name]) => name)).toEqual(["set_credential_limit", "update_credential"]);
  });

});

describe("refused provider command lines", () => {
  const refusals: readonly (readonly [readonly string[], string])[] = [
    [["provider", "auth", "set", "claude_agent", "main", "--session", "0%"], "--session must be between 0 and 100 (or 'off'); got \"0%\""],
    [["provider", "auth", "set", "claude_agent", "main", "--session", "100.5"], "--session must be between 0 and 100 (or 'off'); got \"100.5\""],
    [["provider", "auth", "set", "claude_agent", "main", "--session", "lots"], "--session expects a percentage (e.g. 80%) or 'off'; got \"lots\""],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly", "nan"], "--weekly must be between 0 and 100 (or 'off'); got \"nan\""],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly=-inf"], "--weekly must be between 0 and 100 (or 'off'); got \"-inf\""],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly", "Infinity"], "--weekly must be between 0 and 100 (or 'off'); got \"Infinity\""],
    [["provider", "auth", "set", "claude_agent", "main", "--weekly=-1"], "--weekly must be between 0 and 100 (or 'off'); got \"-1\""],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "lots"], "--spend expects an amount and optional period (e.g. 20/month) or 'off'; got \"lots\""],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "/month"], "--spend expects an amount and optional period (e.g. 20/month) or 'off'; got \"/month\""],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "0x10"], "--spend expects an amount and optional period (e.g. 20/month) or 'off'; got \"0x10\""],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "20/fortnight"], "invalid --spend period \"fortnight\"; expected hour, day, week, or month"],
    [["provider", "auth", "set", "openrouter", "work", "--spend", "20/toString"], "invalid --spend period \"toString\"; expected hour, day, week, or month"],
    [["provider", "auth", "set", "openrouter", "work"], "no changes specified; see `shore provider auth set --help`"],
    [["provider", "auth", "use", "openrouter"], "specify a credential name or pass --auto: `shore provider auth use openrouter <name>`"],
    [["provider", "set", "openrouter"], "no changes specified; see `shore provider set --help`"],
    [["provider", "set", "openrouter", "--default", "discover=off"], "use --discover or --no-discover instead of --default discover"],
    [["provider", "set", "openrouter", "--default", " base-url =x"], "use --base-url instead of --default base-url"],
    [["provider", "set", "openrouter", "--default", "sdk=openai"], "use --sdk instead of --default sdk"],
    [["provider", "set", "openrouter", "--default", "no-auth=true"], "use --auth or --no-auth instead of --default no-auth"],
    [["provider", "set", "openrouter", "--default", "ignore_models=x"], "use --ignore-models instead of --default ignore_models"],
    [["provider", "set", "openrouter", "--default", "subscription=1"], "use --subscription or --no-subscription instead of --default subscription"],
    [["provider", "set", "openrouter", "--default", "enabled=no"], "use --enable or --disable instead of --default enabled"],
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
      [["provider", "auth", "test", "openrouter"], "the following required arguments were not provided:\n  <CREDENTIAL>"],
      [["provider", "auth", "set", "openrouter", "work", "--disable", "--enable"], "the argument '--enable' cannot be used with '--disable'"],
      [["provider", "auth", "add", "openrouter", "--stdin", "--env", "KEY"], "the argument '--stdin' cannot be used with '--env <VAR>'"],
      [["provider", "auth", "use", "openrouter", "work", "--auto"], "the argument '--auto' cannot be used with '[CREDENTIAL]'"],
      [["provider", "auth", "set", "openrouter", "work", "--spend", "1", "--weekly", "5"], "the argument '--spend <USD[/PERIOD]>' cannot be used with '--weekly <PERCENT>'"],
      [["provider", "auth", "replace", "openrouter", "work", "--env", "KEY"], "unexpected argument '--env' found"],
      [["provider", "add", "x", "--no-auth", "--no-key"], "the argument '--no-auth' cannot be used with '--no-key'"],
      [["provider", "add", "x", "--no-key", "--stdin"], "the argument '--no-key' cannot be used with '--stdin'"],
      [["provider", "set", "openrouter", "--discover", "--no-discover"], "the argument '--discover' cannot be used with '--no-discover'"],
      [["provider", "set", "openrouter", "--auth", "--no-auth"], "the argument '--auth' cannot be used with '--no-auth'"],
      [["provider", "set", "openrouter", "--enable", "--disable"], "the argument '--enable' cannot be used with '--disable'"],
      [["provider", "set", "openrouter", "--default", "discover"], "invalid value 'discover' for '--default <SETTING=VALUE>': expected setting=value, e.g. max-output-tokens=8000"],
      [["provider", "set", "openrouter", "--default", "=8"], "invalid value '=8' for '--default <SETTING=VALUE>': missing setting name before '=' in '=8'"],
    ] as const) {
      const ran = await daemon.run(argv);
      expect([argv, ran.code, ran.stderr.split("\n\nUsage:")[0]?.split("\n\nFor more")[0]]).toEqual([argv, 2, `error: ${problem}`]);
    }
    expect(daemon.calls).toEqual([]);
  });

  test("the old name-first spelling points at the command that comes first now", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "openrouter", "auth"]);
    expect([ran.code, ran.stderr]).toEqual([1, "error: put the subcommand before the name: `shore provider show`\n\n  shore provider show openrouter\n"]);
    expect(daemon.calls).toEqual([]);
  });
});

describe("keys", () => {
  test("a key is asked for without echo and travels only in the request", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "auth", "add", "openrouter", "work"], { inTerminal: true, secrets: [" sk-typed "] });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe("openrouter key work (input hidden): ");
    expect(sent(daemon)).toEqual([["provider_detail", { provider: "openrouter" }], ["add_credential", { provider: "openrouter", name: "work", secret: "sk-typed" }]]);
    expect(ran.stdout).toStartWith("Changed openrouter\n\n── provider · openrouter ");
    const unnamed = answering();
    const bare = await unnamed.run(["provider", "auth", "add", "openrouter"], { inTerminal: true, secrets: ["sk-1"] });
    expect(bare.stderr).toBe("openrouter API key (input hidden): ");
    expect(sent(unnamed).at(-1)).toEqual(["add_credential", { provider: "openrouter", secret: "sk-1" }]);
  });

  test("a key can be piped in, or left in the daemon's environment, without asking whether the provider signs in", async () => {
    const piped = answering();
    expect((await piped.run(["provider", "auth", "add", "openrouter", "--stdin", "--no-check"], { input: "  sk-piped\n" })).code).toBe(0);
    expect(sent(piped)).toEqual([["add_credential", { provider: "openrouter", no_check: true, secret: "sk-piped" }]]);
    const env = answering();
    await env.run(["provider", "auth", "add", "openrouter", "ci", "--env", "OPENROUTER_CI_KEY"]);
    await env.run(["provider", "auth", "add", "openrouter", "--env", "KEY"]);
    expect(sent(env)).toEqual([["add_credential", { provider: "openrouter", name: "ci", env: "OPENROUTER_CI_KEY" }], ["add_credential", { provider: "openrouter", env: "KEY" }]]);
  });

  test("replacing a key asks for the new one and changes the stored one", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "auth", "replace", "openrouter", "work"], { inTerminal: true, secrets: ["sk-new"] });
    expect(ran.stderr).toBe("openrouter key work (input hidden): ");
    expect(sent(daemon)).toEqual([["update_credential", { provider: "openrouter", credential: "work", secret: "sk-new" }]]);
    const piped = answering();
    await piped.run(["provider", "auth", "replace", "openrouter", "work", "--stdin", "--no-check"], { input: "sk-3" });
    expect(sent(piped)).toEqual([["update_credential", { provider: "openrouter", no_check: true, secret: "sk-3", credential: "work" }]]);
  });

  test("a key that can't be asked for, isn't typed, or doesn't come in changes nothing", async () => {
    const daemon = answering();
    expect(await daemon.run(["provider", "auth", "add", "openrouter", "work"])).toEqual({ code: 1, stdout: "", stderr: "error: no interactive terminal available; pass the key via --stdin or --env\n" });
    expect((await daemon.run(["provider", "auth", "add", "openrouter", "work"], { inTerminal: true, secrets: ["  "] })).stderr).toEndWith("error: empty key; no changes made\n");
    expect((await daemon.run(["provider", "auth", "add", "openrouter", "--stdin"], { input: " \n" })).stderr).toBe("error: empty standard input\n");
    expect(sent(daemon).filter(([name]) => name !== "provider_detail")).toEqual([]);
  });
});

describe("signing in", () => {
  const signing = (credentials: CredentialStatus[] = []): StandIn => answering((call) => answer(call, provider("claude_agent", { sdk: "claude_agent", credential_kind: "login", credentials })));

  test("a login signs in again through a link and the code pasted back", async () => {
    const daemon = signing();
    const ran = await daemon.run(["provider", "auth", "login", "claude_agent", "main"], { input: " CODE-1 \n" });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe("Open this link to sign in:\n\nhttps://claude.example/sign-in\n\nAuthorization code: ");
    expect(sent(daemon)).toEqual([["start_sign_in", { provider: "claude_agent", credential: "main" }], ["finish_sign_in", { provider: "claude_agent", credential: "main", code: "CODE-1" }]]);
    expect(ran.stdout).toStartWith("Changed openrouter\n");
    const json = await daemon.run(["provider", "auth", "login", "claude_agent", "main", "--json"], { input: "CODE-2" });
    expect(JSON.parse(json.stdout)).toEqual(changed());
  });

  test("adding to a provider that signs in starts a sign-in, named only when a name was given", async () => {
    const daemon = signing();
    await daemon.run(["provider", "auth", "add", "claude_agent"], { input: "C" });
    await daemon.run(["provider", "auth", "add", "claude_agent", "work"], { input: "C" });
    expect(sent(daemon).filter(([name]) => name === "start_sign_in")).toEqual([["start_sign_in", { provider: "claude_agent", add: true }], ["start_sign_in", { provider: "claude_agent", credential: "work", add: true }]]);
    const piped = signing();
    await piped.run(["provider", "auth", "add", "claude_agent", "work", "--stdin"], { input: "sk" });
    expect(sent(piped)).toEqual([["add_credential", { provider: "claude_agent", name: "work", secret: "sk" }]]);
  });

  test("a provider that runs on agy signs in with no login named, and adding to it starts the same sign-in", async () => {
    const daemon = answering((call) => answer(call, provider("agy", { sdk: "agy", no_auth: true, credential_kind: "none" })));
    const ran = await daemon.run(["provider", "auth", "login", "agy"], { input: "4/code\n" });
    expect([ran.code, ran.stderr]).toEqual([0, "Open this link to sign in:\n\nhttps://claude.example/sign-in\n\nAuthorization code: "]);
    expect(sent(daemon)).toEqual([["start_sign_in", { provider: "agy" }], ["finish_sign_in", { provider: "claude_agent", credential: "main", code: "4/code" }]]);
    await daemon.run(["provider", "auth", "add", "agy"], { input: "4/code" });
    expect(sent(daemon).slice(2).map(([name, args]) => [name, name === "finish_sign_in" ? null : args])).toEqual([
      ["provider_detail", { provider: "agy" }], ["start_sign_in", { provider: "agy", add: true }], ["finish_sign_in", null],
    ]);
    await daemon.run(["provider", "auth", "login", "agy", "ada@example.com"], { input: "4/code" });
    await daemon.run(["provider", "auth", "use", "agy", "ada@example.com"]);
    expect(sent(daemon).slice(5).filter(([name]) => name !== "finish_sign_in")).toEqual([
      ["start_sign_in", { provider: "agy", credential: "ada@example.com" }], ["select_credential", { provider: "agy", credential: "ada@example.com" }],
    ]);
    const keyed = answering((call) => answer(call, provider("local", { sdk: "openai", no_auth: true, credential_kind: "none" })));
    await keyed.run(["provider", "auth", "add", "local", "--stdin"], { input: "sk" });
    await keyed.run(["provider", "auth", "add", "local"], { inTerminal: true, secrets: ["sk-typed"] });
    expect(sent(keyed).map(([name]) => name)).toEqual(["add_credential", "provider_detail", "add_credential"]);
  });

  test("no code, or an interrupt, cancels the sign-in", async () => {
    const daemon = signing();
    const login = ["provider", "auth", "login", "claude_agent", "main"];
    const empty = await daemon.run(login, { input: "  \n" });
    expect([empty.code, empty.stderr.endsWith("Authorization code: error: sign-in cancelled; no changes made\n")]).toEqual([1, true]);
    expect(sent(daemon).at(-1)).toEqual(["cancel_sign_in", { provider: "claude_agent", credential: "main" }]);
    const stopped = await daemon.run(login, { input: "CODE", interrupt: true });
    expect(stopped.stderr).toEndWith("Authorization code: \nerror: sign-in cancelled; no changes made\n");
    expect(sent(daemon).map(([name]) => name)).toEqual(["start_sign_in", "cancel_sign_in", "start_sign_in", "cancel_sign_in"]);
    const refused = failing("cancel_sign_in");
    expect((await refused.run(login)).stderr).toEndWith("error: sign-in cancelled; no changes made\n");
  });

  test("a sign-in that fails to finish says how to pick it back up", async () => {
    const daemon = failing("finish_sign_in");
    const ran = await daemon.run(["provider", "auth", "login", "claude_agent", "main"], { input: "CODE" });
    expect(ran.code).toBe(1);
    expect(ran.stderr).toEndWith("error: finish_sign_in failed\nRe-run the same command to resume sign-in.\n");
  });
});

describe("removing", () => {
  test("asks first on a terminal, and only a yes goes ahead", async () => {
    const daemon = answering();
    for (const answered of ["y", " YES "]) {
      const ran = await daemon.run(["provider", "remove", "openrouter"], { inTerminal: true, input: answered });
      expect(ran).toEqual({ code: 0, stdout: "Removed provider openrouter from /cfg/providers.toml\n", stderr: "Remove provider openrouter, its stored keys, and their limits? [y/N]\n" });
    }
    expect(await daemon.run(["provider", "auth", "remove", "openrouter", "work"], { inTerminal: true, input: "n" })).toEqual({ code: 0, stdout: "", stderr: "Remove work from openrouter? [y/N]\nCancelled; no changes made\n" });
    expect(sent(daemon)).toEqual([["remove_provider", { provider: "openrouter" }], ["remove_provider", { provider: "openrouter" }]]);
  });

  test("without a terminal it needs --yes", async () => {
    const daemon = answering();
    expect(await daemon.run(["provider", "remove", "openrouter"])).toEqual({ code: 1, stdout: "", stderr: "error: removing provider openrouter cannot be undone; pass --yes to confirm\n" });
    expect(daemon.calls).toEqual([]);
  });
});

describe("adding a provider", () => {
  test("a known provider goes on to ask for its key", async () => {
    const daemon = answering();
    const ran = await daemon.run(["provider", "add", "openrouter"], { inTerminal: true, secrets: ["sk-k"] });
    expect(ran.stderr).toBe("openrouter API key (input hidden): ");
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
    expect(ran.stdout).toEndWith("(none)\n\nAdd an API key with `shore provider auth add openrouter`, or pass one via --stdin\n");
    const json = await daemon.run(["provider", "add", "openrouter", "--json"], { inTerminal: true });
    expect(() => { JSON.parse(json.stdout); }).not.toThrow();
    expect(json.stderr).toBe("Add an API key with `shore provider auth add openrouter`, or pass one via --stdin\n");
    expect(sent(daemon).map(([name]) => name)).toEqual(["add_provider", "add_provider"]);
  });

  test("a key already found in the daemon's environment is used rather than asked for", async () => {
    const reading = (env: string | null): StandIn => answering(() => changed(provider("openrouter", { credentials: [credential("missing", "env", "missing"), credential("default", "env", "works", { env })] })));
    const found = await reading("OPENROUTER_API_KEY").run(["provider", "add", "openrouter"], { inTerminal: true });
    expect(found.stdout).toEndWith("\n\nUsing $OPENROUTER_API_KEY from the daemon environment; add another key with `shore provider auth add openrouter`\n");
    const piped = reading("OPENROUTER_API_KEY");
    await piped.run(["provider", "add", "openrouter", "--stdin"], { input: "sk-mine" });
    expect(sent(piped).at(-1)).toEqual(["add_credential", { provider: "openrouter", secret: "sk-mine" }]);
    expect((await reading(null).run(["provider", "add", "openrouter"])).stdout).toEndWith("Using the environment variable from the daemon environment; add another key with `shore provider auth add openrouter`\n");
  });

  test("a provider without auth, signed in with logins or by its own harness, or told not to, asks for no key", async () => {
    const adds = [
      ["provider", "add", "local", "--no-auth"], ["provider", "add", "claude_agent"], ["provider", "add", "mine", "--sdk", "claude_agent"], ["provider", "add", "mine", "--no-key"],
      ["provider", "add", "agy"], ["provider", "add", "google", "--sdk", "agy"], ["provider", "add", "claude_agent", "--sdk", "openai"], ["provider", "add", "agy", "--sdk", "openai"],
    ];
    for (const argv of adds) {
      const daemon = answering();
      const ran = await daemon.run(argv, { inTerminal: true, secrets: ["sk-unasked"] });
      expect([argv, ran.stderr, ran.stdout.includes("Add an API key")]).toEqual([argv, "", false]);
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
      "catalog not fetched",
      "",
      "· local openai",
      "base url http://localhost:11434/v1",
      "keys no auth required",
      "catalog 3/5 models",
      "",
      "✓ claude claude-agent",
      "logins 1",
      "catalog 3/9 models",
    ]);
    expect(shown(providerList(PLAIN, { providers: [] }))).toEqual(["── providers", "(no providers configured; run `shore provider add` to list presets)"]);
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

  test("a provider with its own sign-in shows how the sign-in stands in the list, and the sign-in with its limits in the detail", () => {
    const week = { window: "Gemini Models weekly limit", label: "Gemini Models weekly limit", percent_used: 0.23, resets_at: null, limit: 1, limit_set: false, at_limit: false };
    const agy = (standing: CredentialStatus["standing"], extra: Partial<CredentialStatus> = {}): ProviderStatus =>
      provider("google", { sdk: "agy", no_auth: true, credentials: [credential("google", "none", standing, { in_use: true, ...extra })] });
    const listed = (status: ProviderStatus): string => shown(providerList(PLAIN, { providers: [status] }))[2] ?? "";
    expect([listed(agy("works")), listed(agy("signed_out")), listed(agy("over_quota")), listed(agy("not_checked")), listed(provider("google", { sdk: "agy", no_auth: true }))]).toEqual([
      "sign-in ok", "sign-in signed out", "sign-in over quota", "sign-in unchecked", "sign-in unchecked",
    ]);
    const warned = (status: ProviderStatus): boolean => providerList(COLOURED, { providers: [status] }).includes(`${ESC}[38;5;11m`);
    expect([warned(agy("works")), warned(agy("signed_out")), warned(agy("over_quota")), warned(agy("not_checked"))]).toEqual([false, true, true, false]);
    expect(shown(providerDetail(PLAIN, agy("works", { windows: [week] }))).slice(-3)).toEqual([
      "── sign-in",
      "* google agy sign-in · ok",
      "Gemini Models weekly limit █████░░░░░░░░░░░░░░░ 23%",
    ]);
    expect(shown(providerDetail(PLAIN, agy("signed_out", { detail: "agy is not signed in to a Google account" }))).slice(-2)).toEqual([
      "── sign-in",
      "* google agy sign-in · signed out agy is not signed in to a Google account",
    ]);
    expect(shown(providerDetail(PLAIN, provider("local", { no_auth: true, credentials: [credential("none", "none", "works")] }))).slice(-2)).toEqual(["── keys", "none no key · ok"]);
    expect(listed(provider("claude", { sdk: "claude_agent", credentials: [credential("max", "login", "works")] }))).toBe("logins 1");
    expect(shown(providerDetail(PLAIN, agy("works"))).some((line) => line.startsWith("selection"))).toBe(false);
  });

  test("with several of agy's logins the list names the one in use and how it stands, and the detail says which comes next", () => {
    const login = (name: string, standing: CredentialStatus["standing"], extra: Partial<CredentialStatus> = {}) => credential(name, "login", standing, { hint: `${name}@example.com`, ...extra });
    const agy = (...credentials: CredentialStatus[]): ProviderStatus => provider("agy", { sdk: "agy", no_auth: true, credentials });
    const using = (standing: CredentialStatus["standing"]) => login("ada", standing, { in_use: true });
    const bea = login("bea", "signed_out");
    const listed = (status: ProviderStatus): string => shown(providerList(PLAIN, { providers: [status] }))[2] ?? "";
    expect([agy(using("works")), agy(bea, using("works")), agy(using("over_quota"), bea), agy(using("signed_out"), bea), agy(bea, login("cy", "not_checked"))].map(listed)).toEqual([
      "logins 1 · using ada · ok", "logins 2 · using ada · ok", "logins 2 · using ada · at limit", "logins 2 · using ada · signed out", "logins 2 · signed out",
    ]);
    const warned = (status: ProviderStatus): boolean => providerList(COLOURED, { providers: [status] }).includes(`${ESC}[38;5;11m${String(status.credentials.length)}`);
    expect([agy(using("works"), bea), agy(using("over_quota"), bea), agy(using("signed_out"), bea)].map(warned)).toEqual([false, true, true]);
    const detail = (status: ProviderStatus) => shown(providerDetail(PLAIN, status)).filter((line) => /^(selection|── logins|[*!]? ?(ada|bea)) ?/.test(line));
    expect(detail(agy(using("works"), login("bea", "works")))).toEqual(["selection manual (stays on the chosen login)", "── logins", "* ada login ada@example.com · ok", "bea login bea@example.com · ok"]);
    expect(detail(agy(using("works"), login("bea", "works", { next: true })))).toEqual([
      "selection switches to bea when replies in progress have finished", "── logins", "* ada login ada@example.com · ok", "bea login bea@example.com · ok · next",
    ]);
    expect(detail(agy(using("works")))).toEqual(["── logins", "* ada login ada@example.com · ok"]);
  });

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
      "base url (SDK default)",
      "ignores claude-2, claude-instant",
      "billing subscription",
      "selection auto (login with capacity, earliest weekly reset first)",
      "status max has the most room",
      "catalog 3/4 models",
      "",
      "── logins",
      "* max login ada@example.com · ok",
      `5-hour ${"█".repeat(5)}${"░".repeat(15)} limit 80% 25%`,
      "sign in with: shore provider claude auth max --login",
      "! pro login · at limit weekly limit",
      "sign in with: shore provider claude auth pro --login",
      "team login · ok",
      `weekly ${"█".repeat(10)}${"░".repeat(10)} switches when another login has capacity 50%`,
      "· old stored sk-…1234 · invalid · disabled",
      "ci $ANTHROPIC_API_KEY · unchecked",
    ]);
  });

  test("a provider's rows sit under its name, and its keys line up with each other", () => {
    const status = provider("p", { ignore_models: ["gpt-3"], credentials: [credential("a", "api_key", "works"), credential("longer", "api_key", "works")] });
    const drawn = providerDetail(PLAIN, status);
    expect(drawn).toContain("\n    base url   (SDK default)\n    ignores    gpt-3\n    selection  failover (in configured order)\n    catalog    not fetched\n");
    expect(drawn).toEndWith("\n  a       stored  · ok\n  longer  stored  · ok\n");
    expect(providerList(PLAIN, { providers: [provider("on")] })).toEndWith("\n  ✓ on  openai\n    keys     0\n    catalog  not fetched\n");
  });

  test("a provider pinned to one key says so and one with no keys says none", () => {
    const pinned = provider("openrouter", { enabled: false, base_url: "https://openrouter.ai/api/v1", discovery_enabled: true, pinned: "work" });
    expect(shown(providerDetail(PLAIN, pinned))).toEqual([
      "── provider · openrouter",
      "· openrouter openai · discovery",
      "base url https://openrouter.ai/api/v1",
      "selection pinned to work",
      "catalog not fetched",
      "",
      "── keys",
      "(none)",
    ]);
    expect(shown(providerDetail(PLAIN, provider("openrouter", { pinned: "", selection_detail: "" })))).toContain("selection failover (in configured order)");
    expect(shown(providerDetail(PLAIN, provider("openrouter")))).not.toContain("status");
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
    expect(value("api_key", "works", { hint: "sk-…abcd", pinned: true })).toBe("max stored sk-…abcd · ok · pinned");
    expect(value("api_key", "over_quota", { hint: "sk-…abcd" })).toBe("! max stored sk-…abcd · over quota");
    expect(value("env", "missing", { env: "OPENAI_API_KEY", hint: "sk-…9f" })).toBe("! max $OPENAI_API_KEY sk-…9f · missing");
    expect(value("env", "signed_out", { env: "OPENAI_API_KEY", enabled: false })).toBe("· max $OPENAI_API_KEY · signed out · disabled");
    expect(value("env", "works", { hint: "" })).toBe("max $ · ok");
    expect(value("login", "over_quota", { hint: "ada@example.com", plan: "max" })).toBe("! max login ada@example.com · at limit");
    expect(value("login", "works", { hint: "max", plan: "pro" })).toBe("max login pro · ok");
    expect(value("login", "invalid", {})).toBe("! max login · invalid");
    expect(value("none", "not_checked", {})).toBe("max no key · unchecked");
  });

  test("a credential note shows its problem, its spend limit and its recent use", () => {
    const noted = (standing: CredentialStatus["standing"], extra: Partial<CredentialStatus>): string => shown(providerDetail(PLAIN, provider("p", { credentials: [credential("work", "api_key", standing, { hint: "h", ...extra })] }))).at(-1) ?? "";
    expect(noted("invalid", { detail: "key revoked" })).toBe("! work stored h · invalid key revoked");
    expect(noted("works", { detail: "fine" })).toBe("work stored h · ok");
    expect(noted("invalid", { detail: "invalid" })).toBe("! work stored h · invalid");
    expect(noted("invalid", { detail: "" })).toBe("! work stored h · invalid");
    expect(noted("over_quota", {
      limit: { cost_usd: 10, period: "month", spent_usd: 10.5, at_limit: true, resets_at: "2026-12-01T00:00:00Z" },
      usage: { cost_usd: 1.25, calls: 42, since: "2026-11-01T00:00:00Z" },
    })).toBe("! work stored h · over quota $10.50 of $10.00/month (at limit) · $1.25 in 30d, 42 calls");
    expect(noted("works", { limit: { cost_usd: 5, period: "week", spent_usd: 1, at_limit: false, resets_at: "2026-12-01T00:00:00Z" } })).toBe("work stored h · ok $1.00 of $5.00/week");
    expect(noted("works", { usage: { cost_usd: 0.005, calls: 0, since: "" } })).toBe("work stored h · ok $0.01 in 30d, — calls");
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
        { name: "agy", sdk: "agy", base_url: null, credential_kind: "none" as const, api_key_env: null, discover: true, configured: false },
      ],
      sdks: [],
    };
    expect(shown(providerPresets(PLAIN, data))).toEqual([
      "── provider presets",
      "✓ anthropic anthropic · $ANTHROPIC_API_KEY added",
      "claude claude-agent · Claude login",
      "odd openai · $",
      "agy agy · managed sign-in",
      "",
      "Add a preset with `shore provider add <name>`, or a custom provider with `shore provider add <name> --sdk openai --base-url <url>`",
    ]);
    expect(providerPresets(COLOURED, data)).toContain(`${ESC}[38;5;8manthropic${ESC}[0m`);
    expect(providerPresets(COLOURED, data)).toContain(`claude${ESC}[0m     claude-agent · Claude login\n`);
  });

  test("testing a credential says whether it works and why", () => {
    const tested = (ok: boolean, standing: CredentialStatus["standing"], detail: string): string[] => shown(credentialTested(PLAIN, { provider: "anthropic", credential: "work", ok, standing, detail, model_count: null }));
    expect(tested(true, "works", "3 models")).toEqual(["✓ anthropic work ok 3 models"]);
    expect(tested(false, "invalid", "401 from the api")).toEqual(["! anthropic work invalid 401 from the api"]);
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
    expect(removed(2, 1)).toEqual(["Removed provider openrouter (2 stored keys, 1 spend limit) from /cfg/providers.toml"]);
    expect(removed(1, 3)).toEqual(["Removed provider openrouter (1 stored key, 3 spend limits) from /cfg/providers.toml"]);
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
    expect(shown(providerModels(PLAIN, MODELS as never))).toEqual(["── models · openrouter", "(no models discovered)"]);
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
    expect(providersRefreshed(PLAIN, { results: [], skipped: [] })).toBe(`── refreshed providers ${"─".repeat(57)}\n  (no providers support model discovery)\n`);
  });

  test("each command draws its answer, or prints it as JSON", async () => {
    const daemon = answering();
    for (const [argv, start] of [
      [["provider"], "── providers "],
      [["provider", "models", "openrouter"], "── models · openrouter "],
      [["provider", "refresh", "openrouter"], "Refreshed openrouter: 3 models"],
      [["provider", "refresh"], "── refreshed providers "],
      [["provider", "add"], "── provider presets "],
      [["provider", "show", "openrouter"], "── provider · openrouter "],
      [["provider", "auth", "test", "openrouter", "work"], "  ✓ openrouter work  ok  3 models"],
      [["provider", "remove", "openrouter", "-y"], "Removed provider openrouter"],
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
  test("the provider command's help lists its commands, each taking the provider after it", async () => {
    const daemon = answering();
    const help = (await daemon.run(["provider", "--help"])).stdout;
    expect(help).toStartWith("List, add, configure, or remove providers and credentials\n\nUsage: shore provider [OPTIONS] [COMMAND]\n\nCommands:\n  show     Show provider configuration, credentials, and model catalog status\n  add      Add a provider or list built-in presets\n  set      Update provider settings\n");
    expect(help).toEndWith("Examples:\n  shore provider add openrouter\n  shore provider show openrouter\n  shore provider auth test openrouter work\n  shore provider auth set openrouter work --spend 20/month\n");
    const auth = (await daemon.run(["provider", "auth", "--help"])).stdout;
    expect(auth).toContain("Usage: shore provider auth [OPTIONS] <COMMAND>\n");
    expect(auth).toContain("  add      Add an API key or sign in a new login\n");
    const add = (await daemon.run(["provider", "auth", "add", "--help"])).stdout;
    expect(add).toContain("Usage: shore provider auth add [OPTIONS] <PROVIDER> [NAME]\n");
    expect(add).toContain("      --json       Output raw JSON\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing provider command lines", () => {
  const lookup: Lookup = async (completes, line) => {
    const values: Record<string, string[]> = {
      providers: ["openrouter", "anthropic"],
      credentials: line.given.get("<PROVIDER>") === "openrouter" ? ["work", "personal"] : ["default"],
      "provider-presets": ["gemini"],
      sdks: ["openai", "gemini"],
      "provider-settings": ["base-url", "max-output-tokens"],
      "provider-defaults": ["max-output-tokens="],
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
      ["provider ", ["show", "add", "set", "remove", "models", "refresh", "auth"]],
      ["provider show ", ["openrouter", "anthropic"]],
      ["provider set open", ["openrouter"]],
      ["provider auth ", ["add", "login", "replace", "test", "set", "remove", "order", "use"]],
      ["provider auth test ", ["openrouter", "anthropic"]],
      ["provider auth test openrouter ", ["work", "personal"]],
      ["provider auth test anthropic ", ["default"]],
      ["provider auth use openrouter ", ["work", "personal"]],
      ["provider auth order openrouter work ", ["work", "personal"]],
      ["provider auth set openrouter work --spend ", ["off"]],
      ["provider auth set openrouter work --session ", ["off"]],
      ["provider set openrouter --reset ", ["base-url", "max-output-tokens"]],
      ["provider set openrouter --default ", ["max-output-tokens="]],
      ["provider set openrouter --sdk ", ["openai", "gemini"]],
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
          schema("wakes.enabled", { type: "boolean", values: ["true", "false"] }),
          schema("providers.openrouter.discover", { type: "boolean", values: ["true", "false"] }),
          schema("providers.openrouter.base_url"),
          schema("providers.openrouter.cache_ttl", { values: ["5m", "1h"] }),
          schema("providers.openrouter.keys", { type: "list of table", settable: false }),
          schema("providers.openrouter.models.x"),
          schema("providers.<name>.base_url"),
          schema("providers.<name>.model", { source: "chat_models", values: ["fallback"] }),
          schema("providers.<name>.reasoning", { source: "tools", values: ["low", "high"] }),
          schema("providers.<name>.cache_ttl", { values: ["30m"] }),
          schema("providers.<name>.temperature", { type: "number" }),
          schema("providers.solo.reasoning", { values: ["mid"] }),
        ],
        sources: { chat_models: ["anthropic:opus"], tools: [], characters: [], providers: [] },
      };
    });
    const lookup2 = daemonLookup(captured(daemon.env));
    const given = (entries: Record<string, string>): { given: ReadonlyMap<string, string> } => ({ given: new Map(Object.entries(entries)) });
    expect(await lookup2("providers", given({}))).toEqual([{ value: "openrouter", help: "openai" }, { value: "anthropic", help: "anthropic" }]);
    expect(await lookup2("credentials", given({ "<PROVIDER>": "OpenRouter" }))).toEqual([{ value: "work", help: "api_key · works" }, { value: "spare", help: "login · over_quota" }]);
    expect(await lookup2("credentials", given({ "<PROVIDER>": "nobody" }))).toEqual([]);
    expect(await lookup2("provider-presets", given({}))).toEqual([{ value: "gemini", help: "gemini" }]);
    expect(await lookup2("sdks", given({}))).toEqual([{ value: "openai" }, { value: "gemini" }]);
    expect(await lookup2("provider-settings", given({ "<PROVIDER>": "openrouter" }))).toEqual([{ value: "discover", help: "boolean" }, { value: "base-url", help: "string" }, { value: "cache-ttl", help: "string" }]);
    expect(await lookup2("provider-settings", given({ "<PROVIDER>": "local" }))).toEqual([{ value: "base-url", help: "string" }, { value: "model", help: "string" }, { value: "reasoning", help: "string" }, { value: "cache-ttl", help: "string" }, { value: "temperature", help: "number" }]);
    expect(await lookup2("provider-settings", given({ "<PROVIDER>": "solo" }))).toEqual([{ value: "reasoning", help: "string" }]);
    expect(await lookup2("provider-defaults", given({ "<PROVIDER>": "openrouter" }))).toEqual([{ value: "cache-ttl=5m", help: "string" }, { value: "cache-ttl=1h", help: "string" }]);
    expect(await lookup2("provider-defaults", given({ "<PROVIDER>": "local" }))).toEqual([
      { value: "model=anthropic:opus", help: "string" },
      { value: "reasoning=low", help: "string" },
      { value: "reasoning=high", help: "string" },
      { value: "cache-ttl=30m", help: "string" },
      { value: "temperature=", help: "number" },
    ]);
    expect(await lookup2("provider-defaults", given({ "<PROVIDER>": "solo" }))).toEqual([{ value: "reasoning=mid", help: "string" }]);
  });
});
