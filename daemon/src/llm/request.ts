import { missingKeyText } from "./errors.ts";

import {
  defaultApiKeyEnv,
  isKeylessSdk,
  KEYLESS_CANDIDATE,
  readCandidateEnv,
  keyCandidatesFor,
} from "./credentials";
import type { ProviderEntry } from "./credentials";
import {
  REASONING_OFF,
  type GeminiThinkingMode,
  type ProviderOptions,
  type Sdk,
  type SidecarRequest,
  type ThinkingOff,
  type ThinkingReplay,
  type WireMessage,
} from "./types";
import type { ContentBlock } from "../engine/types";
import { zaiBaseUrl, ZAI_API_PROVIDER, ZAI_SUB_PROVIDER } from "./providers/zai_config";
import { NANOGPT_BASE_URL, NANOGPT_PROVIDER, nanogptTransportError } from "./providers/nanogpt_config";
import { ConfigDuration } from "../config/duration.ts";
import { DEFAULT_KEEPALIVE_PINGS } from "../config/keepalive.ts";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "../config/model_defaults.ts";
import type { Texts } from "../texts/texts.ts";
import type { MediaSupport } from "./media_support.ts";

export interface ResolvedModel {
  name: string;
  qualified_name: string;
  category: string;
  provider_key: string;
  sdk: Sdk;
  model_id: string;
  api_key_env?: string;
  base_url?: string;
  max_context_tokens?: number;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  reasoning_effort?: string;
  reasoning_budget_tokens?: number;
  thinking_off?: ThinkingOff;
  cache_ttl?: string;
  cache_keepalive?: string;
  cache_keepalive_pings?: number;
  openrouter_routing?: unknown;
  gemini_thinking_mode?: GeminiThinkingMode;
  zai_clear_reasoning?: boolean;
  max_tool_rounds?: number;
  supports_images?: boolean;
  media?: MediaSupport;
}

export interface BuiltRequest {
  request: SidecarRequest;
  api_key_name?: string;
  keepalive_interval_ms?: number;
  keepalive_pings?: number;
}

export class MissingApiKey extends Error {
  readonly variable: string;

  constructor(variable: string) {
    super(missingKeyText(variable));
    this.name = "MissingApiKey";
    this.variable = variable;
  }
}

export function defaultBaseUrl(providerKey: string): string | undefined {
  switch (providerKey) {
    case "anthropic":
      return "https://api.anthropic.com";
    case "openai":
      return "https://api.openai.com/v1";
    case "deepseek":
      return "https://api.deepseek.com";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    case "moonshot":
    case "moonshotai":
      return "https://api.moonshot.ai/v1";
    case "xai":
      return "https://api.x.ai/v1";
    case "zhipuai":
      return "https://open.bigmodel.cn/api/paas/v4";
    case ZAI_API_PROVIDER:
    case ZAI_SUB_PROVIDER:
      return zaiBaseUrl(providerKey);
    case NANOGPT_PROVIDER:
      return NANOGPT_BASE_URL;
    case "opencode-go":
      return "https://opencode.ai/zen/go/v1";
    default:
      return undefined;
  }
}

export function withoutThinking({ thinking_off }: Pick<ResolvedModel, "thinking_off">): ProviderOptions {
  return { thinking_enabled: false, ...(thinking_off === undefined ? {} : { thinking_off }) };
}

export function providerOptionsFor(model: ResolvedModel): ProviderOptions | undefined {
  const options: ProviderOptions = {
    ...(model.reasoning_effort !== undefined ? { reasoning_effort: model.reasoning_effort } : {}),
    ...(model.reasoning_effort === REASONING_OFF ? withoutThinking(model) : {}),
    ...(model.reasoning_budget_tokens !== undefined ? { reasoning_budget_tokens: model.reasoning_budget_tokens } : {}),
    ...(model.cache_ttl !== undefined ? { cache_ttl: model.cache_ttl } : {}),
    ...(model.openrouter_routing !== undefined && model.openrouter_routing !== null
      ? { openrouter_routing: model.openrouter_routing }
      : {}),
    ...(model.gemini_thinking_mode !== undefined
      ? { gemini_thinking_mode: model.gemini_thinking_mode }
      : {}),
    ...(model.zai_clear_reasoning !== undefined
      ? { zai_clear_reasoning: model.zai_clear_reasoning }
      : {}),
  };

  return Object.keys(options).length === 0 ? undefined : options;
}

export function thinkingEnabled(opts: ProviderOptions | undefined): boolean {
  if (opts === undefined) return false;
  if (opts.thinking_enabled === false) return false;
  return (opts.reasoning_budget_tokens !== undefined && opts.reasoning_budget_tokens > 0) ||
    opts.reasoning_effort !== undefined;
}

