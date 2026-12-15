import { limitRequestImages } from "../prepare_images.ts";
import { recordProviderEvent } from "../provider_events.ts";
import { recordContextSize } from "../context_sizes.ts";
import { retryToolStream } from "../tool_loop.ts";
import { addUsage } from "./generic_loop.ts";
import { ToolLoopStop } from "../tool_loop_control.ts";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname } from "node:path";

import {
  query,
  type CanUseTool,
  type HookCallback,
  type HookCallbackMatcher,
  type HookInput,
  type Options,
  type SyncHookJSONOutput,
  type ModelUsage,
  type SDKAssistantMessageError,
  type SDKMessage,
  type SDKUserMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BetaMessage, BetaRawMessageStreamEvent } from "@anthropic-ai/sdk/resources/beta/messages";
import type { RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages";

import { shoreLog } from "../../log.ts";
import { shippedText } from "../../texts/registry.ts";
import { Texts } from "../../texts/texts.ts";
import { noteFootprint, turnOf } from "../../storage/footprints.ts";
import {
  anthropicContentEvents,
  marksFirstToken,
  newTurnAccumulator,
  type TurnAccumulator,
} from "./anthropic.ts";

import { MAIN_THREAD, resolveShoreDirs } from "../../config/dirs.ts";
import {
  SESSION_BOOK_VERSION,
  SESSION_KEY_SEPARATOR,
  bookPath,
  readBook,
  readSession,
  sessionKey,
  writeBook,
  writeSession,
  type DeliveredEntry,
  type SessionRecord,
} from "./agent_sessions.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { compareByCodePoint } from "../../util/sort.ts";
import { MCP_RESULT_CEILING_CHARS, SHORE_MCP_SERVER, ToolNames, nativeToolsOf, servedTools, shoreToolServer } from "./claude_agent_tools.ts";
import { claudeCodeLaunchFailure, claudeCodeOptions } from "./claude_code.ts";
import { nativeHistoryStore, seedNativeHistory, throwawayHistoryStore } from "./claude_agent_history.ts";
import { anchorKeys, contextFilterEnvironment, resultAnchor, type SystemNote } from "./claude_agent_injections.ts";
import { currentWireScope } from "../wire_capture.ts";
import { withResultCeiling } from "../../tools/dispatch.ts";
import type { NativeOutcome, NativeShell, NativeStart, NativeTools, ToolPhase } from "../../tools/execute.ts";
import { required } from "../../util/required.ts";
import { budgetBlockFor } from "../../ledger/gate.ts";
import {
  claudeAccountInUse,
  claudeAccountNamed,
  claudeAccountSignedOut,
  claudeAccountsFreeAt,
  holdClaudeAccount,
  nextClaudeAccount,
  observeClaudeRateLimit,
  useClaudeAccount,
  type ClaudePlanCheck,
} from "../../ledger/plan_limits.ts";
import { startClaudeSignIn, type ClaudeSignInQuery, type SignInFlow } from "../claude_sign_in.ts";
import type { ClaudeAccount } from "../claude_accounts.ts";
import { claudePlanUsageEnvironment, fetchClaudePlanLimits, type ClaudePlanUsageQuery } from "../claude_plan_limits.ts";
import { cacheTtlTier } from "../cache_capability.ts";
import { hostZone } from "../../ledger/zoned.ts";
import {
  streamErrorEvent,
  systemToText,
  type GenerateResponse,
  type SidecarProvider,
  type SidecarRequest,
  type StreamEvent,
  type Usage,
  type WireMessage,
  type ToolLoopOptions,
} from "../types.ts";
import { isAside } from "../aside.ts";

const NESTED_LOOP_TOOLS = ["Task", "Agent", "Skill"];

export type { DeliveredEntry, SessionRecord } from "./agent_sessions.ts";

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function canonicalJson(value: unknown): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareByCodePoint(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function blockFingerprint(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return `text:${block.text}`;
    case "image":
    case "media":
      return `${block.type}:${block.source.media_type}:${digest(block.source.data)}`;
    case "tool_use":
      return `tool_use:${block.id}:${block.name}:${canonicalJson(block.input)}`;
    case "tool_result": {
      const body =
        typeof block.content === "string"
          ? block.content
          : block.content.map(blockFingerprint).join(SESSION_KEY_SEPARATOR);
      return `tool_result:${block.tool_use_id}:${block.is_error === true ? "1" : "0"}:${digest(body)}`;
    }
    case "thinking":
      return `thinking:${block.signature ?? ""}:${digest(block.thinking)}`;
    case "redacted_thinking":
      return `redacted_thinking:${digest(block.data)}`;
  }
}

function hashableBlocks(msg: WireMessage): ContentBlock[] {
  return msg.content.filter((b) => !(b.type === "text" && b.text.trim() === ""));
}

function messageHash(msg: WireMessage): string {
  return digest([msg.role, ...hashableBlocks(msg).map(blockFingerprint)].join(SESSION_KEY_SEPARATOR));
}

export interface TurnPlan {
  resume?: string;
  resumeSessionAt?: string;
  fork: boolean;
  keptEntries: DeliveredEntry[];
  delivered: WireMessage[];
}

function coldStart(msgs: readonly WireMessage[]): TurnPlan {
  return {
    fork: false,
    keptEntries: [],
    delivered: [...msgs],
  };
}

export function planTurn(record: SessionRecord | undefined, msgs: readonly WireMessage[]): TurnPlan {
  if (record === undefined || record.version !== SESSION_BOOK_VERSION) return coldStart(msgs);

  const hashes = msgs.map(messageHash);
  const differs = hashes.findIndex((hash, index) => hash !== record.entries[index]?.hash);
  const k = differs < 0 ? hashes.length : differs;
  const tail = msgs.slice(k);

  if (k === 0) return coldStart(msgs);

  if (k === record.entries.length && tail.length > 0) {
    return {
      resume: record.sessionId,
      fork: false,
      keptEntries: record.entries.slice(0, k),
      delivered: [...tail],
    };
  }

  const anchor = record.entries.slice(0, k).findLastIndex((entry) => entry.uuid !== undefined);
  const at = record.entries[anchor]?.uuid;
  if (at === undefined) return coldStart(msgs);

  const resumed = msgs.slice(anchor + 1);
  return {
    resume: record.entries[anchor]?.sessionId ?? record.sessionId,
    resumeSessionAt: at,
    fork: true,
    keptEntries: record.entries.slice(0, anchor + 1),
    delivered: [...resumed],
  };
}

interface NativeTurnPlan extends TurnPlan {
  content: ContentBlock[];
  sessionStore: SessionStore;
  seeded?: true;
}

const unrecorded = (store: SessionStore): SessionStore => ({ ...store, append: () => Promise.resolve() });

async function withNativeHistory(plan: TurnPlan, req: SidecarRequest, path: string, key: string, record: SessionRecord | undefined): Promise<NativeTurnPlan> {
  if (isAside(req)) return await asideHistory(plan, req, path, key, record);
  return continuedHistory(plan, path, key, record) ?? await seededHistory(req, nativeHistoryStore(path, key));
}

async function asideHistory(plan: TurnPlan, req: SidecarRequest, path: string, key: string, record: SessionRecord | undefined): Promise<NativeTurnPlan> {
  const history = continuedHistory(plan, path, key, record) ?? await seededHistory(req, throwawayHistoryStore());
  return { ...history, fork: history.resume !== undefined, sessionStore: unrecorded(history.sessionStore) };
}

function continuedHistory(plan: TurnPlan, path: string, key: string, record: SessionRecord | undefined): NativeTurnPlan | undefined {
  const continuing = plan.resume !== undefined && !plan.fork;
  const pending = continuing ? record?.pendingAssistantHashes ?? [] : [];
  const acknowledged = !continuing || (
    pending.length === (record?.pendingAssistantUuids?.length ?? 0) &&
    pending.every((hash, index) => {
      const message = plan.delivered[index];
      return message?.role === "assistant" && messageHash(message) === hash;
    })
  );
  const remaining = plan.delivered.slice(pending.length);
  const current = remaining[0];
  if ((plan.resume !== undefined && record?.storedTranscript !== true) || !acknowledged || remaining.length !== 1 || current?.role !== "user" ||
    current.content.some((block) => block.type === "tool_use" || block.type === "tool_result")) return undefined;
  const kept = continuing ? record?.pendingAssistantUuids?.at(-1) : undefined;
  return {
    ...plan,
    ...(kept === undefined ? {} : { resumeSessionAt: kept }),
    content: current.content,
    sessionStore: nativeHistoryStore(path, key),
  };
}

async function seededHistory(req: SidecarRequest, store: SessionStore): Promise<NativeTurnPlan> {
  const seeded = await seedNativeHistory(req, store);
  shoreLog.info("claude_agent: initialized native history from Shore's active conversation");
  return {
    content: seeded.promptContent,
    sessionStore: seeded.sessionStore,
    resume: seeded.sessionId,
    seeded: true,
    fork: false,
    keptEntries: req.messages.slice(0, -1).map((message, index) => {
      const uuid = seeded.assistantUuids.get(index);
      return { hash: messageHash(message), ...(uuid === undefined ? {} : { uuid }) };
    }),
    delivered: req.messages.slice(-1),
  };
}

function splitSystemNotes(req: SidecarRequest): { request: SidecarRequest; notes: SystemNote[] } {
  const messages = req.messages.filter((message) => message.role !== "system");
  const keys = anchorKeys(messages);
  const notes: SystemNote[] = [];
  let before = 0;
  for (const message of req.messages) {
    if (message.role !== "system") {
      before += 1;
      continue;
    }
    const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
    if (text.trim() === "") continue;
    let reply = before;
    while (reply < messages.length && messages[reply]?.role !== "assistant") reply += 1;
    const anchor = messages[reply - 1]?.role === "user" ? keys[reply - 1]?.[0] : undefined;
    if (anchor === undefined) shoreLog.warn("claude_agent: left out a system message with no user turn before the reply it applies to");
    else notes.push({ anchor, text, ...(message.attempt_only === true ? { attempt_only: true } : {}) });
  }
  return { request: { ...req, messages }, notes };
}

function turnNotes(record: SessionRecord | undefined, plan: NativeTurnPlan, messages: readonly WireMessage[], current: readonly SystemNote[]): SystemNote[] {
  const prefix = new Set(plan.seeded === true ? [] : anchorKeys(messages.slice(0, plan.keptEntries.length)).flat());
  const notes: SystemNote[] = (record?.systemNotes ?? []).flatMap(({ anchor, text }) => prefix.has(anchor) ? [{ anchor, text }] : []);
  for (const note of current) {
    if (!notes.some((kept) => kept.anchor === note.anchor && kept.text === note.text)) notes.push({ ...note });
  }
  return notes;
}

function deliveredNotes(notes: readonly SystemNote[]): Pick<SessionRecord, "systemNotes"> {
  const sent = notes.flatMap((note) => note.delivered === true && note.attempt_only !== true ? [{ anchor: note.anchor, text: note.text }] : []);
  return sent.length === 0 ? {} : { systemNotes: sent };
}

export function nextEntries(
  plan: TurnPlan,
  pendingAssistantUuids: readonly string[] | undefined,
): DeliveredEntry[] {
  const entries: DeliveredEntry[] = plan.keptEntries.map((entry) =>
    plan.fork && entry.uuid !== undefined && plan.resume !== undefined
      ? { ...entry, sessionId: entry.sessionId ?? plan.resume }
      : { ...entry },
  );
  const pending = plan.resume === undefined || plan.fork ? [] : [...(pendingAssistantUuids ?? [])];
  for (const m of plan.delivered) {
    const entry: DeliveredEntry = { hash: messageHash(m) };
    if (m.role === "assistant") {
      const uuid = pending.shift();
      if (uuid !== undefined) entry.uuid = uuid;
    }
    entries.push(entry);
  }
  return entries;
}

const MISSING_RESUME_ANCHOR = "No message found with message.uuid of:";

function errorChainContains(error: unknown, text: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (current.message.includes(text)) return true;
    current = current.cause;
  }
  return typeof current === "string" && current.includes(text);
}

