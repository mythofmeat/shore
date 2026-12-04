import { Type, type Static } from "typebox";
import { EmptyObject, Enum, F64, Nullable, Omittable, OneOf, Ref, Tagged, U16, U32, U64 } from "./schema.ts";
import { ClaudePlanWindow, HaltState, SegmentSummary, ThreadUnread } from "./operations.ts";
import { CharacterInfo, ContentBlock, ErrorCode, ImageRef, Message, StreamMetadata } from "./types.ts";

export const ServerHello = Type.Object({
  v: U32(),
  server_name: Type.String(),
  server_version: Type.Optional(Nullable(Type.String())),
  characters: Type.Array(Ref(CharacterInfo), { default: [] }),
});
export type ServerHello = Static<typeof ServerHello>;

export const HistoryDelta = Type.Object({ base_revision: U64(), after: Nullable(Type.String()) });
export type HistoryDelta = Static<typeof HistoryDelta>;

export const History = Type.Object({
  delta: Type.Optional(Nullable(Ref(HistoryDelta))),
  rid: Type.Optional(Nullable(Type.String())),
  messages: Type.Array(Ref(Message)),
  previous_segment: Type.Optional(Nullable(Ref(SegmentSummary))),
  config: Type.Unknown({ default: null }),
  selected_character: Type.Optional(Nullable(Type.String())),
  selected_thread: Type.Optional(Nullable(Type.String())),
  revision: U64({ default: 0 }),
});
export type History = Static<typeof History>;

export const Shutdown = EmptyObject();
export type Shutdown = Static<typeof Shutdown>;

export const Ping = EmptyObject();
export type Ping = Static<typeof Ping>;

export const CommandOutput = Type.Object({ rid: Type.Optional(Nullable(Type.String())), name: Type.String(), data: Type.Unknown() });
export type CommandOutput = Static<typeof CommandOutput>;

export const Error = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  code: Ref(ErrorCode),
  message: Type.String(),
  retry_after_ms: Type.Optional(Nullable(U64())),
});
export type Error = Static<typeof Error>;

export const StreamStart = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  regen: Type.Boolean({ default: false }),
  replaces: Type.Optional(Type.Array(Type.String())),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type StreamStart = Static<typeof StreamStart>;

export const StreamChunk = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  text: Type.String(),
  content_type: Type.String({ default: "text" }),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type StreamChunk = Static<typeof StreamChunk>;

export const StreamEnd = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  msg_id: Type.Optional(Nullable(Type.String())),
  revision: Omittable(U64()),
  content: Type.String(),
  terminal_content_blocks: Type.Optional(Nullable(Type.Array(Ref(ContentBlock)))),
  metadata: Ref(StreamMetadata),
  finish_reason: Type.Optional(Type.String()),
  is_final: Type.Boolean({ default: true }),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type StreamEnd = Static<typeof StreamEnd>;

export const Phase = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  phase: Type.String(),
  model: Type.Optional(Nullable(Type.String())),
});
export type Phase = Static<typeof Phase>;

export const NewMessage = Type.Object({
  revision: U64({ default: 0 }),
  character: Type.Optional(Nullable(Type.String())),
  thread: Type.Optional(Nullable(Type.String())),
  rid: Type.Optional(Nullable(Type.String())),
  ...Message.properties,
});
export type NewMessage = Static<typeof NewMessage>;

export const ToolCall = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  tool_id: Type.String(),
  tool_name: Type.String(),
  input: Type.Unknown(),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type ToolCall = Static<typeof ToolCall>;

export const ToolResult = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  tool_id: Type.String(),
  tool_name: Type.String(),
  output: Type.String(),
  images: Type.Optional(Type.Array(Ref(ImageRef))),
  is_error: Type.Boolean({ default: false }),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type ToolResult = Static<typeof ToolResult>;

export const SendImage = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  path: Type.String(),
  caption: Type.Optional(Nullable(Type.String())),
  data: Type.Optional(Nullable(Type.String())),
  subagent: Type.Optional(Nullable(Type.String())),
  task_id: Type.Optional(Nullable(Type.String())),
});
export type SendImage = Static<typeof SendImage>;

