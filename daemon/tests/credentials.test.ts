import { expect, test } from "bun:test";

import {
  classifyCredentialFailure,
  defaultApiKeyEnv,
  describeCandidateSource,
  KEYLESS_CANDIDATE,
  keyCandidatesFor,
  resolveKeyCandidates,
  shouldRotate,
  usesOwnSignIn,
  type CredentialFailureKind,
  type ProviderEntry,
} from "../src/llm/credentials.ts";
import type { LlmError } from "../src/llm/errors.ts";

function http(status: number, body = ""): LlmError {
  return { kind: "http_status", status, body };
}

function classified(error: LlmError): CredentialFailureKind {
  return classifyCredentialFailure("anthropic", error);
}

test("a refused key is told from a spent quota, an empty budget, a key's own rate limit and a request the provider just didn't take", () => {
  expect(classified(http(401))).toBe("invalid_key");
  expect(classified(http(403))).toBe("invalid_key");
  expect(classified(http(403, "Monthly Limit reached"))).toBe("quota_exhausted");
  expect(classified(http(402))).toBe("budget_exhausted");
  for (const words of ["budget", "Payment Required", "insufficient_funds", "out of credit"]) {
    expect(classified(http(429, words)), words).toBe("budget_exhausted");
  }
  for (const words of ["quota", "usage limit"]) expect(classified(http(429, words)), words).toBe("quota_exhausted");
  for (const words of ["account_rate_limit", "Per-key rate exceeded", "API key rate"]) {
    expect(classified(http(429, words)), words).toBe("rate_limited_credential");
  }
  expect(classified(http(429, "slow down"))).toBe("not_credential_failure");
  expect(classified(http(429, "unauthorized"))).toBe("not_credential_failure");
  expect(classified(http(400, "invalid_api_key"))).toBe("invalid_key");
  expect(classified(http(400, "insufficient_quota"))).toBe("quota_exhausted");
  expect(classified(http(400, "per-key rate"))).toBe("not_credential_failure");
  expect(classified(http(400, "bad request"))).toBe("not_credential_failure");
  expect(classified(http(404, "unauthorized"))).toBe("not_credential_failure");
  expect(classified(http(500, "budget"))).toBe("not_credential_failure");
});

test("errors that aren't about the key never move a call to another key, while a missing key or one past its own budget does", () => {
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const others: LlmError[] = [
    { kind: "incomplete_stream" },
    { kind: "stream_errored", message: "cut", usage, timing: {} } as unknown as LlmError,
    { kind: "transport", message: "down" },
    { kind: "serialize", message: "x" },
    { kind: "deserialize", message: "x" },
    { kind: "provider", message: "x" },
    { kind: "launch_failed", message: "x" },
    { kind: "aborted", message: "x" },
    { kind: "budget_blocked", message: "over the conversation's budget" },
  ];
  for (const error of others) {
    expect(classified(error), error.kind).toBe("not_credential_failure");
    expect(shouldRotate(classified(error)), error.kind).toBe(false);
  }
  expect(classified({ kind: "budget_blocked", message: "over", credential: "work" })).toBe("budget_exhausted");
  expect(classified({ kind: "missing_api_key", var: "X" })).toBe("missing_key");
  expect(classifyCredentialFailure("anthropic", new Error("socket hang up"))).toBe("not_credential_failure");
  expect(shouldRotate("unknown")).toBe(false);
  expect(shouldRotate("missing_key")).toBe(true);
});

test("each provider reads its own key variable by default, and any other provider reads LLM_API_KEY", () => {
  expect(Object.fromEntries(["anthropic", "openai", "gemini", "openrouter", "zhipuai", "deepseek", "moonshot", "moonshotai", "xai", "nanogpt",
    "opencode-go", "zai-api", "zai-sub", "local"].map(key => [key, defaultApiKeyEnv(key)]))).toEqual({
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    gemini: "GEMINI_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    zhipuai: "ZAI_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    moonshot: "MOONSHOT_API_KEY",
    moonshotai: "MOONSHOT_API_KEY",
    xai: "XAI_API_KEY",
    nanogpt: "NANOGPT_API_KEY",
    "opencode-go": "OPENCODE_API_KEY",
    "zai-api": "ZAI_API_KEY",
    "zai-sub": "ZAI_API_KEY",
    local: "LLM_API_KEY",
  });
});