function discardMissingAnchor(
  path: string,
  key: string,
  record: SessionRecord | undefined,
  plan: TurnPlan,
  error: unknown,
): void {
  if (
    record === undefined ||
    plan.resumeSessionAt === undefined ||
    !errorChainContains(error, MISSING_RESUME_ANCHOR)
  ) {
    return;
  }

  const latest = readBook(path);
  if (canonicalJson(latest[key]) !== canonicalJson(record)) return;
  delete latest[key];
  writeBook(path, latest);
  shoreLog.warn("claude_agent: discarded a session with a missing resume anchor");
}

export function conversationKey(req: SidecarRequest): string {
  const callType = req.context?.call_type;
  const scope = callType === undefined || callType === "message" || callType === "tool_loop" || callType === "keepalive" || isAside(req)
    ? undefined : callType === "wake_tool_loop" ? "wake" : callType;
  return sessionKey(
    req.context?.character ?? "default",
    req.context?.ledger ?? "",
    req.context?.thread ?? MAIN_THREAD,
    scope,
  );
}

interface AgentToolSurface {
  instance: McpServer | undefined;
  native: string[];
  canUseTool: CanUseTool;
  maxTurns: number | undefined;
  timeoutMs: number;
  hooks?: Options["hooks"];
  shell?: NativeShell | undefined;
}

const UNLIMITED_COMMAND_MS = 86_400_000;
const BASH_OUTPUT_FLOOR = 4000;
const BASH_OUTPUT_CEILING = 128_000;

