import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { BudgetBlocked, generate, generateWithCredentialFallback, generateViaStream, resolveModelForRequest, runGeneration, withResolvedCredential, type GenerateDeps, type GenerationOptions } from "../src/llm/generate.ts";
import { defaultAppConfig, newUsageBudget } from "../src/config/app.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { Ledger } from "../src/ledger/store.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { openLedger, rowsIn } from "./support/ledger_fixture.ts";
import type { GenerateResponse, ProviderOptions, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { budgetStopIn, describeLlmError, toLlmError, type LlmError } from "../src/llm/errors.ts";
import type { FallbackEvent } from "../src/llm/fallback.ts";
import { ClaudeAgentProvider } from "../src/llm/providers/claude_agent.ts";
import { GeminiProvider } from "../src/llm/providers/gemini.ts";
import { fakeAgent } from "../src/testing/fake_agent_query.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { testTmp } from "./support/tmp.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { GOOGLE_REJECTS_KEY } from "./support/google.ts";
import { until } from "./support/until.ts";
import { MissingApiKey } from "../src/llm/request.ts";
import { isAbortError } from "../src/llm/abort.ts";
import { configureSecretStore, SecretStore, secretStorePath } from "../src/llm/secret_store.ts";
import { claudeLogins, configureClaudePlanLimits, useClaudeAccount } from "../src/ledger/plan_limits.ts";
import { claudeAccountsRoot } from "../src/llm/claude_accounts.ts";
import { configureCredentialStanding, credentialStanding } from "../src/llm/credential_standing.ts";
import { countImageBlocks } from "../src/llm/image_support.ts";
import { readRefusedThinkingLevels } from "../src/llm/thinking_levels.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";

afterEach(() => {
  closeLedgers();
});

const ACCOUNTING_ROOT = mkdtempSync(join(tmpdir(), "shore-llm-generate-"));
afterAll(() => rmSync(ACCOUNTING_ROOT, { recursive: true, force: true }));

const PRIMARY = "SHORE_GEN_TEST_PRIMARY";
const SPARE = "SHORE_GEN_TEST_SPARE";

function catalog() {
  const models = emptyCatalog();
  models.chat.set("chat.anthropic.sonnet", {
    name: "sonnet",
    qualifiedName: "chat.anthropic.sonnet",
    category: "chat",
    providerKey: "anthropic",
    sdk: "anthropic",
    modelId: "claude-sonnet",
    apiKeyEnv: PRIMARY,
  } as never);
  return models;
}

function config(twoKeys = true): LoadedConfig {
  const providers = twoKeys
    ? ProviderRegistry.fromSection({
        anthropic: {
          keys: [
            { name: "primary", api_key_env: PRIMARY, warn_on_fallback: true },
            { name: "spare", api_key_env: SPARE },
          ],
        },
      })
    : ProviderRegistry.empty();

  return {
    app: defaultAppConfig(),
    models: catalog(),
    providers,
    dirs: {
      config: ACCOUNTING_ROOT,
      data: ACCOUNTING_ROOT,
      cache: ACCOUNTING_ROOT,
      runtime: ACCOUNTING_ROOT,
    },
    rawTable: undefined,
  };
}

function request(over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "anthropic",
    model: "claude-sonnet",
    api_key: "seed",
    provider_key: "anthropic",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    max_tokens: 1024,
    reasoning_replay: "off",
    ...over,
  } as SidecarRequest;
}

function ok(model = "claude-sonnet"): GenerateResponse {
  return {
    content: "hello",
    content_blocks: [{ type: "text", text: "hello" }],
    finish_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 5, time_to_first_token_ms: 2 },
    model,
  };
}

function recordingProvider(
  keys: string[],
  behaviour: (attempt: number) => GenerateResponse | LlmError = () => ok(),
): SidecarProvider {
  let attempt = 0;
  return {
    generate: async (req) => {
      keys.push(req.api_key);
      const result = behaviour(attempt++) as GenerateResponse & { kind?: string };
      if (result.kind !== undefined) throw result;
      return result;
    },
    stream: async function* (req) {
      keys.push(req.api_key);
      const result = behaviour(attempt++) as GenerateResponse & { kind?: string };
      if (result.kind !== undefined) throw result;
      yield { type: "start", model: result.model };
      yield { ...result, type: "done" };
    },
  };
}

function deps(provider: SidecarProvider, over: Partial<GenerateDeps> = {}): GenerateDeps {
  return {
    providers: { anthropic: provider },
    config: config(),
    env: { [PRIMARY]: "primary-secret", [SPARE]: "spare-secret" },
    sleep: async () => {},
    ...over,
  };
}

