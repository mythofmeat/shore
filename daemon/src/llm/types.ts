import type { ContentBlock } from "../engine/types.ts";
import type { UsageConfig } from "../ledger/budget.ts";
import { isAbortError, isTimeoutError } from "./abort.ts";
import { describeError } from "./errors.ts";
import { retryAfterMsFromError } from "./retry_after.ts";
import type { Texts } from "../texts/texts.ts";
import type { MediaSupport } from "./media_support.ts";

export type Sdk =
  | "anthropic"
  | "openai"
  | "zai"
  | "gemini"
  | "openrouter"
  | "deepseek"
  | "moonshot"
  | "claude_agent"
  | "nanogpt"
  | "agy";

export const SDK_VARIANTS: readonly Sdk[] = [
  "anthropic",
  "openai",
  "openrouter",
  "gemini",
  "zai",
  "deepseek",
  "moonshot",
  "claude_agent",
  "nanogpt",
  "agy",
];

export function sdkFromWire(s: string): Sdk | undefined {
  if (s === "moonshotai") return "moonshot";
  return (SDK_VARIANTS as readonly string[]).includes(s) ? (s as Sdk) : undefined;
}

export const REASONING_OFF = "off";

export interface WireMessage {
  role: "user" | "assistant" | "system";
  content: ContentBlock[];
  provider_key?: string;
  model?: string;
  transient_tail?: number;
  attempt_only?: true;
}

export type ThinkingReplay = "all" | "none";
export const GEMINI_THINKING_MODES = ["auto", "budget", "level"] as const;
export type GeminiThinkingMode = (typeof GEMINI_THINKING_MODES)[number];

export function isGeminiThinkingMode(value: unknown): value is GeminiThinkingMode {
  return (GEMINI_THINKING_MODES as readonly unknown[]).includes(value);
}

export function toolResultText(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n\n");
}

export function toolResultImages(
  content: string | ContentBlock[],
): Array<Extract<ContentBlock, { type: "image" }>> {
  if (typeof content === "string") return [];
  return content.filter((b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image");
}

export interface SystemBlock {
  text: string;
  label: string;
}

export type SystemContent = SystemBlock[];

export function systemToText(system: SystemContent | undefined): string {
  if (system === undefined) return "";
  return system.map((b) => b.text).join("\n\n");
}

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  shell?: ShellLimits;
  shore_runs?: true;
}

export interface ShellLimits {
  timeout_ms?: number;
  output_chars?: number;
}


export type ThinkingOff = "disabled" | "between_tools";

export interface ProviderOptions {
  reasoning_effort?: string;
  thinking_enabled?: boolean;
  thinking_off?: ThinkingOff;
  reasoning_budget_tokens?: number;
  cache_ttl?: string;
  openrouter_routing?: unknown;
  gemini_thinking_mode?: GeminiThinkingMode;
  zai_clear_reasoning?: boolean;
  thinking_display?: "summarized" | "omitted";
}

export interface CallContext {
  ledger?: string;
  character: string;
  workspace_dir?: string;
  thread?: string;
  call_type: string;
  foreground?: boolean;
  api_key_name?: string;
  thinking_enabled: boolean;
  cache_ttl?: string;
  reasoning_effort?: string;
  keepalive_window_secs?: number;
  forensics_dir?: string;
  rid?: string;
  attempt?: string;
  trigger?: string;
  turn?: string;
  usage?: UsageConfig;
  thinking_dropped?: number;
}

export interface SidecarRequest {
  texts?: Texts;
  supports_images?: boolean;
  media?: MediaSupport;
  sdk: Sdk;
  model: string;
  api_key: string;
  base_url?: string;
  messages: WireMessage[];
  system?: SystemContent;
  tools?: ToolDefinition[];
  max_tokens: number;
  temperature?: number;
  top_p?: number;
  provider_options?: ProviderOptions;
  provider_key?: string;
  reasoning_replay: ThinkingReplay;
  context?: CallContext;
  max_tool_rounds?: number;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  total_cost_usd?: number;
}

export interface Timing {
  total_ms: number;
  time_to_first_token_ms: number;
}

export type StopDetails = Readonly<Record<string, unknown>>;

export function withStopDetails(details: object | null | undefined): { stop_details?: StopDetails } {
  return details === undefined || details === null ? {} : { stop_details: { ...details } };
}

export function stopExplanation(details: StopDetails | undefined): string | undefined {
  const explanation = details?.["explanation"];
  return typeof explanation === "string" && explanation.trim() !== "" ? explanation.trim() : undefined;
}

export type StreamEvent =
  | { type: "start"; model: string }
  | { type: "provider_warning"; message: string }
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "thinking_signature"; signature: string }
  | { type: "reasoning_details"; details: unknown[] }
  | { type: "reasoning_content"; reasoning: string }
  | { type: "redacted_thinking"; data: string }
  | { type: "tool_input"; id: string; name: string; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown; thought_signature?: string; input_error?: string; input_length?: number }
  | {
      type: "done";
      content: string;
      finish_reason: string;
      stop_details?: StopDetails;
      content_blocks?: unknown[];
      usage: Usage;
      context_usage?: Usage;
      timing: Timing;
    }
  | {
      type: "call_complete";
      usage: Usage;
      timing: Timing;
      finish_reason: string;
      stop_details?: StopDetails;
      continuation: boolean;
    }
  | { type: "ping" }
  | {
      type: "error";
      cause?: unknown;
      message: string;
      usage: Usage;
      timing: Timing;
      aborted?: boolean;
      retry_after_ms?: number;
      timeout?: boolean;
      refused?: boolean;
      stop_details?: StopDetails;
    };