function bashSettings(req: SidecarRequest, native: readonly string[]): { env: Record<string, string>; outputChars?: number } {
  if (!native.includes("Bash")) return { env: {} };
  const limits = req.tools?.find((def) => def.name === "bash")?.shell;
  const timeout = String(limits?.timeout_ms ?? UNLIMITED_COMMAND_MS);
  const chars = limits?.output_chars;
  return {
    env: { BASH_DEFAULT_TIMEOUT_MS: timeout, BASH_MAX_TIMEOUT_MS: timeout, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
    ...(chars === undefined ? {} : { outputChars: Math.min(Math.max(chars, BASH_OUTPUT_FLOOR), BASH_OUTPUT_CEILING) }),
  };
}

export function claudeAgentEnvironment(baseUrl?: string, apiKey = "", configDir?: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    TZ: hostZone(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_TOTAL_TOKENS_REMINDER: "off",
    CLAUDE_CODE_THINKING_DISPLAY_UPDATES: "0",
    CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_RETRY: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "1000000",
    CLAUDE_SECURESTORAGE_CONFIG_DIR:
      configDir ?? process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? "",
  };
  const config = configDir ?? process.env.CLAUDE_CONFIG_DIR;
  if (config !== undefined) env.CLAUDE_CONFIG_DIR = config;
  if (baseUrl !== undefined) env.ANTHROPIC_BASE_URL = baseUrl;
  if (apiKey !== "") env.ANTHROPIC_API_KEY = apiKey;
  return env;
}

async function buildOptions(
  req: SidecarRequest,
  plan: NativeTurnPlan,
  abort: AbortController,
  surface: AgentToolSurface | undefined,
  notes: readonly SystemNote[],
): Promise<Options> {
  const account = accountFor(req);
  const bash = bashSettings(req, surface?.native ?? []);
  const env = { ...claudeAgentEnvironment(req.base_url, req.api_key, account.configDir), ...bash.env, ...surface?.shell?.env, ...contextFilterEnvironment(req.base_url, currentWireScope(), notes) };
  if (surface?.instance !== undefined) env.MAX_MCP_OUTPUT_TOKENS = String(MCP_OUTPUT_CEILING_TOKENS);
  const outputChars = bash.outputChars;

  const system = systemToText(req.system);
  const effort = agentEffort(req.provider_options?.reasoning_effort);
  const cacheTtl = cacheTtlTier(req.provider_options?.cache_ttl);

  return {
    model: req.model,
    thinking: agentThinking(req),
    ...(effort === undefined ? {} : { effort }),
    ...(system === "" ? {} : { systemPrompt: { type: "custom" as const, prompt: system, snapshot: false } }),
    settingSources: [],
    strictMcpConfig: true,
    tools: surface?.native ?? [],
    skills: [],
    allowedTools: [],
    disallowedTools: NESTED_LOOP_TOOLS,
    permissionMode: "default",
    settings: { autoCompactEnabled: false, ...(cacheTtl === undefined ? {} : { promptCacheTtl: cacheTtl }), ...(outputChars === undefined ? {} : { bashOutputMaxChars: outputChars }) },
    includePartialMessages: true,
    cwd: req.context?.workspace_dir ?? tmpdir(),
    env,
    ...(await claudeCodeOptions()),
    abortController: abort,
    ...(surface === undefined
      ? { maxTurns: 1 }
      : {
          ...(surface.maxTurns === undefined ? {} : { maxTurns: surface.maxTurns }),
          canUseTool: surface.canUseTool,
          ...(surface.hooks === undefined ? {} : { hooks: surface.hooks }),
          ...(surface.instance === undefined ? {} : {
            mcpServers: {
              [SHORE_MCP_SERVER]: {
                type: "sdk" as const,
                name: SHORE_MCP_SERVER,
                instance: surface.instance,
                timeout: surface.timeoutMs,
              },
            },
          }),
        }),
    ...(plan.resume === undefined ? {} : { resume: plan.resume }),
    sessionStore: plan.sessionStore,
    ...(plan.resumeSessionAt === undefined ? {} : { resumeSessionAt: plan.resumeSessionAt }),
    ...(plan.fork ? { forkSession: true } : {}),
  };
}

function agentThinking(req: SidecarRequest): NonNullable<Options["thinking"]> {
  return { type: "adaptive", display: req.provider_options?.thinking_display ?? "summarized" };
}

const AGENT_EFFORT = ["low", "medium", "high", "xhigh", "max"] as const;

type AgentEffort = (typeof AGENT_EFFORT)[number];

export function agentEffort(raw: string | undefined): AgentEffort | undefined {
  return (AGENT_EFFORT as readonly (string | undefined)[]).includes(raw) ? (raw as AgentEffort) : undefined;
}

function usageFrom(raw: unknown): Usage {
  const u = (raw ?? {}) as Record<string, number>;
  return {
    input_tokens: u.input_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    cache_read_tokens: u.cache_read_input_tokens ?? 0,
    cache_creation_tokens: u.cache_creation_input_tokens ?? 0,
  };
}

function emptyUsage(): Usage {
  return { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
}

function lastRoundUsage(acc: TurnAccumulator): Usage | undefined {
  const u = acc.usage;
  const context = u.input_tokens + u.cache_read_tokens + u.cache_creation_tokens;
  return context === 0 ? undefined : u;
}

function accountFor(req: Pick<SidecarRequest, "context">): ClaudeAccount {
  return claudeAccountNamed(req.context?.api_key_name) ?? claudeAccountInUse();
}

const ACCOUNT_REFUSALS: Partial<Record<SDKAssistantMessageError, { status: number; type: string; reason: string }>> = {
  rate_limit: { status: 429, type: "rate_limit_error", reason: "usage limit reached" },
  billing_error: { status: 402, type: "billing_error", reason: "payment required" },
  authentication_failed: { status: 401, type: "authentication_error", reason: "authentication failed" },
};

class ClaudeAccountRefusal extends Error {
  readonly status: number;
  readonly body: string;
  resetAt?: string;

  constructor(status: number, type: string, message: string) {
    super(`claude_agent: ${message}`);
    this.name = "ClaudeAccountRefusal";
    this.status = status;
    this.body = JSON.stringify({ type: "error", error: { type, message } });
  }
}

function noteWhenAccountsFree(e: unknown): void {
  if (!(e instanceof ClaudeAccountRefusal)) return;
  const free = claudeAccountsFreeAt();
  if (free !== undefined) e.resetAt = free;
}

function accountRefusal(error: SDKAssistantMessageError, message: BetaMessage): ClaudeAccountRefusal | undefined {
  const refusal = ACCOUNT_REFUSALS[error];
  if (refusal === undefined) return undefined;
  const said = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ").trim();
  return new ClaudeAccountRefusal(refusal.status, refusal.type, said === "" ? refusal.reason : `${refusal.reason}: ${said}`);
}

interface SdkTurnFacts {
  account: string;
  subtype: string;
  sessionId?: string;
  assistantUuids: string[];
  lastMessageId?: string;
  stopReason?: string;
  usage?: Usage;
  sawStopReason?: boolean;
  warnedNested?: boolean;
  refusal?: ClaudeAccountRefusal;
  onSession?: (sessionId: string) => void;
  onContextWindow?: (size: number | undefined) => void;
}

export type ClaudeAgentContextSize = (providerKey: string, model: string, size: number | undefined) => void;

function contextWindowNoter(req: SidecarRequest, record: ClaudeAgentContextSize | undefined): (size: number | undefined) => void {
  const note = record ?? ((providerKey: string, model: string, size: number | undefined) => {
    recordContextSize(resolveShoreDirs().cache, providerKey, model, size);
  });
  return (size) => { note(req.provider_key ?? req.sdk, req.model, size); };
}

export function reportedContextWindow(modelUsage: Record<string, ModelUsage> | undefined): number | undefined {
  let best: { tokens: number; window: number } | undefined;
  for (const usage of Object.values(modelUsage ?? {})) {
    const tokens = usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens + usage.outputTokens;
    if (best === undefined || tokens > best.tokens) best = { tokens, window: usage.contextWindow };
  }
  return best?.window;
}

function sessionNoter(req: SidecarRequest, book: string): (sessionId: string) => void {
  const context = req.context;
  return (sessionId) => {
    if (context?.thread === undefined) return;
    noteFootprint(dirname(book), { character: context.character, thread: context.thread, turn: turnOf(context) }, "session", sessionId);
  };
}

function finishReasonOf(seen: SdkTurnFacts, streamed: string): string {
  if (seen.subtype !== "success") return seen.subtype;
  if (seen.sawStopReason === true) return streamed;
  return seen.stopReason ?? streamed;
}

function endsATurn(event: RawMessageStreamEvent): boolean {
  return event.type === "message_delta" && event.delta.stop_reason !== null;
}

function captureAgentEvent(msg: SDKMessage, account: string): void {
  if (msg.type === "rate_limit_event") {
    recordProviderEvent("claude_agent", msg);
    observeClaudeRateLimit(msg.rate_limit_info, account);
  } else if (msg.type === "result") {
    recordProviderEvent("claude_agent", {
      type: msg.type,
      subtype: msg.subtype,
      session_id: msg.session_id,
      uuid: msg.uuid,
      result_index: msg.result_index,
      usage: msg.usage,
      modelUsage: msg.modelUsage,
      total_cost_usd: msg.total_cost_usd,
      num_turns: msg.num_turns,
      duration_ms: msg.duration_ms,
      duration_api_ms: msg.duration_api_ms,
      fast_mode_state: msg.fast_mode_state,
    });
  } else if (msg.type === "system" && msg.subtype === "init") {
    recordProviderEvent("claude_agent", {
      type: msg.type,
      subtype: msg.subtype,
      session_id: msg.session_id,
      model: msg.model,
      claude_code_version: msg.claude_code_version,
      apiKeySource: msg.apiKeySource,
    });
  }
}

const SYNTHETIC_MODEL = "<synthetic>";

function blockEvents(index: number, block: BetaMessage["content"][number]): BetaRawMessageStreamEvent[] {
  const stop = { type: "content_block_stop", index } as const;
  switch (block.type) {
    case "text":
      return [
        { type: "content_block_start", index, content_block: { type: "text", text: "", citations: null } },
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
        stop,
      ];
    case "redacted_thinking":
      return [{ type: "content_block_start", index, content_block: block }, stop];
    case "thinking":
      return [
        { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } },
        { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking, estimated_tokens: null } },
        { type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } },
        stop,
      ];
    case "tool_use":
      return [
        { type: "content_block_start", index, content_block: { ...block, input: {} } },
        { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } },
        stop,
      ];
    default:
      return [];
  }
}