function unauthorized(): LlmError {
  return { kind: "http_status", status: 401, body: "unauthorized" };
}

describe("shared generation contract", () => {

  for (const effect of ["text", "tool", "image"] as const) {
    test(`does not replay or rotate credentials after a ${effect} effect`, async () => {
      let attempts = 0;
      const provider = recordingProvider([]);
      let effectSink: (message: import("../src/protocol/server.ts").ServerMessage) => void = () => {};
      provider.stream = async function* () {
        attempts += 1;
        if (effect === "text") yield { type: "text", text: "visible" };
        else if (effect === "tool") yield { type: "tool_use", id: "tool-1", name: "write", input: {} };
        else effectSink({ type: "send_image" } as never);
        throw unauthorized();
      };
      expect(await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(provider), {
        tools: (_request, sink) => { effectSink = sink; return undefined; },
      }))).toEqual(unauthorized());
      expect(attempts).toBe(1);
    });
  }

  for (const withTools of [false, true]) {
    test(`a Gemini key Google says is not valid hands the ${withTools ? "tool loop" : "reply"} to the provider's next key`, async () => {
      const keysSeen: string[] = [];
      const reply = {
        candidates: [{ content: { role: "model", parts: [{ text: "hello" }] }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      };
      const google = Bun.serve({
        port: 0,
        fetch: (incoming) => {
          const key = incoming.headers.get("x-goog-api-key") ?? "";
          keysSeen.push(key);
          const body = key === "rejected-secret" ? JSON.stringify(GOOGLE_REJECTS_KEY) : `data: ${JSON.stringify(reply)}\r\n\r\n`;
          return new Response(body, { status: key === "rejected-secret" ? 400 : 200, headers: { "content-type": "text/event-stream" } });
        },
      });
      const phase: ToolPhase = { messages: [], runTool: () => Promise.reject(new Error("no tool was asked for")), recordTurn: () => {} };
      try {
        const { result, fallbacks } = await runGeneration(
          request({
            sdk: "gemini", model: "gemini-test", provider_key: "gemini", base_url: `http://127.0.0.1:${String(google.port)}`,
            ...(withTools ? { tools: [{ name: "look", description: "look around", input_schema: { type: "object", properties: {} } }] } : {}),
          }),
          { providerKey: "gemini" },
          deps(new GeminiProvider(), {
            providers: { gemini: new GeminiProvider() },
            config: {
              ...config(false),
              providers: ProviderRegistry.fromSection({
                gemini: { keys: [{ name: "first", api_key_env: PRIMARY }, { name: "second", api_key_env: SPARE }] },
              }),
            },
            env: { [PRIMARY]: "rejected-secret", [SPARE]: "working-secret" },
          }),
          withTools ? { tools: phase } : {},
        );
        expect(keysSeen).toEqual(["rejected-secret", "working-secret"]);
        expect(result.content).toBe("hello");
        expect(fallbacks.map((f) => [f.from.name, f.to?.name, f.kind, f.status])).toEqual([["first", "second", "invalid_key", 400]]);
      } finally {
        void google.stop(true);
      }
    });
  }

  test("a thinking level Google says the model doesn't take fails the call as Google said, and is remembered against that model", async () => {
    const cache = testTmp(`refused-level-${String(Date.now())}`);
    const refusal = { error: { code: 400, message: "Thinking level XHIGH is not supported for this model. Please retry with other thinking level.", status: "INVALID_ARGUMENT" } };
    const google = Bun.serve({
      port: 0,
      fetch: () => new Response(JSON.stringify(refusal), { status: 400, headers: { "content-type": "application/json" } }),
    });
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const failure = await rejectionOf(runGeneration(
        request({
          sdk: "gemini", model: "gemini-4-carbon", provider_key: "gemini", base_url: `http://127.0.0.1:${String(google.port)}`,
          provider_options: { reasoning_effort: "xhigh" },
        }),
        { providerKey: "gemini" },
        deps(new GeminiProvider(), {
          providers: { gemini: new GeminiProvider() },
          config: {
            ...config(false),
            dirs: { ...config(false).dirs, cache },
            providers: ProviderRegistry.fromSection({ gemini: { keys: [{ name: "only", api_key_env: PRIMARY }] } }),
          },
        }),
      ));
      expect(String(failure)).toContain("Thinking level XHIGH is not supported for this model");
      expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({ "gemini-4-carbon": ["xhigh"] });
    } finally {
      warned.mockRestore();
      void google.stop(true);
    }
  });

  test("an already cancelled call never reaches the provider", async () => {
    const keys: string[] = [];
    const controller = new AbortController();
    controller.abort();
    expect(await outcomeOf(generate(request(), deps(recordingProvider(keys)), controller.signal))).toThrow();
    expect(keys).toEqual([]);
  });

  test("a call on an sdk Shore has no provider for is refused, naming the sdk", async () => {
    expect(await outcomeOf(generate(request({ sdk: "openai" }), deps(recordingProvider([]))))).toThrow("unsupported sdk: openai");
  });

  test("a call that comes without a context is booked as a message from no known character, thinking when its options give it an effort or a budget", async () => {
    const cases: [ProviderOptions | undefined, boolean][] = [
      [undefined, false],
      [{}, false],
      [{ reasoning_effort: "high" }, true],
      [{ reasoning_budget_tokens: 2048 }, true],
      [{ reasoning_effort: "high", thinking_enabled: false }, false],
    ];
    for (const [options, thinking] of cases) {
      const sent = request(options === undefined ? {} : { provider_options: options });
      await runGeneration(sent, { providerKey: "anthropic" }, deps(recordingProvider([])));
      expect(sent.context, JSON.stringify(options)).toMatchObject({ character: "unknown", call_type: "message", thinking_enabled: thinking });
    }
  });
});

