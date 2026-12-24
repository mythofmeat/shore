import { Type, type Static } from "typebox";
import { Enum, F64, I64, Nullable, Omittable, Ref, U32, U64, Usize } from "../schema.ts";
import { TokenCounts } from "../types.ts";
import { ReminderView } from "./projects.ts";

export const RunningWorkKind = Enum(["message", "wake", "compaction"]);
export type RunningWorkKind = Static<typeof RunningWorkKind>;

export const RunningWork = Type.Object({
  kind: Ref(RunningWorkKind),
  character: Type.String(),
  thread: Nullable(Type.String()),
  started_at: Type.String(),
  running_secs: U64(),
});
export type RunningWork = Static<typeof RunningWork>;

export const RunningWorkList = Type.Object({ work: Type.Array(Ref(RunningWork)) });
export type RunningWorkList = Static<typeof RunningWorkList>;

export const ShutdownWindow = Type.Object({ requested_at: Type.String(), deadline: Type.String() });
export type ShutdownWindow = Static<typeof ShutdownWindow>;

export const RunningStatusReport = Type.Object({ work: Type.Array(Ref(RunningWork)), shutdown: Nullable(Ref(ShutdownWindow)) });
export type RunningStatusReport = Static<typeof RunningStatusReport>;

export const DiagnosticCountArgs = Type.Object({ count: Type.Optional(Nullable(U32())) }, { additionalProperties: false });
export type DiagnosticCountArgs = Static<typeof DiagnosticCountArgs>;

export const CallLogArgs = Type.Object({
  id: Type.Optional(Nullable(I64({ minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }))),
  count: Type.Optional(Nullable(U32())),
  call_type: Type.Optional(Nullable(Type.String())),
  character: Type.Optional(Nullable(Type.String())),
  diff: Type.Optional(Nullable(Type.Boolean())),
  against: Type.Optional(Nullable(I64({ minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }))),
  wire: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type CallLogArgs = Static<typeof CallLogArgs>;

export const DiagnosticErrorEntry = Type.Object({
  timestamp: Type.String(),
  error_type: Type.String(),
  message: Type.String(),
  context: Type.String(),
});
export type DiagnosticErrorEntry = Static<typeof DiagnosticErrorEntry>;

export const DiagnosticKeyFallbackEntry = Type.Object({
  timestamp: Type.String(),
  rid: Omittable(Type.String()),
  provider: Type.String(),
  model: Type.String(),
  character: Type.String(),
  from_key: Type.String(),
  to_key: Omittable(Type.String()),
  kind: Type.String(),
  status: Omittable(U32()),
  reason: Type.String(),
});
export type DiagnosticKeyFallbackEntry = Static<typeof DiagnosticKeyFallbackEntry>;

export const DiagnosticErrorRing = Type.Object({ count: Usize(), recent: Type.Array(Ref(DiagnosticErrorEntry)) });
export type DiagnosticErrorRing = Static<typeof DiagnosticErrorRing>;

export const DiagnosticKeyFallbackRing = Type.Object({ count: Usize(), recent: Type.Array(Ref(DiagnosticKeyFallbackEntry)) });
export type DiagnosticKeyFallbackRing = Static<typeof DiagnosticKeyFallbackRing>;

export const ErrorLogResult = Type.Object({ errors: Ref(DiagnosticErrorRing), key_fallbacks: Ref(DiagnosticKeyFallbackRing) });
export type ErrorLogResult = Static<typeof ErrorLogResult>;

export const ActivityHourClass = Enum(["peak", "trough", "normal"]);
export type ActivityHourClass = Static<typeof ActivityHourClass>;

export const ActivityStatusReport = Type.Object({
  hour_histogram: Type.Array(F64()),
  hour_classifications: Type.Array(Ref(ActivityHourClass)),
  has_sufficient_heatmap: Type.Boolean(),
  engagement_score: F64(),
  sessions_per_day: F64(),
  message_count: U64(),
});
export type ActivityStatusReport = Static<typeof ActivityStatusReport>;

export const DiagnosticIndexError = Type.Object({ error: Type.String() });
export type DiagnosticIndexError = Static<typeof DiagnosticIndexError>;

export const IndexBackgroundStatus = Type.Object({ failures: U32(), last_error: Omittable(Type.String()), retry_in_secs: Omittable(U64()) });
export type IndexBackgroundStatus = Static<typeof IndexBackgroundStatus>;

export const HistoryIndexStatus = Type.Object({ path: Type.String(), messages: Usize(), background: Ref(IndexBackgroundStatus) });
export type HistoryIndexStatus = Static<typeof HistoryIndexStatus>;

export const HistoryIndexResult = Type.Union([Ref(DiagnosticIndexError), Ref(HistoryIndexStatus)]);
export type HistoryIndexResult = Static<typeof HistoryIndexResult>;

export const McpConnectionState = Enum(["connected", "unavailable", "retrying", "invalid"]);
export type McpConnectionState = Static<typeof McpConnectionState>;

export const McpTransportKind = Enum(["stdio", "http"]);
export type McpTransportKind = Static<typeof McpTransportKind>;

export const McpStatusEntry = Type.Object({
  name: Type.String(),
  transport: Nullable(Ref(McpTransportKind)),
  state: Ref(McpConnectionState),
  connected_tools: Usize(),
  last_error: Nullable(Type.String()),
  next_retry_at: Nullable(Type.String()),
});
export type McpStatusEntry = Static<typeof McpStatusEntry>;

export const McpStatusReport = Type.Object({
  configured: Usize(),
  connected: Usize(),
  unavailable: Usize(),
  servers: Type.Array(Ref(McpStatusEntry)),
});
export type McpStatusReport = Static<typeof McpStatusReport>;

export const KeepaliveHaltReport = Type.Object({ character: Type.String(), model: Type.String(), reason: Type.String(), at: Type.String() });
export type KeepaliveHaltReport = Static<typeof KeepaliveHaltReport>;

export const DiagnosticUsage = Type.Object({
  input_tokens: U64(),
  output_tokens: U64(),
  cache_read_tokens: U64(),
  cache_write_tokens: U64(),
});
export type DiagnosticUsage = Static<typeof DiagnosticUsage>;

export const StatusReport = Type.Object({
  character: Type.String(),
  keepalive_halts: Type.Array(Ref(KeepaliveHaltReport)),
  turn_count: Usize(),
  context_tokens: Omittable(U64()),
  active_model: Nullable(Type.String()),
  config_dir: Type.String(),
  data_dir: Type.String(),
  cache_dir: Type.String(),
  pending_deferred_edit_count: Usize(),
  pending_deferred_edits: Type.Array(Type.String()),
  tokens: Ref(TokenCounts),
  reminders: Omittable(Type.Array(Ref(ReminderView))),
  activity: Nullable(Ref(ActivityStatusReport)),
  history_index: Nullable(Ref(HistoryIndexResult)),
  mcp: Omittable(Ref(McpStatusReport)),
  running: Omittable(Ref(RunningStatusReport)),
  halted_since: Omittable(Type.String()),
  sections: Type.Array(Type.String()),
});
export type StatusReport = Static<typeof StatusReport>;