function* unstreamedEvents(message: BetaMessage): Generator<BetaRawMessageStreamEvent> {
  yield { type: "message_start", message: { ...message, content: [], stop_reason: null, stop_sequence: null, stop_details: null } };
  for (const [index, block] of message.content.entries()) yield* blockEvents(index, block);
  yield {
    type: "message_delta",
    context_management: message.context_management,
    delta: {
      container: message.container,
      stop_details: message.stop_details,
      stop_reason: message.stop_reason,
      stop_sequence: message.stop_sequence,
    },
    usage: message.usage,
  };
  yield { type: "message_stop" };
}

async function* rawEventsOf(
  run: AsyncIterable<SDKMessage>,
  seen: SdkTurnFacts,
  onRoundStart: () => void | Promise<void>,
  onRoundEnd?: () => Promise<void>,
): AsyncIterable<RawMessageStreamEvent> {
  const toolStarts = new Map<string, Extract<RawMessageStreamEvent, { type: "content_block_start" }>>();
  const streamedToolIndexes = new Set<number>();
  const startedMessages = new Set<string>();
  async function* emit(event: RawMessageStreamEvent): AsyncIterable<RawMessageStreamEvent> {
    if (endsATurn(event)) seen.sawStopReason = true;
    if (event.type === "message_start") await onRoundStart();
    yield event;
    if (event.type === "message_stop") await onRoundEnd?.();
  }
  for await (const msg of refusedAtEnd(run, seen)) {
    captureAgentEvent(msg, seen.account);
    const sid = (msg as { session_id?: string }).session_id;
    if (sid !== undefined && sid !== seen.sessionId) {
      seen.sessionId = sid;
      seen.onSession?.(sid);
    }

    if (isNestedFrame(msg)) {
      if (seen.warnedNested !== true) {
        seen.warnedNested = true;
        shoreLog.warn("claude_agent: ignoring nested frames — the SDK ran an agent of its own");
      }
      continue;
    }

    if (msg.type === "assistant") {
      noteAssistant(seen, msg.message.id, msg.uuid);
      const refusal = msg.error === undefined ? undefined : accountRefusal(msg.error, msg.message);
      if (refusal !== undefined) {
        if (msg.error === "authentication_failed") claudeAccountSignedOut(seen.account);
        seen.refusal = refusal;
        continue;
      }
      if (!startedMessages.has(msg.message.id) && msg.error === undefined && msg.message.model !== SYNTHETIC_MODEL) {
        startedMessages.add(msg.message.id);
        for (const event of unstreamedEvents(msg.message)) yield* emit(event as RawMessageStreamEvent);
        continue;
      }
      for (const block of msg.message.content.filter((part) => part.type === "tool_use")) {
        const start = toolStarts.get(block.id);
        if (start === undefined) continue;
        toolStarts.delete(block.id);
        yield start;
        yield {
          type: "content_block_delta", index: start.index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        };
        yield { type: "content_block_stop", index: start.index };
      }
    }

    if (msg.type === "stream_event") {
      const event = msg.event as RawMessageStreamEvent;
      if (event.type === "message_start") {
        startedMessages.add(event.message.id);
        toolStarts.clear();
        streamedToolIndexes.clear();
      }
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        toolStarts.set(event.content_block.id, event);
        streamedToolIndexes.add(event.index);
      }
      if (!("index" in event && streamedToolIndexes.has(event.index))) yield* emit(event);
    }

    if (msg.type === "system" && msg.subtype === "compact_boundary") {
      throw new Error(
        "claude_agent: the SDK compacted mid-turn, so its history no longer matches shore's",
      );
    }

    if (msg.type === "system" && msg.subtype === "mirror_error") {
      throw new Error(`claude_agent: failed to persist native history: ${msg.error}`);
    }

    if (msg.type === "result") {
      seen.subtype = msg.subtype;
      seen.usage = usageFrom(msg.usage);
      seen.onContextWindow?.(reportedContextWindow(msg.modelUsage));
      if (msg.stop_reason !== null) seen.stopReason = msg.stop_reason;
    }
  }
}

async function* refusedAtEnd(run: AsyncIterable<SDKMessage>, seen: SdkTurnFacts): AsyncIterable<SDKMessage> {
  try {
    yield* run;
  } catch (e) {
    throw seen.refusal ?? e;
  }
  if (seen.refusal !== undefined) throw seen.refusal;
}

function noteAssistant(seen: SdkTurnFacts, messageId: string, uuid: string): void {
  const last = seen.assistantUuids.length - 1;
  if (seen.lastMessageId === messageId && last >= 0) {
    seen.assistantUuids[last] = uuid;
    return;
  }
  seen.lastMessageId = messageId;
  seen.assistantUuids.push(uuid);
}

function isNestedFrame(msg: SDKMessage): msg is SDKMessage & { parent_tool_use_id: string } {
  return (msg.type === "assistant" || msg.type === "stream_event") && typeof msg.parent_tool_use_id === "string";
}

export class BlockAssembler {
  readonly #blocks: ContentBlock[] = [];
  #text = "";
  #thinking = "";
  #signature: string | undefined;

  absorb(event: StreamEvent): void {
    switch (event.type) {
      case "thinking_signature":
        this.#signature = event.signature;
        this.#flushThinking();
        break;
      case "text":
        this.#flushThinking();
        this.#text += event.text;
        break;
      case "thinking":
        this.#flushText();
        this.#thinking += event.text;
        break;
      case "redacted_thinking":
        this.#flushText();
        this.#flushThinking();
        this.#blocks.push({ type: "redacted_thinking", data: event.data });
        break;
      case "tool_use":
        this.#flushText();
        this.#flushThinking();
        this.#blocks.push({
          type: "tool_use",
          id: event.id,
          name: event.name,
          input: event.input,
        });
        break;
      default:
        break;
    }
  }

  finish(): ContentBlock[] {
    this.#flushText();
    this.#flushThinking();
    return this.#blocks;
  }

  #flushText(): void {
    if (this.#text === "") return;
    this.#blocks.push({ type: "text", text: this.#text });
    this.#text = "";
  }

  #flushThinking(): void {
    if (this.#thinking === "") return;
    this.#blocks.push({
      type: "thinking",
      thinking: this.#thinking,
      ...(this.#signature === undefined ? {} : { signature: this.#signature }),
    });
    this.#thinking = "";
    this.#signature = undefined;
  }
}

export type AgentPrompt = AsyncIterable<SDKUserMessage>;

export type AgentQuery = (params: {
  prompt: AgentPrompt;
  options: Options;
}) => AsyncIterable<SDKMessage>;