function freshLedger(): string {
  const path = join(mkdtempSync(testTmp("shore-gen-ledger-")), "ledger.db");
  Ledger.create(path).close();
  return path;
}

describe("the budget gate", () => {

  function overspentLedger(): string {
    const path = freshLedger();
    const db = openLedger(path);
    db.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
       VALUES (?1, 'ada', 'anthropic', 'primary', 'claude-sonnet', 'message',
         10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`,
    ).run(new Date().toISOString());
    db.close();
    return path;
  }

  test("a call that carries no budgets of its own is held to the config's, and one that is already blown is refused before the provider", async () => {
    const path = overspentLedger();
    const keys: string[] = [];
    const req = request({ context: { ledger: path, character: "ada", call_type: "message", thinking_enabled: false } });
    const budgeted = { ...config(), app: { ...defaultAppConfig(), budgets: [{ ...newUsageBudget(), name: "tiny", period: "month" as const, cost_usd: 1, limit_action: "block" as const }] } };

    expect(await rejectionOf(generate(req, deps(recordingProvider(keys), { config: budgeted })))).toBeInstanceOf(BudgetBlocked);
    expect(keys).toEqual([]);
    expect(rowsIn(path).length).toBe(1);
  });

  test("a budget that is already blown refuses the call before the provider", async () => {
    const path = overspentLedger();
    const keys: string[] = [];

    const req = request({
      context: {
        ledger: path,
        character: "ada",
        call_type: "message",
        thinking_enabled: false,
        usage: {
          budgets: [{ name: "tiny", period: "month", cost_usd: 1.0, limit_action: "block" }],
        },
      },
    } as never);

    expect(await rejectionOf(generate(req, deps(recordingProvider(keys))))).toBeInstanceOf(BudgetBlocked);

    expect(keys).toEqual([]);
    expect(rowsIn(path).length).toBe(1);
  });
});

const LOOK = { name: "look", description: "look around", input_schema: { type: "object", properties: {} } };
const BUSY: LlmError = { kind: "http_status", status: 503, body: "busy" };

function lookingPhase(): ToolPhase {
  return { messages: [], runTool: (use) => Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: "a tree" }), recordTurn: () => {} };
}

function lookingProvider(calls: SidecarRequest[], failing = 0, during: () => void = () => {}): SidecarProvider {
  const used = ok().usage;
  const timing = ok().timing;
  return {
    generate: () => Promise.resolve(ok()),
    stream: async function* (req) {
      calls.push(req);
      if (calls.length <= failing) throw BUSY;
      yield { type: "start", model: "claude-sonnet" };
      if (req.messages.some((m) => m.content.some((b) => b.type === "tool_result"))) {
        yield { type: "text", text: "a tree it is" };
        yield { type: "done", content: "a tree it is", finish_reason: "end_turn", usage: used, timing };
        return;
      }
      during();
      yield { type: "tool_use", id: "t1", name: "look", input: {} };
      yield { type: "done", content: "", finish_reason: "tool_use", usage: used, timing };
    },
  };
}

function sleepless(provider: SidecarProvider, retry: GenerateDeps["retry"]): GenerateDeps {
  return { providers: { anthropic: provider }, config: config(), env: { [PRIMARY]: "primary-secret", [SPARE]: "spare-secret" }, ...(retry === undefined ? {} : { retry }) };
}

describe("which key and model a request resolves to", () => {
  test("a configured key is read from its variable, the request's own key stands in when none is set, and with neither the call names what to set", () => {
    expect(withResolvedCredential(request({ api_key: "seed" }), config(), { [SPARE]: "spare-secret" }).api_key).toBe("spare-secret");
    expect(withResolvedCredential(request({ api_key: "seed" }), config(), {}).api_key).toBe("seed");
    const missing = (cfg: LoadedConfig): string => {
      try {
        withResolvedCredential(request({ api_key: "" }), cfg, {});
      } catch (error) {
        return error instanceof MissingApiKey ? error.variable : String(error);
      }
      return "resolved";
    };
    expect(missing(config())).toBe(PRIMARY);
    expect(missing(config(false))).toBe("ANTHROPIC_API_KEY");
    expect(missing({ ...config(false), providers: ProviderRegistry.fromSection({ anthropic: { enabled: false, keys: [{ name: "primary", api_key_env: PRIMARY }] } }) })).toBe("Provider 'anthropic' has no enabled keys");
  });

  test("with every key of a provider turned off no call is made, though the environment has its default variable and the request a key", async () => {
    const off = { ...config(false), providers: ProviderRegistry.fromSection({ anthropic: { keys: [{ name: "primary", api_key_env: PRIMARY, enabled: false }] } }) };
    const env = { [PRIMARY]: "primary-secret", ANTHROPIC_API_KEY: "default-secret" };
    const keys: string[] = [];
    const failure = await rejectionOf(runGeneration(request(), { providerKey: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" }, deps(recordingProvider(keys), { config: off, env })));
    expect([describeLlmError(failure as LlmError), keys]).toEqual(["Provider 'anthropic' has no enabled keys. Enable or add one in Settings › Providers.", []]);
    expect(() => withResolvedCredential(request(), off, env)).toThrow("Provider 'anthropic' has no enabled keys. Enable or add one in Settings › Providers.");
  });

  test("a keyless sdk never carries a key", () => {
    expect(withResolvedCredential(request({ sdk: "claude_agent", api_key: "seed" }), config(), {}).api_key).toBe("");
  });

  test("a request on agy needs no key under any provider name, so none is looked for and none is missing", async () => {
    const google = request({ sdk: "agy", provider_key: "google", model: "gemini-4-hydrogen", api_key: "" });
    expect(withResolvedCredential(google, config(false), {}).api_key).toBe("");
    expect(withResolvedCredential({ ...google, provider_key: "anthropic" }, config(), { [PRIMARY]: "primary-secret" }).api_key).toBe("");
    const sent: [string, string | undefined][] = [];
    const agy: SidecarProvider = {
      generate: () => Promise.resolve(ok("gemini-4-hydrogen")),
      stream: async function* (req) {
        sent.push([req.api_key, req.context?.api_key_name]);
        yield { type: "start", model: req.model };
        yield { ...ok("gemini-4-hydrogen"), type: "done" };
      },
    };
    await runGeneration(google, { providerKey: "google" }, deps(agy, { providers: { agy }, config: config(false), env: {} }));
    await runGeneration({ ...google, provider_key: "anthropic" }, { providerKey: "anthropic", apiKeyEnv: PRIMARY }, deps(agy, { providers: { agy }, env: { [PRIMARY]: "primary-secret" } }));
    expect(sent).toEqual([["", "none"], ["", "none"]]);
  });

  test("a model is found by its id, its sdk and, when the request names one, its provider", () => {
    const models = emptyCatalog();
    const add = (qualifiedName: string, sdk: string, providerKey: string, modelId: string) =>
      models.chat.set(qualifiedName, { name: qualifiedName, qualifiedName, category: "chat", providerKey, sdk, modelId } as never);
    add("chat.other.sonnet", "anthropic", "other", "claude-sonnet");
    add("chat.anthropic.haiku", "anthropic", "anthropic", "claude-haiku");
    add("chat.openai.sonnet", "openai", "anthropic", "claude-sonnet");
    add("chat.anthropic.sonnet", "anthropic", "anthropic", "claude-sonnet");
    const found = (req: SidecarRequest) => resolveModelForRequest({ ...config(), models }, req)?.qualifiedName;
    const unkeyed = request();
    delete unkeyed.provider_key;
    expect(found(request())).toBe("chat.anthropic.sonnet");
    expect(found(unkeyed)).toBe("chat.other.sonnet");
    expect(found(request({ model: "claude-opus" }))).toBeUndefined();
  });

  test("a model the catalog doesn't know is called with the request's own key, and one it knows with the configured key", async () => {
    const keys: string[] = [];
    await generate(request({ model: "claude-unlisted", api_key: "direct-key" }), deps(recordingProvider(keys)));
    await generate(request({ api_key: "direct-key" }), deps(recordingProvider(keys)));
    await generate(request({ model: "claude-unlisted", api_key: "" }), deps(recordingProvider(keys)));
    expect(keys).toEqual(["direct-key", "primary-secret", "primary-secret"]);
  });

  test("a reply that names no model is credited to the model asked for", async () => {
    const outcome = await generate(request(), deps(recordingProvider([], () => ok(""))));
    expect(outcome.response.model).toBe("claude-sonnet");
    const named = await generateWithCredentialFallback(request(), { providerKey: "anthropic" }, deps(recordingProvider([], () => ok("claude-sonnet-20260101"))));
    expect(named.response.model).toBe("claude-sonnet-20260101");
  });

  test("why the model refused comes with the reply, and a reply that wasn't refused has nothing of the kind", async () => {
    const why = { type: "refusal", category: "cyber", explanation: "It could enable cyber harm." };
    const response = async (reply: GenerateResponse) => (await generateViaStream(request(), { providerKey: "anthropic" }, deps(recordingProvider([], () => reply)))).response;
    expect(await response({ ...ok(), finish_reason: "refusal", stop_details: why })).toMatchObject({ finish_reason: "refusal", stop_details: why });
    expect(await response(ok())).not.toHaveProperty("stop_details");
    const { result } = await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([], () => ok())));
    expect(result).not.toHaveProperty("stop_details");
  });

  test("a call through the credential fallback that is already cancelled never reaches the provider", async () => {
    const keys: string[] = [];
    const controller = new AbortController();
    controller.abort();
    expect(isAbortError(await rejectionOf(generateWithCredentialFallback(request(), { providerKey: "anthropic" }, deps(recordingProvider(keys)), controller.signal)))).toBe(true);
    expect(keys).toEqual([]);
  });
});

describe("keys that aren't environment variables", () => {
  afterEach(() => {
    configureSecretStore(undefined);
    configureClaudePlanLimits();
  });

  test("a key saved on the daemon is read from the store, and a provider without auth is sent no key at all", async () => {
    const dir = mkdtempSync(testTmp("shore-gen-secrets-"));
    configureSecretStore(dir);
    new SecretStore(secretStorePath(dir)).set("anthropic", "saved", "stored-secret");
    const keys: string[] = [];
    const providers = ProviderRegistry.fromSection({ anthropic: { keys: [{ name: "saved" }] }, local: { no_auth: true } });
    await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider(keys), { config: { ...config(), providers } }));
    await runGeneration(request({ provider_key: "local" }), { providerKey: "local" }, deps(recordingProvider(keys), { config: { ...config(), providers } }));
    expect(keys).toEqual(["stored-secret", ""]);
  });

  function signedIn(...names: string[]): string {
    const home = mkdtempSync(testTmp("shore-gen-claude-"));
    for (const name of names) {
      const dir = join(claudeAccountsRoot(home), name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com` } }));
      writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `token-${name}`, refreshToken: `refresh-${name}`, expiresAt: Date.now() + 3_600_000, scopes: ["user:inference"], subscriptionType: "pro" } }));
    }
    return home;
  }

  test("a background Claude call reads its login's plan limits before it is made", async () => {
    const home = signedIn("first");
    const order: string[] = [];
    configureClaudePlanLimits({ home, cacheDir: home, fetch: () => {
      order.push("plan limits read");
      return Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: null, seven_day: null } });
    } });
    const provider = recordingProvider([]);
    const stream = provider.stream.bind(provider);
    provider.stream = (req, signal) => {
      order.push("model called");
      return stream(req, signal);
    };
    await runGeneration(request({ sdk: "claude_agent", provider_key: "claude_agent", model: "claude-opus", context: { character: "ada", call_type: "wake", thinking_enabled: false } }), { providerKey: "claude_agent" }, deps(provider, { providers: { claude_agent: provider } }));
    expect(order).toEqual(["plan limits read", "model called"]);
  });

  test("Claude calls go to the login in use alone, without the request's key, and one it refuses isn't passed to another login", async () => {
    const home = signedIn("first", "second");
    configureClaudePlanLimits({ home, cacheDir: home });
    const seen: Array<[string, string | undefined]> = [];
    let refusing = false;
    const provider: SidecarProvider = {
      generate: () => Promise.resolve(ok()),
      stream: async function* (req) {
        seen.push([req.api_key, req.context?.api_key_name]);
        if (refusing) throw unauthorized();
        yield { type: "start", model: "claude-opus" };
        yield { ...ok("claude-opus"), type: "done" };
      },
    };
    const call = () => runGeneration(request({ sdk: "claude_agent", provider_key: "claude_agent", model: "claude-opus", api_key: "seed" }), { providerKey: "claude_agent" }, deps(provider, { providers: { claude_agent: provider } }));
    expect((await call()).fallbacks).toEqual([]);
    useClaudeAccount("second@example.com", "chosen by hand");
    expect((await call()).fallbacks).toEqual([]);
    refusing = true;
    expect(await rejectionOf(call())).toEqual(unauthorized());
    expect(seen).toEqual([["", "first@example.com"], ["", "second@example.com"], ["", "second@example.com"]]);
  });

  test("a Claude login stays the one in use, and takes the next message too, when Claude turns a reply down for its limit, for a payment or for a sign-in no longer valid, and only the last lists it as signed out, with the command that signs it in again", async () => {
    const turnedDown = async (apiError: string): Promise<unknown[]> => {
      const home = signedIn("first", "second");
      configureClaudePlanLimits({ home, cacheDir: home });
      const agent = fakeAgent([{ rounds: [{ blocks: [], apiError }] }, { rounds: [{ blocks: [{ kind: "text", text: "Hello again." }] }] }]);
      const claude = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => join(home, "sessions.json") });
      const call = () => runGeneration(request({ sdk: "claude_agent", provider_key: "claude_agent", model: "claude-opus" }), { providerKey: "claude_agent" }, deps(claude, { providers: { claude_agent: claude } }));
      const refused = describeLlmError(toLlmError(await rejectionOf(call())));
      const listed = claudeLogins().map((login) => [login.account.name, login.in_use, login.signed_out, login.login_command]);
      const next = await call();
      return [refused, listed, next.result.content, agent.calls.map(({ options }) => basename(options.env?.["CLAUDE_CONFIG_DIR"] ?? ""))];
    };
    const second = ["second@example.com", false, false, undefined];
    const inUse = ["first@example.com", true, false, undefined];
    expect(await turnedDown("rate_limit")).toEqual(["HTTP 429: usage limit reached", [inUse, second], "Hello again.", ["first", "first"]]);
    expect(await turnedDown("billing_error")).toEqual(["HTTP 402: payment required", [inUse, second], "Hello again.", ["first", "first"]]);
    expect(await turnedDown("authentication_failed")).toEqual([
      "HTTP 401: authentication failed", [["first@example.com", true, true, "shore provider auth login claude_agent first@example.com"], second], "Hello again.", ["first", "first"],
    ]);
  });
});