export const CacheWarning = Type.Object({ expected_tokens: U32(), message: Type.String() });
export type CacheWarning = Static<typeof CacheWarning>;

export const ThreadsChanged = Type.Object({ character: Type.String(), thread: Type.String() });
export type ThreadsChanged = Static<typeof ThreadsChanged>;

export const ProviderWarning = Type.Object({ rid: Type.Optional(Nullable(Type.String())), message: Type.String() });
export type ProviderWarning = Static<typeof ProviderWarning>;

export const ProviderFallbackWarning = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  provider: Type.String(),
  from_key: Type.String(),
  to_key: Type.String(),
  kind: Type.String(),
  status: Type.Optional(Nullable(U16())),
  message: Type.String(),
});
export type ProviderFallbackWarning = Static<typeof ProviderFallbackWarning>;

export const UsageWarning = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  budget: Type.String(),
  message: Type.String(),
  current_cost: F64(),
  cost_limit: F64(),
  percent_used: F64(),
  crossed_warn_at: Type.Array(F64()),
  period: Type.String(),
  period_start: Type.String(),
  reset_at: Type.String(),
  reset_at_display: Type.String({ default: "" }),
  scope: Type.Optional(Nullable(Type.String())),
});
export type UsageWarning = Static<typeof UsageWarning>;

export const PlanLimitWarning = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  window: Ref(ClaudePlanWindow),
  limit: Type.String(),
  message: Type.String(),
  percent_used: F64(),
  crossed_warn_at: Type.Array(F64()),
  limit_at: F64(),
  over_limit: Type.Boolean(),
  resets_at: Type.String(),
  resets_at_display: Type.String({ default: "" }),
});
export type PlanLimitWarning = Static<typeof PlanLimitWarning>;

export const ConfigWarning = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  path: Type.String(),
  character: Type.Optional(Nullable(Type.String())),
  message: Type.String(),
});
export type ConfigWarning = Static<typeof ConfigWarning>;

export const RequestOutcome = Enum(["completed", "failed", "cancelled", "superseded"]);
export type RequestOutcome = Static<typeof RequestOutcome>;

export const RequestAccepted = Type.Object({ rid: Type.String() });
export type RequestAccepted = Static<typeof RequestAccepted>;

export const RequestFinished = Type.Object({ rid: Type.String(), outcome: Ref(RequestOutcome), error: Type.Optional(Nullable(Ref(Error))) });
export type RequestFinished = Static<typeof RequestFinished>;

export const ServerMessage = OneOf([
  Tagged("type", "hello", ServerHello),
  Tagged("type", "history", History),
  Tagged("type", "shutdown", Shutdown),
  Tagged("type", "ping", Ping),
  Tagged("type", "command_output", CommandOutput),
  Tagged("type", "error", Error),
  Tagged("type", "stream_start", StreamStart),
  Tagged("type", "stream_chunk", StreamChunk),
  Tagged("type", "stream_end", StreamEnd),
  Tagged("type", "phase", Phase),
  Tagged("type", "new_message", NewMessage),
  Tagged("type", "tool_call", ToolCall),
  Tagged("type", "tool_result", ToolResult),
  Tagged("type", "send_image", SendImage),
  Tagged("type", "cache_warning", CacheWarning),
  Tagged("type", "provider_warning", ProviderWarning),
  Tagged("type", "provider_fallback_warning", ProviderFallbackWarning),
  Tagged("type", "usage_warning", UsageWarning),
  Tagged("type", "plan_limit_warning", PlanLimitWarning),
  Tagged("type", "config_warning", ConfigWarning),
  Tagged("type", "request_accepted", RequestAccepted),
  Tagged("type", "request_finished", RequestFinished),
  Tagged("type", "threads_changed", ThreadsChanged),
  Tagged("type", "thread_unread", ThreadUnread),
  Tagged("type", "halt_changed", HaltState),
]);
export type ServerMessage = Static<typeof ServerMessage>;