async function* oneUserTurn(content: ContentBlock[]): AsyncIterable<SDKUserMessage> {
  yield {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
  } as SDKUserMessage;
}

function agentPrompt(plan: NativeTurnPlan): AgentPrompt {
  return oneUserTurn(plan.content);
}

const KEEPALIVE_REFUSAL = "a keepalive ping runs no tools";
const KEEPALIVE_PROMPT: ContentBlock[] = [{ type: "text", text: "." }];

export async function keepalivePlan(req: SidecarRequest, record: SessionRecord | undefined, path: string, key: string): Promise<NativeTurnPlan & { notes: SystemNote[] }> {
  if (record?.version !== SESSION_BOOK_VERSION || record.storedTranscript !== true) return await unstoredKeepalivePlan(req);
  const kept = record.pendingAssistantUuids?.at(-1);
  const store = nativeHistoryStore(path, key);
  return {
    resume: record.sessionId,
    ...(kept === undefined ? {} : { resumeSessionAt: kept }),
    fork: true,
    keptEntries: [],
    delivered: [],
    content: KEEPALIVE_PROMPT,
    sessionStore: unrecorded(store),
    notes: (record.systemNotes ?? []).map(({ anchor, text }) => ({ anchor, text })),
  };
}

async function unstoredKeepalivePlan(req: SidecarRequest): Promise<NativeTurnPlan & { notes: SystemNote[] }> {
  const limited = await limitRequestImages(req);
  const answered = limited.messages.filter((message) => message.role !== "system").at(-1)?.role === "assistant";
  const { request, notes } = splitSystemNotes(answered
    ? { ...limited, messages: [...limited.messages, { role: "user", content: KEEPALIVE_PROMPT }] }
    : limited);
  const history = throwawayHistoryStore();
  const sessionStore = unrecorded(history);
  if (request.messages.length === 1) {
    return { fork: false, keptEntries: [], delivered: [], content: request.messages[0]?.content ?? [], sessionStore, notes };
  }
  const seeded = await seedNativeHistory(request, history);
  return { resume: seeded.sessionId, fork: true, keptEntries: [], delivered: [], content: seeded.promptContent, sessionStore, notes };
}

function keepaliveSurface(req: SidecarRequest): AgentToolSurface | undefined {
  const defs = req.tools ?? [];
  if (defs.length === 0) return undefined;
  const served = servedTools(defs);
  return {
    instance: served.length === 0 ? undefined : shoreToolServer(served, new ToolNames(defs), () => Promise.reject(new Error(KEEPALIVE_REFUSAL))),
    native: nativeToolsOf(defs),
    canUseTool: () => Promise.resolve({ behavior: "deny", message: KEEPALIVE_REFUSAL }),
    maxTurns: 1,
    timeoutMs: MCP_TOOL_TIMEOUT_MS,
  };
}

async function keepaliveUsage(run: AsyncIterable<SDKMessage>, account: string): Promise<Usage> {
  for await (const msg of run) {
    captureAgentEvent(msg, account);
    if (msg.type === "stream_event" && !isNestedFrame(msg) && msg.event.type === "message_start") {
      return usageFrom(msg.event.message.usage);
    }
    if (msg.type === "result") {
      if (msg.subtype !== "success") throw new Error(`claude_agent: keepalive ping failed (${msg.subtype})`);
      return usageFrom(msg.usage);
    }
  }
  throw new Error("claude_agent: keepalive ping ended before the API reported usage");
}

export interface ClaudeAgentDeps {
  runQuery?: AgentQuery;
  bookPath?: () => string;
  planQuery?: ClaudePlanUsageQuery;
  signInQuery?: ClaudeSignInQuery;
  contextSize?: ClaudeAgentContextSize;
}

export class ClaudeAgentProvider implements SidecarProvider {
  readonly #runQuery: AgentQuery;
  readonly #bookPath: () => string;
  readonly #planQuery: ClaudePlanUsageQuery | undefined;
  readonly #contextSize: ClaudeAgentContextSize | undefined;
  readonly #signInQuery: ClaudeSignInQuery | undefined;

  constructor(deps: ClaudeAgentDeps = {}) {
    this.#runQuery = deps.runQuery ?? query;
    this.#bookPath = deps.bookPath ?? bookPath;
    this.#planQuery = deps.planQuery;
    this.#signInQuery = deps.signInQuery;
    this.#contextSize = deps.contextSize;
  }

  planLimits(account: ClaudeAccount): Promise<ClaudePlanCheck> {
    const planQuery = this.#planQuery;
    if (planQuery === undefined) return Promise.resolve({ status: "unavailable" });
    return fetchClaudePlanLimits(planQuery, claudePlanUsageEnvironment(claudeAgentEnvironment(undefined, "", account.configDir)));
  }

  signIn(configDir: string | undefined): Promise<SignInFlow> {
    const signInQuery = this.#signInQuery;
    if (signInQuery === undefined) return Promise.reject(new Error("this daemon can't sign Claude logins in"));
    return startClaudeSignIn(signInQuery, claudeAgentEnvironment(undefined, "", configDir));
  }

  async *stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const prepared = splitSystemNotes(await limitRequestImages(req));
    req = prepared.request;
    let notes: SystemNote[] = [];
    const startedAt = Date.now();
    let firstTokenAt = 0;
    const acc = newTurnAccumulator();
    let blocks = new BlockAssembler();
    const path = this.#bookPath();
    const seen: SdkTurnFacts = {
      account: accountFor(req).name, subtype: "success", assistantUuids: [], onSession: sessionNoter(req, path),
      onContextWindow: contextWindowNoter(req, this.#contextSize),
    };
    const restartRound = (): void => {
      blocks = new BlockAssembler();
      acc.text = "";
    };

    const key = conversationKey(req);
    const record = readSession(path, key);
    let plan = planTurn(record, req.messages);

    const abort = new AbortController();
    if (signal?.aborted) abort.abort();
    signal?.addEventListener("abort", () => abort.abort());
    const release = holdClaudeAccount(accountFor(req));

    try {
      if ((req.tools?.length ?? 0) > 0) {
        throw new Error("Tool-capable generation requires a tool executor; use the shared tool loop");
      }
      yield { type: "start", model: req.model };
      const native = await withNativeHistory(plan, req, path, key, record);
      plan = native;
      notes = turnNotes(record, native, req.messages, prepared.notes);

      const run = this.#runQuery({ prompt: agentPrompt(native), options: await buildOptions(req, native, abort, undefined, notes) });

      for await (const event of anthropicContentEvents(rawEventsOf(run, seen, restartRound), acc)) {
        if (firstTokenAt === 0 && marksFirstToken(event)) firstTokenAt = Date.now();
        blocks.absorb(event);
        yield event;
      }

      const finalBlocks = blocks.finish();
      if (seen.sessionId !== undefined && !isAside(req)) {
        writeSession(path, key, {
          version: SESSION_BOOK_VERSION,
          sessionId: seen.sessionId,
          entries: nextEntries(plan, record?.pendingAssistantUuids),
          storedTranscript: true,
          model: req.model,
          ...deliveredNotes(notes),
          ...(seen.assistantUuids.length === 0
            ? {}
            : {
                pendingAssistantUuids: seen.assistantUuids,
                pendingAssistantHashes: [messageHash({ role: "assistant", content: finalBlocks })],
              }),
        }, { record });
      }

      const total = Date.now() - startedAt;
      const context = lastRoundUsage(acc);
      yield {
        type: "done",
        content: acc.text,
        finish_reason: finishReasonOf(seen, acc.stopReason),
        content_blocks: finalBlocks,
        usage: seen.usage ?? acc.usage,
        ...(context === undefined ? {} : { context_usage: context }),
        timing: {
          total_ms: total,
          time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt,
        },
      };
    } catch (e) {
      abort.abort();
      discardMissingAnchor(path, key, record, plan, e);
      const launch = claudeCodeLaunchFailure(e);
      noteWhenAccountsFree(e);
      const cause = launch ?? (e instanceof ClaudeAccountRefusal ? e : undefined);
      yield {
        ...streamErrorEvent(launch ?? e, seen.usage ?? acc.usage, startedAt, firstTokenAt, Date.now),
        ...(cause === undefined ? {} : { cause }),
      };
    } finally {
      release();
    }
  }