describe("how each key is standing", () => {
  afterEach(() => {
    configureCredentialStanding(undefined);
  });

  test("a configured key that answers is marked as working, and one refused as invalid is marked so", async () => {
    configureCredentialStanding(undefined);
    await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([], (attempt) => attempt === 0 ? unauthorized() : ok())));
    expect(credentialStanding("anthropic", "primary")?.standing).toBe("invalid");
    expect(credentialStanding("anthropic", "spare")?.standing).toBe("works");
  });

  test("a key whose quota or credit is used up, or that is over its own rate limit, hands the same call to the next key at once, and only the first two mark it as over quota, also after a restart", async () => {
    const outcomes: unknown[] = [];
    for (const [status, body] of [[429, '{"error":{"code":"insufficient_quota"}}'], [402, "payment required"], [429, '{"error":{"type":"account_rate_limit"}}']] as const) {
      const dir = mkdtempSync(testTmp("shore-gen-standing-"));
      configureCredentialStanding(dir);
      const keys: string[] = [];
      const { result } = await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider(keys, (attempt) => attempt === 0 ? { kind: "http_status", status, body } : ok())));
      const standings = () => ["primary", "spare"].map((name) => credentialStanding("anthropic", name)?.standing);
      const before = standings();
      configureCredentialStanding(dir);
      outcomes.push([result.content, keys, before, standings()]);
    }
    const moved = ["hello", ["primary-secret", "spare-secret"]];
    expect(outcomes).toEqual([
      [...moved, ["over_quota", "works"], ["over_quota", "works"]],
      [...moved, ["over_quota", "works"], ["over_quota", "works"]],
      [...moved, [undefined, "works"], [undefined, "works"]],
    ]);
  });

  test("a refusal of the request's own key is reported as a fallback from that key, with no key to move to and no warning asked for", async () => {
    const seen: FallbackEvent[] = [];
    expect(await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([], () => unauthorized())), {
      useRequestKey: true,
      onFallback: (event) => seen.push(event),
    }))).toEqual(unauthorized());
    expect(seen).toStrictEqual([{ from: { name: "request", env: "", warn_on_fallback: false }, kind: "invalid_key", status: 401, reason: "HTTP 401" }]);
  });

  test("a key that isn't the provider's own, or no key at all, gets no standing", async () => {
    configureCredentialStanding(undefined);
    await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([]), { config: config(false), env: { ANTHROPIC_API_KEY: "default-secret" } }));
    await runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([])), { useRequestKey: true });
    const providers = ProviderRegistry.fromSection({ local: { no_auth: true } });
    await runGeneration(request({ provider_key: "local" }), { providerKey: "local" }, deps(recordingProvider([]), { config: { ...config(), providers } }));
    expect([credentialStanding("anthropic", "default"), credentialStanding("anthropic", "request"), credentialStanding("local", "none")]).toEqual([undefined, undefined, undefined]);
  });
});