test("a provider with no key in the config uses its default variable, one whose keys are all turned off has none to use, and one that needs no key says so without warning", () => {
  const key = (name: string, enabled = true) => ({ name, env: `${name.toUpperCase()}_KEY`, enabled, warn_on_fallback: true });
  const entry = (keys: ProviderEntry["keys"], extra: Partial<ProviderEntry> = {}): ProviderEntry => ({ enabled: true, keys, ...extra });
  const fallback = [{ name: "default", env: "DEEPSEEK_API_KEY", warn_on_fallback: false }];
  expect(resolveKeyCandidates("deepseek", undefined)).toStrictEqual(fallback);
  expect(resolveKeyCandidates("deepseek", entry([key("off", false), key("out", false)]))).toStrictEqual([]);
  expect(resolveKeyCandidates("deepseek", entry([key("off", false), key("on")]), "MY_KEY")).toStrictEqual([{ name: "on", env: "ON_KEY", warn_on_fallback: true }]);
  expect(resolveKeyCandidates("deepseek", entry([]), "MY_KEY")).toStrictEqual([{ name: "default", env: "MY_KEY", warn_on_fallback: false }]);
  expect(resolveKeyCandidates("deepseek", entry([key("a")], { enabled: false }))).toStrictEqual([]);
  expect(resolveKeyCandidates("deepseek", entry([key("a")], { no_auth: true }))).toStrictEqual([{ name: "none", env: "", warn_on_fallback: false, none: true }]);
  expect(KEYLESS_CANDIDATE).toStrictEqual({ name: "subscription", env: "", warn_on_fallback: false });
});

test("a model on agy needs no key under any provider name, whatever keys that provider has, unless the provider is turned off", () => {
  const none = [{ name: "none", env: "", warn_on_fallback: false, none: true }];
  const keyed: ProviderEntry = { enabled: true, keys: [{ name: "work", env: "WORK_KEY", enabled: true, warn_on_fallback: false }] };
  expect(keyCandidatesFor("agy", "google", undefined)).toStrictEqual(none);
  expect(keyCandidatesFor("agy", "google", undefined, "MY_KEY")).toStrictEqual(none);
  expect(keyCandidatesFor("agy", "google", keyed)).toStrictEqual(none);
  expect(keyCandidatesFor("agy", "google", { ...keyed, enabled: false })).toStrictEqual([]);
  expect(keyCandidatesFor("openai", "google", undefined, "MY_KEY")).toStrictEqual([{ name: "default", env: "MY_KEY", warn_on_fallback: false }]);
  expect(keyCandidatesFor("openai", "google", keyed)).toStrictEqual([{ name: "work", env: "WORK_KEY", warn_on_fallback: false }]);
  expect(keyCandidatesFor("openai", "google", { ...keyed, enabled: false })).toStrictEqual([]);
});

test("agy signs in by itself, so the provider named for it needs no key even when the config says nothing about it", () => {
  const none = [{ name: "none", env: "", warn_on_fallback: false, none: true }];
  expect(["agy", "claude_agent", "openai", ""].map(usesOwnSignIn)).toEqual([true, false, false, false]);
  expect(resolveKeyCandidates("agy", undefined)).toStrictEqual(none);
  expect(resolveKeyCandidates("agy", undefined, "MY_KEY")).toStrictEqual(none);
  expect(resolveKeyCandidates("agy", { enabled: false, keys: [] })).toStrictEqual([]);
  expect(resolveKeyCandidates("agy", { enabled: true, keys: [] })).toStrictEqual([{ name: "default", env: "LLM_API_KEY", warn_on_fallback: false }]);
  expect(resolveKeyCandidates("openai", undefined)).toStrictEqual([{ name: "default", env: "OPENAI_API_KEY", warn_on_fallback: false }]);
});

test("a stored key is described by its name and a key from the environment by its variable", () => {
  expect(describeCandidateSource({ name: "work", env: "", warn_on_fallback: false, provider: "deepseek", stored: true })).toBe("stored key \"work\"");
  expect(describeCandidateSource({ name: "work", env: "WORK_KEY", warn_on_fallback: false })).toBe("WORK_KEY");
  expect(describeCandidateSource({ name: "work", env: "WORK_KEY", warn_on_fallback: false, stored: false })).toBe("WORK_KEY");
});