export interface BuildInputs {
  texts: Texts;
  messages: WireMessage[];
  system?: SidecarRequest["system"];
  tools?: SidecarRequest["tools"];
  providerOptions?: ProviderOptions;
  replay: ThinkingReplay;
}

export function buildRequestWithResolvedKey(
  model: ResolvedModel,
  apiKey: string,
  inputs: BuildInputs,
): BuiltRequest {
  const transportError = nanogptTransportError(model.provider_key, model.sdk);
  if (transportError !== undefined) throw new Error(transportError);
  const request: SidecarRequest = {
    texts: inputs.texts,
    sdk: model.sdk,
    model: model.model_id,
    ...(model.supports_images === undefined ? {} : { supports_images: model.supports_images }),
    ...(model.media === undefined ? {} : { media: model.media }),
    api_key: apiKey,
    ...(model.base_url !== undefined ? { base_url: model.base_url } : {}),
    messages: inputs.messages,
    ...(inputs.system !== undefined ? { system: inputs.system } : {}),
    ...(inputs.tools !== undefined ? { tools: inputs.tools } : {}),
    max_tokens: model.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    ...(model.temperature !== undefined ? { temperature: model.temperature } : {}),
    ...(model.top_p !== undefined ? { top_p: model.top_p } : {}),
    ...(() => {
      const options = inputs.providerOptions ?? providerOptionsFor(model);
      return options === undefined ? {} : { provider_options: options };
    })(),
    provider_key: model.provider_key,
    reasoning_replay: inputs.replay,
  };

  const intervalMs = keepaliveIntervalMs(model.cache_keepalive);
  return {
    request,
    ...(intervalMs === undefined
      ? {}
      : { keepalive_interval_ms: intervalMs, keepalive_pings: model.cache_keepalive_pings ?? DEFAULT_KEEPALIVE_PINGS }),
  };
}

function keepaliveIntervalMs(setting: string | undefined): number | undefined {
  return parseDurationMs(setting ?? "");
}

export function parseDurationMs(raw: string): number | undefined {
  const parsed = ConfigDuration.parse(raw);
  return "err" in parsed ? undefined : parsed.ok.asMillis();
}

const DEFAULT_CACHE_TTL_SECS = 3_600;

export function cacheTtlSecs(model: { readonly cacheTtl?: string | undefined }): number {
  const ms = model.cacheTtl === undefined ? undefined : parseDurationMs(model.cacheTtl);
  return ms === undefined ? DEFAULT_CACHE_TTL_SECS : ms / 1000;
}

export function cacheHasLapsed(model: { readonly cacheTtl?: string | undefined }, lastAt: number, warmedAt: number | undefined, now: number): boolean {
  return now - Math.max(lastAt, warmedAt ?? lastAt) >= cacheTtlSecs(model) * 1000;
}

export function buildRequest(
  model: ResolvedModel,
  inputs: BuildInputs,
  env: NodeJS.ProcessEnv = process.env,
): BuiltRequest {
  const apiKeyEnv = model.api_key_env ?? defaultApiKeyEnv(model.provider_key);
  const apiKey = readCandidateEnv({ name: "default", env: apiKeyEnv }, env);
  if (apiKey === undefined) throw new MissingApiKey(apiKeyEnv);

  const built = buildRequestWithResolvedKey(model, apiKey, inputs);
  return { ...built, api_key_name: "default" };
}

export function buildRequestWithProviderKeys(
  model: ResolvedModel,
  entry: ProviderEntry | undefined,
  inputs: BuildInputs,
  env: NodeJS.ProcessEnv = process.env,
): BuiltRequest {
  if (isKeylessSdk(model.sdk)) {
    const built = buildRequestWithResolvedKey(model, "", inputs);
    return { ...built, api_key_name: KEYLESS_CANDIDATE.name };
  }

  const candidates = keyCandidatesFor(model.sdk, model.provider_key, entry, model.api_key_env);

  if (candidates.length === 0) {
    throw new MissingApiKey(`provider '${model.provider_key}' has no enabled keys`);
  }

  let lastEnv = "";
  for (const candidate of candidates) {
    const apiKey = readCandidateEnv(candidate, env);
    if (apiKey !== undefined) {
      const built = buildRequestWithResolvedKey(model, apiKey, inputs);
      return { ...built, api_key_name: candidate.name };
    }
    lastEnv = candidate.env;
  }

  throw new MissingApiKey(lastEnv);
}

export function pushAssistantBlocks(request: SidecarRequest, content: ContentBlock[]): void {
  request.messages.push({
    role: "assistant",
    content,
    ...(request.provider_key === undefined ? {} : { provider_key: request.provider_key }),
    model: request.model,
  });
}