describe("cancelling and retrying", () => {
  test("a call cancelled before it starts says so, even when the provider has no key to try", async () => {
    const controller = new AbortController();
    controller.abort();
    const providers = ProviderRegistry.fromSection({ anthropic: { enabled: false, keys: [{ name: "primary", api_key_env: PRIMARY }] } });
    const refused = await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider([]), { config: { ...config(), providers } }), { signal: controller.signal }));
    expect(isAbortError(refused)).toBe(true);
  });

  test("a call cancelled while its first key is refused doesn't go on to the next key", async () => {
    const keys: string[] = [];
    const controller = new AbortController();
    const refused = await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(recordingProvider(keys, () => {
      controller.abort();
      return unauthorized();
    })), { signal: controller.signal }));
    expect(keys).toEqual(["primary-secret"]);
    expect(isAbortError(refused)).toBe(true);
  });

  test("a call cancelled as it fails is not retried, and a retry is announced with its attempt", async () => {
    const controller = new AbortController();
    const retries: number[] = [];
    let calls = 0;
    const flaky = recordingProvider([], () => {
      calls += 1;
      return calls === 1 ? BUSY : ok();
    });
    await runGeneration(request(), { providerKey: "anthropic" }, deps(flaky), { onRetry: (_error, attempt) => retries.push(attempt) });
    expect([calls, retries]).toEqual([2, [0]]);
    calls = 0;
    const cancelled = recordingProvider([], () => {
      calls += 1;
      controller.abort();
      return BUSY;
    });
    expect(await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(cancelled), { signal: controller.signal, onRetry: (_error, attempt) => retries.push(attempt) }))).toEqual(BUSY);
    expect([calls, retries]).toEqual([1, [0]]);
  });

  test("a model call in a tool loop that fails before saying anything is retried after the configured wait, and the retry is announced", async () => {
    const calls: SidecarRequest[] = [];
    const retries: number[] = [];
    let finished = false;
    const run = runGeneration(request({ tools: [LOOK] }), { providerKey: "anthropic" }, sleepless(lookingProvider(calls, 1), { maxRetries: 1, backoffBaseMs: 1 }), {
      tools: lookingPhase(),
      onRetry: (_error, attempt) => retries.push(attempt),
    }).finally(() => { finished = true; });
    await until(() => finished, "the retried tool loop finishing", 2000);
    expect((await run).result.content).toBe("a tree it is");
    expect(calls).toHaveLength(3);
    expect(retries).toEqual([0]);
  });

  test("a tool loop's model calls are retried inside the loop only, not again from the top", async () => {
    const calls: SidecarRequest[] = [];
    const refused = await rejectionOf(runGeneration(request({ tools: [LOOK] }), { providerKey: "anthropic" }, deps(lookingProvider(calls, Number.POSITIVE_INFINITY), { retry: { maxRetries: 1, backoffBaseMs: 0 } }), { tools: lookingPhase() }));
    expect(refused).toEqual(BUSY);
    expect(calls).toHaveLength(2);
  });

  test("a failure while setting up the call's tools is retried like any failure before the model has said anything", async () => {
    let setups = 0;
    const { result } = await runGeneration(request({ tools: [LOOK] }), { providerKey: "anthropic" }, deps(lookingProvider([])), {
      tools: () => {
        setups += 1;
        if (setups === 1) throw BUSY;
        return lookingPhase();
      },
    });
    expect(setups).toBe(2);
    expect(result.content).toBe("a tree it is");
  });

  test("a request with tools and nothing to run them is refused, before anything is booked when no executor was given at all", async () => {
    const path = freshLedger();
    const context = { ledger: path, character: "ada", call_type: "message", thinking_enabled: false };
    const message = async (tools: GenerationOptions["tools"]): Promise<string> =>
      String((await rejectionOf(runGeneration(request({ tools: [LOOK], context: { ...context } }), { providerKey: "anthropic" }, deps(lookingProvider([])), tools === undefined ? {} : { tools }))));
    expect(await message(undefined)).toBe("Error: Tool-capable generation requires a tool executor");
    const db = openLedger(path, { readonly: true });
    const booked = db.query("SELECT COUNT(*) AS n FROM call_attempts").get() as { n: number };
    db.close();
    expect(booked.n).toBe(0);
    expect(await message(() => undefined)).toBe("Error: Tool-capable generation requires a tool executor");
  });

  test("a tool result shown to the user ends any replay or key rotation", async () => {
    let attempts = 0;
    const provider = recordingProvider([]);
    let effectSink: (message: import("../src/protocol/server.ts").ServerMessage) => void = () => {};
    provider.stream = async function* () {
      attempts += 1;
      effectSink({ type: "tool_result" } as never);
      if (attempts > 1) yield { type: "start", model: "claude-sonnet" };
      throw unauthorized();
    };
    expect(await rejectionOf(runGeneration(request(), { providerKey: "anthropic" }, deps(provider), {
      tools: (_request, sink) => { effectSink = sink; return undefined; },
    }))).toEqual(unauthorized());
    expect(attempts).toBe(1);
  });
});