  streamWithTools(req: SidecarRequest, phase: ToolPhase, signal?: AbortSignal, options: ToolLoopOptions = {}): AsyncIterable<StreamEvent> {
    return retryToolStream(
      (tools, abortSignal) => claudeAgentToolLoopEvents(req, tools, abortSignal, {
        runQuery: this.#runQuery,
        bookPath: this.#bookPath,
      }, options),
      phase, signal, options.retry,
    );
  }

  async #keepalive(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    const startedAt = Date.now();
    const path = this.#bookPath();
    const key = conversationKey(req);
    const plan = await keepalivePlan(req, readSession(path, key), path, key);
    const abort = new AbortController();
    if (signal?.aborted) abort.abort();
    signal?.addEventListener("abort", () => abort.abort());
    const release = holdClaudeAccount(accountFor(req));
    try {
      const run = this.#runQuery({
        prompt: agentPrompt(plan),
        options: await buildOptions(req, plan, abort, keepaliveSurface(req), plan.notes),
      });
      const usage = await keepaliveUsage(run, accountFor(req).name);
      const total = Date.now() - startedAt;
      return {
        content: "",
        content_blocks: [],
        finish_reason: "keepalive",
        usage,
        timing: { total_ms: total, time_to_first_token_ms: total },
        model: req.model,
      };
    } catch (e) {
      throw claudeCodeLaunchFailure(e) ?? e;
    } finally {
      abort.abort();
      release();
    }
  }

  async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    if (req.context?.call_type === "keepalive") return await this.#keepalive(req, signal);
    let last: StreamEvent | undefined;
    for await (const event of this.stream(req, signal)) last = event;
    if (last?.type !== "done") throw new Error(last?.type === "error" ? last.message : "claude_agent: the turn ended without a reply");
    return {
      content: last.content,
      content_blocks: (last.content_blocks ?? []) as ContentBlock[],
      finish_reason: last.finish_reason,
      usage: last.usage,
      timing: last.timing,
      model: req.model,
    };
  }
}

const MCP_TOOL_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const MCP_OUTPUT_CEILING_TOKENS = 1_000_000;

export const TOOL_BUDGET_SPENT = shippedText("tool_budget_spent");

function withBareName(event: StreamEvent, names: ToolNames): StreamEvent {
  return event.type === "tool_use" ? { ...event, name: names.bareOf(event.name) ?? event.name } : event;
}

const NATIVE_MATCHER = "^(Bash|Read)$";

export function nativeOutcome(tool: string, input: unknown, response: unknown): NativeOutcome {
  const record = (typeof response === "object" && response !== null ? response : {}) as Record<string, unknown>;
  if (tool === "Bash") {
    const parts = [record["stdout"], record["stderr"]].filter((part): part is string => typeof part === "string" && part.trim() !== "");
    return { output: parts.join("\n"), isError: record["interrupted"] === true };
  }
  const file = (typeof record["file"] === "object" && record["file"] !== null ? record["file"] : {}) as Record<string, unknown>;
  if (record["type"] === "text" && typeof file["content"] === "string") {
    const first = typeof file["startLine"] === "number" ? file["startLine"] : 1;
    return { output: file["content"].split("\n").map((line, index) => `${String(first + index)}\t${line}`).join("\n"), isError: false };
  }
  if (record["type"] === "image" && typeof file["base64"] === "string" && typeof file["type"] === "string") {
    const path = (input as { file_path?: unknown } | undefined)?.file_path;
    return { output: "", isError: false, media: [{ mime_type: file["type"], data: file["base64"], label: typeof path === "string" ? path.split("/").at(-1) ?? path : "image" }] };
  }
  return { output: typeof response === "string" ? response : JSON.stringify(response) ?? "", isError: false };
}

function hookRefusal(reason: string): SyncHookJSONOutput {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
}

function hookInput<E extends HookInput["hook_event_name"]>(input: HookInput, _event: E): Extract<HookInput, { hook_event_name: E }> {
  return input as Extract<HookInput, { hook_event_name: E }>;
}

const HOOK_TIMEOUT_SECS = MCP_TOOL_TIMEOUT_MS / 1000;

function nativeHooks(
  round: RoundLog,
  native: NativeTools,
  names: ToolNames,
  refusalNow: (toolName: string) => string | undefined,
  failed: (error: unknown) => void,
  signal: AbortSignal,
): NonNullable<Options["hooks"]> {
  const on = (hook: HookCallback): HookCallbackMatcher[] => [{ matcher: NATIVE_MATCHER, hooks: [hook], timeout: HOOK_TIMEOUT_SECS }];
  const finish = async (id: string, outcome: NativeOutcome): Promise<SyncHookJSONOutput> => {
    try {
      await round.nativeFinish(id, outcome);
    } catch (error) {
      failed(error);
    }
    return {};
  };
  return {
    PreToolUse: on(async (event) => {
      const input = hookInput(event, "PreToolUse");
      const refusal = refusalNow(input.tool_name);
      if (refusal !== undefined) return hookRefusal(refusal);
      try {
        const start = await round.nativeBegin(native, input.tool_use_id, required(names.bareOf(input.tool_name)), input.tool_input, signal);
        if ("refused" in start) return hookRefusal(start.refused);
        const changed = start.command === undefined ? {} : { updatedInput: { ...(input.tool_input as Record<string, unknown>), command: start.command } };
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", ...changed } };
      } catch (error) {
        failed(error);
        return hookRefusal(error instanceof Error ? error.message : String(error));
      }
    }),
    PostToolUse: on(async (event) => {
      const input = hookInput(event, "PostToolUse");
      return await finish(input.tool_use_id, nativeOutcome(input.tool_name, input.tool_input, input.tool_response));
    }),
    PostToolUseFailure: on(async (event) => {
      const input = hookInput(event, "PostToolUseFailure");
      return await finish(input.tool_use_id, { output: input.error, isError: true });
    }),
  };
}

class RoundLog {
  readonly #phase: ToolPhase;
  readonly #request: SidecarRequest;
  readonly #notes: SystemNote[];
  #assembler = new BlockAssembler();
  #results: ContentBlock[] = [];
  #claimed = new Set<string>();
  readonly #running = new Map<string, Extract<NativeStart, { finish: unknown }>>();
  #turn: GenerateResponse | undefined;
  #finished = false;
  #ready: Promise<void>;
  #resolveReady!: () => void;
  #failure: unknown;
  #serial: Promise<unknown> = Promise.resolve();
  #nativeMessages: { message: WireMessage; assistantRound?: number }[] = [];
  #assistantRounds = 0;
  #recordedAssistantRounds = 0;
  iterations = 0;
  stopped = false;

  constructor(phase: ToolPhase, request: SidecarRequest, notes: SystemNote[]) {
    this.#phase = phase;
    this.#request = request;
    this.#notes = notes;
    this.#ready = new Promise((resolve) => { this.#resolveReady = resolve; });
  }

  absorb(event: StreamEvent): void {
    this.#assembler.absorb(event);
  }