export function streamErrorEvent(
  err: unknown,
  usage: Usage,
  startedAt: number,
  firstTokenAt: number,
  now: () => number,
): Extract<StreamEvent, { type: "error" }> {
  const retryAfter = retryAfterMsFromError(err, now);
  return {
    type: "error",
    message: describeError(err),
    usage,
    timing: {
      total_ms: now() - startedAt,
      time_to_first_token_ms: firstTokenAt === 0 ? 0 : firstTokenAt - startedAt,
    },
    ...(isAbortError(err) ? { aborted: true } : {}),
    ...(isTimeoutError(err) ? { timeout: true } : {}),
    ...(retryAfter === undefined ? {} : { retry_after_ms: retryAfter }),
  };
}

export interface GenerateResponse {
  content: string;
  content_blocks: ContentBlock[];
  finish_reason: string;
  stop_details?: StopDetails;
  usage: Usage;
  timing: Timing;
  model: string;
}

export interface ToolLoopOptions {
  retry?: import("./providers/generic_loop.ts").ModelCallRetryOptions;
  capBehavior?: "stop_after_dispatch" | "close_with_final_turn";
}

export interface SidecarProvider {
  streamWithTools?(
    req: SidecarRequest,
    tools: import("../tools/execute.ts").ToolPhase,
    signal?: AbortSignal,
    options?: ToolLoopOptions,
  ): AsyncIterable<StreamEvent>;
  stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent>;
  generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse>;
  planLimits?(account: import("./claude_accounts.ts").ClaudeAccount): Promise<import("../ledger/plan_limits.ts").ClaudePlanCheck>;
  signIn?(configDir: string | undefined): Promise<import("./claude_sign_in.ts").SignInFlow>;
  agyAccount?(login?: string): Promise<import("./providers/agy_usage.ts").AgyAccount>;
  readonly agyLogins?: import("./providers/agy_connection.ts").AgyLogins;
}

export interface TurnMessage {
  role: "user" | "assistant" | "system";
  content: ContentBlock[];
}

export function toTurn(turn: WireMessage): TurnMessage {
  return { role: turn.role, content: turn.content };
}