describe("what the call sends and books", () => {
  test("a model the request says takes no images is sent none", async () => {
    const seen: SidecarRequest[] = [];
    const provider = recordingProvider([]);
    const stream = provider.stream.bind(provider);
    provider.stream = (req, signal) => {
      seen.push(req);
      return stream(req, signal);
    };
    const picture = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "AAAA" } };
    const warnings: string[] = [];
    await runGeneration(request({ supports_images: false, messages: [{ role: "user", content: [picture, { type: "text", text: "look" }] }] }), { providerKey: "anthropic" }, deps(provider), {
      sink: (message) => { if (message.type === "provider_warning") warnings.push(message.message); },
    });
    expect(countImageBlocks(required(seen[0]).messages)).toBe(0);
    expect(warnings).toHaveLength(1);
  });

  test("a tool loop books each model call as its own attempt", async () => {
    const path = freshLedger();
    await runGeneration(request({ tools: [LOOK], context: { ledger: path, character: "ada", call_type: "message", thinking_enabled: false } }), { providerKey: "anthropic" }, deps(lookingProvider([])), { tools: lookingPhase() });
    const db = openLedger(path, { readonly: true });
    const attempts = db.query("SELECT call_type FROM call_attempts ORDER BY rowid").all() as Array<{ call_type: string }>;
    db.close();
    expect(attempts.map((a) => a.call_type)).toEqual(["message", "tool_loop"]);
  });

  test("a tool loop whose spending crosses a budget is stopped before its next model call", async () => {
    const path = freshLedger();
    const calls: SidecarRequest[] = [];
    const overspend = () => {
      const db = openLedger(path);
      db.query(
        `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
         VALUES (?1, 'ada', 'anthropic', 'primary', 'claude-sonnet', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`,
      ).run(new Date().toISOString());
      db.close();
    };
    const req = request({
      tools: [LOOK],
      context: { ledger: path, character: "ada", call_type: "message", thinking_enabled: false, usage: { budgets: [{ name: "tiny", period: "month", cost_usd: 1.0, limit_action: "block" }] } },
    } as never);
    const refused = await rejectionOf(runGeneration(req, { providerKey: "anthropic" }, deps(lookingProvider(calls, 0, overspend)), { tools: lookingPhase() }));
    expect(refused).toBeInstanceOf(BudgetBlocked);
    expect((refused as BudgetBlocked).scope).toBe("budget");
    expect(budgetStopIn(refused)).toMatchObject({ message: (refused as BudgetBlocked).message, summary: (refused as BudgetBlocked).summary });
    expect(typeof (refused as BudgetBlocked).summary).toBe("string");
    expect(calls).toHaveLength(1);
  });
});