  async modelFinished(acc: TurnAccumulator): Promise<void> {
    if (this.#turn !== undefined) return;
    const assistantRound = this.#assistantRounds++;
    this.#turn = {
      model: this.#request.model,
      content: acc.text,
      content_blocks: this.#assembler.finish(),
      finish_reason: acc.stopReason,
      usage: { ...acc.usage },
      timing: { total_ms: 0, time_to_first_token_ms: 0 },
    };
    try {
      await this.#phase.onTurn?.(this.#turn);
      if (this.#turn.content_blocks.some((block) => block.type === "tool_use")) {
        await this.#phase.recordTurn("assistant", this.#turn.content_blocks);
        this.#nativeMessages.push({
          message: { role: "assistant", content: this.#turn.content_blocks },
          assistantRound,
        });
        this.#recordedAssistantRounds = this.#assistantRounds;
      }
    } catch (error) {
      this.#failure = error;
      throw error;
    } finally {
      this.#resolveReady();
    }
  }

  async #roundRecorded(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new Error("SDK tool run aborted");
    await Promise.race([this.#ready, new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("SDK tool run aborted")));
    })]);
    if (this.#failure !== undefined) throw this.#failure;
  }

  async runTool(bare: string, input: unknown, signal: AbortSignal): Promise<ContentBlock> {
    const run = async (): Promise<ContentBlock> => {
      await this.#roundRecorded(signal);
      const turn = this.#turn;
      const use = turn?.content_blocks.find((block) =>
        block.type === "tool_use" && block.name === bare &&
        canonicalJson(block.input) === canonicalJson(input) &&
        !this.#claimed.has(block.id));
      if (use?.type !== "tool_use") throw new Error(`SDK invoked ${bare} without a streamed tool call`);
      this.#claimed.add(use.id);
      const result = await withResultCeiling(MCP_RESULT_CEILING_CHARS, () => this.#phase.runTool({ id: use.id, name: bare, input }));
      await this.#settle(result);
      return result;
    };
    if (this.#phase.parallel !== false) return run();
    const result = this.#serial.then(run);
    this.#serial = result.catch(() => {});
    return result;
  }

  async #settle(result: ContentBlock): Promise<void> {
    this.#results.push(result);
    if (this.#results.length === this.#turn?.content_blocks.filter((block) => block.type === "tool_use").length) {
      await this.finishTools();
    }
  }

  async nativeBegin(native: NativeTools, id: string, bare: string, input: unknown, signal: AbortSignal): Promise<NativeStart> {
    await this.#roundRecorded(signal);
    if (this.#claimed.has(id) || !this.#turn?.content_blocks.some((block) => block.type === "tool_use" && block.id === id)) {
      throw new Error(`SDK invoked ${bare} without a streamed tool call`);
    }
    this.#claimed.add(id);
    const start = await native.begin({ id, name: bare, input });
    if ("refused" in start) await this.#settle({ type: "tool_result", tool_use_id: id, content: start.refused, is_error: true });
    else this.#running.set(id, start);
    return start;
  }

  async nativeFinish(id: string, outcome: NativeOutcome): Promise<void> {
    const start = required(this.#running.get(id));
    this.#running.delete(id);
    const note = await start.finish(outcome);
    if (note !== undefined) this.#notes.push({ anchor: resultAnchor(id), text: note });
    const text = [outcome.output, ...(note === undefined ? [] : [note])].filter((part) => part !== "").join("\n");
    const pictures: ContentBlock[] = (outcome.media ?? []).map((item) => ({ type: "image", source: { type: "base64", media_type: item.mime_type, data: item.data } }));
    await this.#settle({
      type: "tool_result",
      tool_use_id: id,
      content: pictures.length === 0 ? text : [...(text === "" ? [] : [{ type: "text" as const, text }]), ...pictures],
      ...(outcome.isError ? { is_error: true } : {}),
    });
  }

  async finishTools(): Promise<void> {
    if (this.#finished || this.#turn === undefined) return;
    this.#finished = true;
    this.iterations += 1;
    const results = this.#turn.content_blocks.flatMap((block) => {
      const found = this.#results.find((result) => result.type === "tool_result" && block.type === "tool_use" && result.tool_use_id === block.id);
      return found === undefined ? [] : [found];
    });
    await this.#phase.recordTurn("user", results);
    this.#nativeMessages.push({ message: { role: "user", content: results } });
    await this.#phase.afterTurn?.(this.#turn);
    const before = this.#request.messages.map((message) => message.content.length);
    try {
      await this.#phase.beforeTurn?.(this.#request);
    } catch (error) {
      if (!(error instanceof ToolLoopStop)) throw error;
      this.stopped = true;
      return;
    }
    const added = this.#request.messages
      .flatMap((message, index) => message.content.slice(before[index] ?? 0)
        .flatMap((block) => block.type === "text" ? [block.text] : []))
      .join("\n");
    this.#request.messages.splice(before.length);
    for (const [index, message] of this.#request.messages.entries()) message.content.splice(before[index] ?? message.content.length);
    const result = results.find((block) => block.type === "tool_result");
    if (added.trim() !== "" && result?.type === "tool_result") {
      this.#notes.push({ anchor: resultAnchor(result.tool_use_id), text: added });
    }
  }

  finalBlocks(): ContentBlock[] {
    return this.#assembler.finish();
  }

  nativeEntries(assistantUuids: readonly string[]): DeliveredEntry[] {
    return this.#nativeMessages.map(({ message, assistantRound }) => {
      const uuid = assistantRound === undefined ? undefined : assistantUuids[assistantRound];
      return { hash: messageHash(message), ...(uuid === undefined ? {} : { uuid }) };
    });
  }

  pendingAssistantUuids(assistantUuids: readonly string[]): string[] {
    return assistantUuids.slice(this.#recordedAssistantRounds);
  }

  get betweenRounds(): boolean {
    return this.#turn === undefined || this.#finished;
  }

  handOff(): WireMessage[] {
    const finished = this.#nativeMessages.map(({ message }) => message);
    this.#nativeMessages = [];
    this.#assistantRounds = 0;
    this.#recordedAssistantRounds = 0;
    return finished;
  }

  async abandon(): Promise<void> {
    const running = [...this.#running.values()];
    this.#running.clear();
    for (const start of running) {
      try {
        await start.finish({ output: "", isError: true });
      } catch (error) {
        shoreLog.warn(`shore: a command Claude Code ran for the character never reported back, and closing it failed: ${String(error)}`);
      }
    }
  }

  async close(acc: TurnAccumulator): Promise<void> {
    if (this.#turn !== undefined) {
      if (!this.#finished) {
        if (this.#results.length > 0) await this.finishTools();
        else await this.#phase.afterTurn?.(this.#turn);
      }
      this.#results = [];
      this.#claimed.clear();
      this.#turn = undefined;
      this.#finished = false;
      this.#ready = new Promise((resolve) => { this.#resolveReady = resolve; });
    }
    this.#assembler = new BlockAssembler();
    acc.text = "";
  }

  async finish(): Promise<void> {
    if (this.#turn !== undefined && !this.#finished) {
      if (this.#results.length > 0) await this.finishTools();
      else {
        this.#finished = true;
        await this.#phase.afterTurn?.(this.#turn);
      }
    }
  }
}

function onAccount(req: SidecarRequest, name: string): SidecarRequest {
  return req.context === undefined ? req : { ...req, context: { ...req.context, api_key_name: name } };
}

export async function* claudeAgentToolLoopEvents(
  req: SidecarRequest,
  tools: ToolPhase,
  signal?: AbortSignal,
  deps: ClaudeAgentDeps = {},
  options: ToolLoopOptions = {},
): AsyncIterable<StreamEvent> {
  const defs = req.tools ?? [];
  if (defs.length === 0) {
    yield* new ClaudeAgentProvider(deps).stream(req, signal);
    return;
  }
  req = { ...req, messages: [...req.messages] };

  const startedAt = Date.now();
  let firstTokenAt = 0;
  const acc = newTurnAccumulator();
  const path = (deps.bookPath ?? bookPath)();
  const onSession = sessionNoter(req, path);
  const onContextWindow = contextWindowNoter(req, deps.contextSize);
  let seen: SdkTurnFacts = { account: accountFor(req).name, subtype: "success", assistantUuids: [], onSession, onContextWindow };
  let spent = emptyUsage();
  const usageSoFar = (): Usage => addUsage(spent, seen.usage ?? acc.usage);
  let current = req;

  const key = conversationKey(req);
  const record = readSession(path, key);
  let plan: TurnPlan = coldStart(req.messages);

  const abort = new AbortController();
  if (signal?.aborted) abort.abort();
  signal?.addEventListener("abort", () => abort.abort());

  const native = tools.native;
  const names = new ToolNames(defs, native !== undefined);
  const nativeNames = nativeToolsOf(defs, native !== undefined);
  const served = servedTools(defs, native !== undefined);
  const notes: SystemNote[] = [];
  const round = new RoundLog(tools, req, notes);
  const cap = req.max_tool_rounds;

  let toolFailure: unknown;
  const failed = (error: unknown): void => {
    toolFailure = error;
    abort.abort();
  };
  const instance = served.length === 0 ? undefined : shoreToolServer(served, names, async (bare, input) => {
    try {
      return await round.runTool(bare, input, abort.signal);
    } catch (error) {
      failed(error);
      throw error;
    }
  });

  const refusalNow = (toolName: string): string | undefined => {
    if (names.bareOf(toolName) === undefined) return `${toolName} is not one of shore's tools`;
    if (cap !== undefined && round.iterations >= cap) return (req.texts ?? new Texts()).always("tool_budget_spent");
    const blocked = budgetBlockFor(current);
    return blocked !== undefined && blocked.login_limit !== true ? blocked.message : undefined;
  };

  const canUseTool: CanUseTool = (toolName) => {
    const refusal = refusalNow(toolName);
    return Promise.resolve(refusal === undefined ? { behavior: "allow" } : { behavior: "deny", message: refusal });
  };

  const hooks = nativeNames.length === 0 ? undefined : nativeHooks(round, required(native), names, refusalNow, failed, abort.signal);

  let release = holdClaudeAccount(accountFor(req));
  try {
    yield { type: "start", model: req.model };
    await tools.beforeTurn?.(req);
    const prepared = splitSystemNotes(await limitRequestImages(req));
    Object.assign(req, prepared.request);
    plan = planTurn(record, req.messages);
    let history = await withNativeHistory(plan, req, path, key, record);
    plan = history;
    notes.push(...turnNotes(record, history, req.messages, prepared.notes));
    const refused = new Set<string>();
    for (;;) {
      const leg = new AbortController();
      const stopLeg = (): void => { leg.abort(); };
      if (abort.signal.aborted) stopLeg();
      abort.signal.addEventListener("abort", stopLeg);
      let shell: NativeShell | undefined;
      try {
        if (hooks !== undefined) shell = await native?.shell();
        const run = (deps.runQuery ?? query)({
          prompt: agentPrompt(history),
          options: await buildOptions(current, history, leg, {
            instance,
            native: nativeNames,
            canUseTool,
            maxTurns: cap === undefined ? undefined : options.capBehavior === "stop_after_dispatch" ? Math.max(1, cap) : cap + 2,
            timeoutMs: MCP_TOOL_TIMEOUT_MS,
            ...(hooks === undefined ? {} : { hooks }),
            shell,
          }, notes),
        });

        const events = anthropicContentEvents(
          rawEventsOf(run, seen, async () => {
            if (round.stopped || (options.capBehavior === "stop_after_dispatch" && cap !== undefined && round.iterations >= cap)) {
              throw new ToolLoopStop();
            }
            await round.close(acc);
          }, () => round.modelFinished(acc)),
          acc,
        );
        for await (const streamed of events) {
          const event = withBareName(streamed, names);
          if (firstTokenAt === 0 && marksFirstToken(event)) firstTokenAt = Date.now();
          round.absorb(event);
          yield event;
        }
        break;
      } catch (e) {
        if (!(e instanceof ClaudeAccountRefusal) || toolFailure !== undefined || !round.betweenRounds) throw e;
        refused.add(seen.account);
        let next = nextClaudeAccount(refused);
        while (next !== undefined && budgetBlockFor(onAccount(current, next.name)) !== undefined) {
          refused.add(next.name);
          next = nextClaudeAccount(refused);
        }
        if (next === undefined) throw e;
        stopLeg();
        const why = e.message.replace(/^claude_agent: /, "");
        release();
        release = holdClaudeAccount(next);
        useClaudeAccount(next.name, `"${seen.account}" refused a call partway through a turn: ${why}`);
        yield { type: "provider_warning", message: `Claude account ${seen.account} refused to go on (${why}); carrying on with ${next.name}` };
        spent = usageSoFar();
        await round.close(acc);
        acc.usage = emptyUsage();
        current = { ...onAccount(current, next.name), messages: [...current.messages, ...round.handOff()] };
        seen = { account: next.name, subtype: "success", assistantUuids: [], onSession, onContextWindow };
        history = await withNativeHistory(planTurn(record, current.messages), current, path, key, record);
        plan = history;
      } finally {
        shell?.close();
      }
    }

    if (toolFailure !== undefined) throw toolFailure;
    if (round.stopped) throw new ToolLoopStop();
    await round.finish();

    if (seen.sessionId !== undefined && !isAside(req)) {
      const pendingAssistantUuids = round.pendingAssistantUuids(seen.assistantUuids);
      writeSession(path, key, {
        version: SESSION_BOOK_VERSION,
        sessionId: seen.sessionId,
        entries: [
          ...nextEntries(plan, record?.pendingAssistantUuids),
          ...round.nativeEntries(seen.assistantUuids),
        ],
        storedTranscript: true,
        model: req.model,
        ...deliveredNotes(notes),
        ...(pendingAssistantUuids.length === 0
          ? {}
          : {
              pendingAssistantUuids,
              pendingAssistantHashes: [messageHash({ role: "assistant", content: round.finalBlocks() })],
            }),
      }, { record });
    }

    const total = Date.now() - startedAt;
    const context = lastRoundUsage(acc);
    yield {
      type: "done",
      content: acc.text,
      finish_reason: options.capBehavior === "stop_after_dispatch" && cap !== undefined && round.iterations >= cap
        ? "tool_use" : finishReasonOf(seen, acc.stopReason),
      content_blocks: round.finalBlocks(),
      usage: usageSoFar(),
      ...(context === undefined ? {} : { context_usage: context }),
      timing: {
        total_ms: total,
        time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt,
      },
    };
  } catch (e) {
    if (e instanceof ToolLoopStop || toolFailure instanceof ToolLoopStop) {
      yield {
        type: "done", content: acc.text, content_blocks: round.finalBlocks(),
        finish_reason: options.capBehavior === "stop_after_dispatch" ? "tool_use" : "end_turn",
        usage: usageSoFar(),
        timing: { total_ms: Date.now() - startedAt, time_to_first_token_ms: firstTokenAt === 0 ? Date.now() - startedAt : firstTokenAt - startedAt },
      };
      return;
    }
    await round.finish();
    discardMissingAnchor(path, key, record, plan, e);
    noteWhenAccountsFree(e);
    const failure = claudeCodeLaunchFailure(e) ?? e;
    yield { ...streamErrorEvent(failure, usageSoFar(), startedAt, firstTokenAt, Date.now), cause: toolFailure ?? failure };
  } finally {
    abort.abort();
    await round.abandon();
    release();
  }
}
