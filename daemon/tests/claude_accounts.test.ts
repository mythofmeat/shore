import { afterEach, expect, test } from "bun:test";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { loadConfig } from "../src/config/loader.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import {
  claudeAccountInUse,
  claudeAccountInUsePath,
  claudeLoginForCalls,
  claudeLogins,
  claudePlanLimitsReport,
  configureClaudePlanLimits,
  observeClaudeRateLimit,
  refreshClaudePlanLimits,
  useClaudeAccount,
  type ClaudePlanCheck,
} from "../src/ledger/plan_limits.ts";
import { claudeAccountsRoot } from "../src/llm/claude_accounts.ts";
import { runGeneration } from "../src/llm/generate.ts";
import { ClaudeAgentProvider } from "../src/llm/providers/claude_agent.ts";
import { createRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import type { WireMessage } from "../src/llm/types.ts";
import { startMockAnthropic, type AnthropicRequestRecord, type MockAnthropic } from "../src/testing/mock_anthropic.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterEach(() => {
  configureClaudePlanLimits();
});

async function signIn(home: string, folder: string, name: string): Promise<void> {
  const dir = join(claudeAccountsRoot(home), folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com` } }));
  await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: {
    accessToken: `token-${name}`, refreshToken: `refresh-${name}`, expiresAt: Date.now() + HOUR,
    scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "pro",
  } }));
}

function sessionLimitFor(refusing: readonly string[]) {
  return (request: AnthropicRequestRecord) => refusing.some((name) => request.headers["authorization"] === `Bearer token-${name}`)
    ? {
        status: 429,
        errorBody: { type: "error", error: { type: "rate_limit_error", message: "rate limited" } },
        headers: {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-representative-claim": "five_hour",
          "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + 3600),
        },
      }
    : { text: "Hello from another account." };
}

function tokensSeen(mock: MockAnthropic): string[] {
  return mock.requests.map((request) => request.headers["authorization"] ?? "");
}

function conversation(home: string, mock: MockAnthropic): (text: string) => Promise<string> {
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(home, "sessions.json"),
    runQuery: (params) => query({ ...params, options: { ...params.options, env: { ...params.options.env, HOME: home } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: home, data: home, cache: home, runtime: home },
    },
    providers: { claude_agent: provider },
    retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const history: WireMessage[] = [];
  return async (text) => {
    history.push({ role: "user", content: [{ type: "text", text }] });
    const { result } = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "claude-opus-5-5",
      messages: [...history], max_tokens: 256, reasoning_replay: "all",
      context: { character: "ada", workspace_dir: home, thinking_enabled: false, call_type: "message" },
    }, { providerKey: "claude_agent" }, deps, { signal: AbortSignal.timeout(30_000), sink: () => {} });
    history.push({ role: "assistant", content: [{ type: "text", text: result.content }] });
    return result.content;
  };
}

test("a reply the login in use refuses for its usage limit fails with the refusal, and later replies stay on that login", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  await signIn(home, "qwfp", "first");
  await signIn(home, "arst", "second");
  configureClaudePlanLimits({ home, cacheDir: home });
  const mock = await startMockAnthropic({ fallback: sessionLimitFor(["first"]) });
  try {
    const say = conversation(home, mock);
    for (const text of ["Hello?", "Still there?"]) {
      const failure = await say(text).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/usage limit reached: You.ve hit your /);
    }
    expect(tokensSeen(mock)).toEqual(["Bearer token-first", "Bearer token-first"]);
    expect(claudeAccountInUse().name).toBe("first@example.com");
  } finally {
    await mock.stop();
  }
}, 60_000);

test("a tool-using reply whose login hits its limit partway through fails there, after the rounds already done, without trying another login", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  await signIn(home, "qwfp", "first");
  await signIn(home, "arst", "second");
  configureClaudePlanLimits({ home, cacheDir: home });
  const toolResultsSent = (request: AnthropicRequestRecord): boolean => JSON.stringify(request.body.messages).includes("noted: groceries");
  const mock = await startMockAnthropic({
    fallback: (request) => {
      if (!toolResultsSent(request)) return { toolUses: [{ name: "note", input: { text: "groceries" } }], usage: { output_tokens: 40 } };
      return sessionLimitFor(["first"])(request);
    },
  });
  const ran: unknown[] = [];
  try {
    const provider = new ClaudeAgentProvider({
      bookPath: () => join(home, "sessions.json"),
      runQuery: (params) => query({ ...params, options: { ...params.options, env: { ...params.options.env, HOME: home } } }),
    });
    const failure = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "claude-opus-5-5",
      messages: [{ role: "user", content: [{ type: "text", text: "Note groceries, then tell me." }] }],
      max_tokens: 256, reasoning_replay: "all",
      tools: [{ name: "note", description: "Write a note.", input_schema: { type: "object", properties: { text: { type: "string" } } } }],
      context: { character: "ada", workspace_dir: home, thinking_enabled: false, call_type: "message" },
    }, { providerKey: "claude_agent" }, {
      config: {
        app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
        dirs: { config: home, data: home, cache: home, runtime: home },
      },
      providers: { claude_agent: provider },
      retry: { maxRetries: 0, backoffBaseMs: 0 },
    }, {
      signal: AbortSignal.timeout(30_000),
      sink: () => {},
      tools: {
        messages: [],
        runTool: (use) => {
          ran.push(use.input);
          return Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: "noted: groceries" });
        },
        recordTurn: () => {},
      },
    }).catch((e: unknown) => e);

    expect((failure as Error).message).toMatch(/usage limit reached: You.ve hit your /);
    expect(ran).toEqual([{ text: "groceries" }]);
    expect(tokensSeen(mock)).toEqual(["Bearer token-first", "Bearer token-first"]);
    expect(claudeAccountInUse().name).toBe("first@example.com");
  } finally {
    await mock.stop();
  }
}, 60_000);

test("calls stay on the login in use whatever its limits, move only when another is chosen, and logins added later are taken in", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  const now = Date.now();
  const reading = (used: number, resetsIn: number) => ({ percent_used: used, resets_at: new Date(now + resetsIn).toISOString() });
  const checks: Record<string, ClaudePlanCheck> = {
    "busy@example.com": { status: "ok", poll: { subscription_type: "pro", five_hour: reading(0.5, HOUR), seven_day: reading(0.6, 5 * DAY) } },
    "soon@example.com": { status: "ok", poll: { subscription_type: "pro", five_hour: reading(0, HOUR), seven_day: reading(0.1, 2 * DAY) } },
  };
  await signIn(home, "zzz", "busy");
  await signIn(home, "x1", "soon");
  await mkdir(join(claudeAccountsRoot(home), "gone"));
  configureClaudePlanLimits({
    home, cacheDir: home,
    fetch: (account) => Promise.resolve(checks[account.name] ?? { status: "logged_out" }),
  });
  await refreshClaudePlanLimits(0, now);
  expect(claudeLoginForCalls(now).name).toBe("busy@example.com");

  observeClaudeRateLimit({ status: "rejected", rateLimitType: "five_hour", utilization: 1 }, "busy@example.com", now);
  expect(claudeLoginForCalls(now).name).toBe("busy@example.com");
  expect(claudePlanLimitsReport(undefined, now)?.account).toBe("busy@example.com");
  expect(claudeLogins(now).map((login) => [login.account.name, login.state, login.in_use, login.login_command])).toEqual([
    ["busy@example.com", "limited", true, undefined],
    ["gone", "out", false, "shore provider auth login claude_agent gone"],
    ["soon@example.com", "ok", false, undefined],
  ]);

  useClaudeAccount("soon@example.com", "chosen by hand");
  expect(claudeLoginForCalls(now).name).toBe("soon@example.com");
  expect(claudePlanLimitsReport(undefined, now)?.account).toBe("soon@example.com");
  expect((await readFile(claudeAccountInUsePath(home), "utf8")).trim()).toBe("soon@example.com");

  await signIn(home, "new", "fresh");
  expect(claudeLoginForCalls(now + DAY).name).toBe("soon@example.com");
  expect(claudeLogins(now + DAY).map((login) => login.account.name)).toContain("fresh@example.com");
});

test("a reply on a login that isn't signed in yet fails, saying how to sign it in, without a call", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  await mkdir(dirname(claudeAccountInUsePath(home)), { recursive: true });
  await writeFile(claudeAccountInUsePath(home), "work\n");
  configureClaudePlanLimits({ home, cacheDir: home, settings: () => ({ provider: "claude_agent", logins: [{ name: "work" }] }) });
  const mock = await startMockAnthropic({ fallback: () => ({ text: "Hello." }) });
  try {
    const failure = await conversation(home, mock)("Hello?").catch((e: unknown) => e);
    expect((failure as Error).message).toBe('Claude login "work" is not signed in yet; sign it in with `shore provider auth login claude_agent work`');
    expect(tokensSeen(mock)).toEqual([]);
  } finally {
    await mock.stop();
  }
}, 60_000);

function atWeek(account: string, used: number): void {
  observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: used, resetsAt: Math.floor((Date.now() + DAY) / 1000) }, account);
}

test("the login in use keeps taking replies near the end of its week while another login has room", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  await signIn(home, "qwfp", "first");
  await signIn(home, "arst", "second");
  configureClaudePlanLimits({ home, cacheDir: home });
  atWeek("first@example.com", 0.99);
  atWeek("second@example.com", 0);
  const mock = await startMockAnthropic({ fallback: () => ({ text: "Still going." }) });
  try {
    expect(await conversation(home, mock)("Hello?")).toBe("Still going.");
    expect(tokensSeen(mock)).toEqual(["Bearer token-first"]);
  } finally {
    await mock.stop();
  }
}, 60_000);

test("a reply under way when another login is chosen finishes on its own login, with all its tool calls, and the next reply goes to the one chosen", async () => {
  const home = await mkdtemp(join(tmpdir(), "shore-accounts-"));
  await signIn(home, "qwfp", "first");
  await signIn(home, "arst", "second");
  configureClaudePlanLimits({ home, cacheDir: home });
  const results = (request: AnthropicRequestRecord): number => (JSON.stringify(request.body.messages).match(/noted: /g) ?? []).length;
  const mock = await startMockAnthropic({
    fallback: (request) => {
      if (request.headers["authorization"] === "Bearer token-second") return { text: "Hello from the second login." };
      return results(request) < 2
        ? { toolUses: [{ id: `toolu_round_${String(results(request))}`, name: "note", input: { text: `round ${String(results(request))}` } }] }
        : { text: "All noted." };
    },
  });
  const ran: unknown[] = [];
  try {
    const provider = new ClaudeAgentProvider({
      bookPath: () => join(home, "sessions.json"),
      runQuery: (params) => query({ ...params, options: { ...params.options, env: { ...params.options.env, HOME: home } } }),
    });
    const { result } = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "claude-opus-5-5",
      messages: [{ role: "user", content: [{ type: "text", text: "Note twice." }] }],
      max_tokens: 256, reasoning_replay: "all",
      tools: [{ name: "note", description: "Write a note.", input_schema: { type: "object", properties: { text: { type: "string" } } } }],
      context: { character: "ada", workspace_dir: home, thinking_enabled: false, call_type: "message" },
    }, { providerKey: "claude_agent" }, {
      config: {
        app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
        dirs: { config: home, data: home, cache: home, runtime: home },
      },
      providers: { claude_agent: provider },
      retry: { maxRetries: 0, backoffBaseMs: 0 },
    }, {
      signal: AbortSignal.timeout(30_000),
      sink: () => {},
      tools: {
        messages: [],
        runTool: (use) => {
          ran.push(use.input);
          useClaudeAccount("second@example.com", "chosen by hand");
          return Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: `noted: ${String(ran.length)}` });
        },
        recordTurn: () => {},
      },
    });

    expect(result.content).toBe("All noted.");
    expect(ran).toHaveLength(2);
    expect(new Set(tokensSeen(mock))).toEqual(new Set(["Bearer token-first"]));
    expect(await conversation(home, mock)("And now?")).toBe("Hello from the second login.");
    expect(tokensSeen(mock).at(-1)).toBe("Bearer token-second");
  } finally {
    await mock.stop();
  }
}, 60_000);

test("the budget report carries the Claude plan's limits when the conversation's model runs on the Claude subscription, and leaves them out for any other model", async () => {
  const root = await mkdtemp(join(tmpdir(), "shore-plan-report-"));
  const now = Date.now();
  const reading = (used: number, resetsIn: number) => ({ percent_used: used, resets_at: new Date(now + resetsIn).toISOString() });
  await signIn(root, "main", "ada");
  const reported: unknown[] = [];
  for (const model of ["claude_agent:claude-x", "openai:gpt-x"]) {
    const home = join(root, model.replace(":", "-"));
    await mkdir(join(home, "config", "characters", "ada", "workspace"), { recursive: true });
    await writeFile(join(home, "config", "characters", "ada", "workspace", "SOUL.md"), "Ada");
    await writeFile(join(home, "config", "config.toml"), [
      "[providers.claude_agent]", "[providers.openai]", 'api_key_env = "SHORE_TEST_PLAN_REPORT_KEY"',
      "[chat]", `model = "${model}"`, '[chat."claude_agent:claude-x"]', "max_output_tokens = 100", '[chat."openai:gpt-x"]', "max_output_tokens = 100", "",
    ].join("\n"));
    const config = loadConfig(join(home, "config", "config.toml"), {
      env: { SHORE_CONFIG_DIR: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_RUNTIME_DIR: join(home, "run") },
      onWarn: () => {},
    });
    const runtime = await createRuntime({ config, providers: {}, env: {} });
    const commands = buildCommandPathDeps({
      runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(),
      router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env: {},
    });
    try {
      configureClaudePlanLimits({
        home: root, cacheDir: root,
        fetch: () => Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: reading(0.5, HOUR), seven_day: reading(0.6, 5 * DAY) } }),
      });
      await refreshClaudePlanLimits(0, now);
      const reply = await dispatchCommand(commands, { name: "usage", args: { budget: true } }, {
        session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: null },
        rid: "usage",
        kind: "command",
      });
      if (reply.type !== "command_output") throw new Error(`usage answered ${reply.type}`);
      const report = reply.data as { mode: string; claude_plan_limits?: { windows: { window: string; percent_used: number }[] } };
      reported.push([report.mode, report.claude_plan_limits?.windows.map((limit) => [limit.window, limit.percent_used])]);
    } finally {
      await runtime.autonomy.shutdown();
      await runtime.shutdown();
    }
  }
  expect(reported).toEqual([["budget", [["five_hour", 0.5], ["seven_day", 0.6]]], ["budget", undefined]]);
});
