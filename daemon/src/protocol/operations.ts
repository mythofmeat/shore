import { Type, type Static } from "typebox";
import { Const, Defaulted, Dict, EmptyObject, Enum, F64, I64, Nullable, Omittable, OneOf, Ref, type Requests, Responses, Tagged, Tuple, U32, U64, Usize } from "./schema.ts";
import { CharacterInfo, ImageRef, Message, Role, TokenCounts } from "./types.ts";

export const PayloadVersion1 = Const(1);
export type PayloadVersion1 = Static<typeof PayloadVersion1>;

export const ProviderRefreshSucceeded = Type.Literal(true);
export type ProviderRefreshSucceeded = Static<typeof ProviderRefreshSucceeded>;

export const ProviderRefreshFailed = Type.Literal(false);
export type ProviderRefreshFailed = Static<typeof ProviderRefreshFailed>;

export const OperationCategory = Enum(["Application", "Characters", "Threads", "Conversation", "Providers", "Configuration", "Models", "Diagnostics", "Memory", "Tools", "Usage"]);
export type OperationCategory = Static<typeof OperationCategory>;

export const OperationScope = Enum(["global", "selection", "character", "optional_character"]);
export type OperationScope = Static<typeof OperationScope>;

export const OperationPrerequisite = Enum(["threads", "autonomy", "keepalive", "session_activation", "compaction", "tool_execution", "ledger", "archive"]);
export type OperationPrerequisite = Static<typeof OperationPrerequisite>;

export const OperationEffect = Enum(["read", "workspace_write", "history_write", "selection", "model_selection", "provider_discovery", "config_write", "runtime_write", "provider_call"]);
export type OperationEffect = Static<typeof OperationEffect>;

export const OperationConfirmation = Enum(["none", "archive", "delete", "execute"]);
export type OperationConfirmation = Static<typeof OperationConfirmation>;

export const OperationChoices = Enum(["characters", "threads", "models", "providers", "config_keys", "subagents", "model_settings", "tools"]);
export type OperationChoices = Static<typeof OperationChoices>;

export const OperationField = Type.Object({
  label: Type.String(),
  hint: Omittable(Type.String()),
  choices: Omittable(Ref(OperationChoices)),
  multiline: Omittable(Type.Boolean()),
  secret: Omittable(Type.Boolean()),
});
export type OperationField = Static<typeof OperationField>;

export const OperationScalar = Type.Union([Type.Boolean(), Type.String(), F64(), Type.Null()]);
export type OperationScalar = Static<typeof OperationScalar>;

export const OperationCondition = OneOf([
  Type.Object({ kind: Type.Literal("equals"), field: Type.String(), value: Ref(OperationScalar) }),
  Type.Object({ kind: Type.Literal("absent"), field: Type.String() }),
]);
export type OperationCondition = Static<typeof OperationCondition>;

export const OperationPolicy = Type.Object({
  condition: Ref(OperationCondition),
  effects: Type.Array(Ref(OperationEffect)),
  confirmation: Ref(OperationConfirmation),
});
export type OperationPolicy = Static<typeof OperationPolicy>;

export const OperationDescriptor = Type.Object({
  name: Type.String(),
  label: Type.String(),
  category: Ref(OperationCategory),
  scope: Ref(OperationScope),
  prerequisites: Type.Array(Ref(OperationPrerequisite)),
  effects: Type.Array(Ref(OperationEffect)),
  confirmation: Ref(OperationConfirmation),
  policies: Omittable(Type.Array(Ref(OperationPolicy))),
  fields: Dict(Ref(OperationField)),
  input: Type.Unknown(),
  output: Type.Unknown(),
  available: Omittable(Type.Boolean()),
});
export type OperationDescriptor = Static<typeof OperationDescriptor>;

export const OperationCatalogue = Type.Object({
  operations: Type.Array(Ref(OperationDescriptor)),
  requests: Type.Array(Ref(OperationDescriptor), { default: [] }),
});
export type OperationCatalogue = Static<typeof OperationCatalogue>;

export const ConfigKind = Enum(["boolean", "string", "integer", "float", "duration", "enum", "list", "map", "table", "unknown"]);
export type ConfigKind = Static<typeof ConfigKind>;

export const ConfigSource = Enum(["chat_models", "tools", "subagents", "characters", "providers"]);
export type ConfigSource = Static<typeof ConfigSource>;

export const ConfigWidth = Enum(["usize", "u32", "u64"]);
export type ConfigWidth = Static<typeof ConfigWidth>;

export const ConfigSchemaEntry = Type.Object({
  key: Type.String(),
  kind: Ref(ConfigKind),
  item_kind: Omittable(Ref(ConfigKind)),
  width: Omittable(Ref(ConfigWidth)),
  type: Type.String(),
  settable: Type.Boolean(),
  optional: Type.Boolean(),
  restart_required: Type.Boolean(),
  secret: Type.Boolean(),
  values: Type.Array(Type.String()),
  source: Omittable(Ref(ConfigSource)),
  key_source: Omittable(Ref(ConfigSource)),
  description: Omittable(Type.String()),
});
export type ConfigSchemaEntry = Static<typeof ConfigSchemaEntry>;

export const ExportCharacterArgs = Type.Object({
  character: Type.String(),
  output: Type.Optional(Type.String()),
}, { additionalProperties: false });
export type ExportCharacterArgs = Static<typeof ExportCharacterArgs>;

export const ImportCharacterArgs = Type.Object({ archive: Type.String() }, { additionalProperties: false });
export type ImportCharacterArgs = Static<typeof ImportCharacterArgs>;

export const DeleteCharacterArgs = Type.Object({
  character: Type.String(),
  confirm: Type.String(),
  archive: Type.Optional(Type.String()),
}, { additionalProperties: false });
export type DeleteCharacterArgs = Static<typeof DeleteCharacterArgs>;

export const ExportCharacterResult = Type.Object({
  character: Type.String(),
  archive: Type.String(),
  bytes: Usize(),
  live: Type.Boolean(),
  call_diagnostics: Type.String(),
  external_memory: Type.String(),
  transfer: Omittable(Type.String()),
});
export type ExportCharacterResult = Static<typeof ExportCharacterResult>;

export const ExportBackupArgs = Type.Object({
  base: Type.Optional(Type.String()),
  include_secrets: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type ExportBackupArgs = Static<typeof ExportBackupArgs>;

export const BackupExported = Type.Object({
  characters: Type.Array(Type.String()),
  archive: Type.String(),
  bytes: Usize(),
  transfer: Type.String(),
  files: Usize({ default: 0 }),
  files_sent: Usize({ default: 0 }),
  blocks: Usize({ default: 0 }),
  blocks_sent: Usize({ default: 0 }),
  secrets_left_out: Omittable(Type.Boolean()),
});
export type BackupExported = Static<typeof BackupExported>;

export const ImportArchiveArgs = Type.Object({ transfer: Type.String() }, { additionalProperties: false });
export type ImportArchiveArgs = Static<typeof ImportArchiveArgs>;

export const ArchiveImported = Type.Object({
  characters: Type.Array(Type.String()),
  skipped: Type.Array(Type.String()),
  restored: Type.Array(Type.String()),
  kept: Type.Array(Type.String()),
  secrets_left_out: Omittable(Type.Boolean()),
});
export type ArchiveImported = Static<typeof ArchiveImported>;

export const ImportCharacterResult = Type.Object({
  character: Type.String(),
  archive: Type.String(),
  imported: Type.Boolean(),
  external_memory: Type.String(),
});
export type ImportCharacterResult = Static<typeof ImportCharacterResult>;

export const DeleteCharacterResult = Type.Object({
  character: Type.String(),
  deleted: Type.Boolean(),
  removed: Type.Array(Type.String()),
  archive: Nullable(Type.String()),
});
export type DeleteCharacterResult = Static<typeof DeleteCharacterResult>;

export const UsageDimension = Enum(["model", "provider", "call_type", "kind", "api_key", "cost_source", "trigger"]);
export type UsageDimension = Static<typeof UsageDimension>;

export const UsageBudgetPeriod = Enum(["hour", "day", "week", "month"]);
export type UsageBudgetPeriod = Static<typeof UsageBudgetPeriod>;

export const UsageBudgetAction = Enum(["warn", "block", "pause_background", "pause_wakes"]);
export type UsageBudgetAction = Static<typeof UsageBudgetAction>;

export const UsageBudgetLevel = Enum(["ok", "warning", "over_limit"]);
export type UsageBudgetLevel = Static<typeof UsageBudgetLevel>;

export const UsageCacheState = Enum(["cold", "warm"]);
export type UsageCacheState = Static<typeof UsageCacheState>;

export const NanoGptAccountState = Enum(["active", "grace", "inactive"]);
export type NanoGptAccountState = Static<typeof NanoGptAccountState>;

export const ClaudePlanWindow = Enum(["five_hour", "seven_day"]);
export type ClaudePlanWindow = Static<typeof ClaudePlanWindow>;

export const UsageArgs = Type.Object({
  last: Type.Optional(Nullable(Type.String())),
  character: Type.Optional(Nullable(Type.String())),
  provider: Type.Optional(Nullable(Type.String())),
  api_key: Type.Optional(Nullable(Type.String())),
  model: Type.Optional(Nullable(Type.String())),
  call_type: Type.Optional(Nullable(Type.String())),
  group_by: Type.Optional(Nullable(Ref(UsageDimension))),
  budget: Type.Optional(Nullable(Type.Boolean())),
  anomalies: Type.Optional(Nullable(Type.Boolean())),
  export_csv: Type.Optional(Nullable(Type.Boolean())),
  export_tsv: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type UsageArgs = Static<typeof UsageArgs>;

export const UsageTotals = Type.Object({
  call_count: Usize(),
  total_input: Usize(),
  total_output: Usize(),
  total_cache_read: Usize(),
  total_cache_write: Usize(),
  total_cost: F64(),
});
export type UsageTotals = Static<typeof UsageTotals>;

export const UsageSummaryRow = Type.Object({ provider: Type.String(), model: Type.String(), ...UsageTotals.properties });
export type UsageSummaryRow = Static<typeof UsageSummaryRow>;

export const GroupedUsageRow = Type.Object({ group: Type.String(), ...UsageTotals.properties });
export type GroupedUsageRow = Static<typeof GroupedUsageRow>;

export const UsageCostSource = Type.Object({ cost_source: Type.String(), calls: Usize(), unpriced_calls: Usize(), total_cost: F64() });
export type UsageCostSource = Static<typeof UsageCostSource>;

export const UsageAnomalyCount = Type.Object({ anomaly: Type.String(), calls: Usize(), cache_write_tokens: Usize() });
export type UsageAnomalyCount = Static<typeof UsageAnomalyCount>;

export const UsageCacheCoverage = Type.Object({
  state: Type.String(),
  reason: Nullable(Type.String()),
  calls: Usize(),
  cache_read_tokens: Usize(),
  cache_write_tokens: Usize(),
});
export type UsageCacheCoverage = Static<typeof UsageCacheCoverage>;

export const UsageCacheHealth = Type.Object({ character: Type.String(), state: Ref(UsageCacheState), streak: Usize() });
export type UsageCacheHealth = Static<typeof UsageCacheHealth>;

export const UsageCallAttempts = Type.Object({ pending: Usize(), unresolved: Usize(), estimated_cost_at_risk: F64() });
export type UsageCallAttempts = Static<typeof UsageCallAttempts>;

export const UsageAnomaly = Type.Object({
  ts: Type.String(),
  character: Type.String(),
  model: Type.String(),
  call_type: Type.String(),
  anomaly: Nullable(Type.String()),
  cache_read_tokens: Usize(),
  cache_write_tokens: Usize(),
});
export type UsageAnomaly = Static<typeof UsageAnomaly>;

export const UsageBudgetFilters = Type.Object({
  character: Nullable(Type.String()),
  provider: Nullable(Type.String()),
  api_key: Nullable(Type.String()),
  model: Nullable(Type.String()),
  call_type: Nullable(Type.String()),
  usage_kind: Type.Array(Type.String()),
});
export type UsageBudgetFilters = Static<typeof UsageBudgetFilters>;

export const UsagePace = Type.Object({
  period: Ref(UsageBudgetPeriod),
  window_start: Type.String(),
  window_end: Type.String(),
  allowance: F64(),
  base_allowance: F64(),
  rollover: F64(),
  debt_adjustment: F64(),
  current_cost: F64(),
  remaining: F64(),
  percent_used: F64(),
  periods_remaining: Usize(),
  status: Ref(UsageBudgetLevel),
  action: Ref(UsageBudgetAction),
  effective_action: Ref(UsageBudgetAction),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  over_limit: Type.Boolean(),
});
export type UsagePace = Static<typeof UsagePace>;

export const UsageBudget = Type.Object({
  name: Type.String(),
  period: Ref(UsageBudgetPeriod),
  period_start: Type.String(),
  period_end: Type.String(),
  reset_at: Type.String(),
  timezone: Type.String(),
  current_cost: F64(),
  cost_limit: F64(),
  percent_used: F64(),
  status: Ref(UsageBudgetLevel),
  action: Ref(UsageBudgetAction),
  effective_action: Ref(UsageBudgetAction),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  over_limit: Type.Boolean(),
  compaction_allowed_over_budget: Type.Boolean(),
  filters: Ref(UsageBudgetFilters),
  pace: Type.Optional(Ref(UsagePace)),
});
export type UsageBudget = Static<typeof UsageBudget>;

export const RateLimitSnapshot = Type.Object({
  requests_remaining: Type.Optional(F64()),
  requests_limit: Type.Optional(F64()),
  input_tokens_remaining: Type.Optional(F64()),
  input_tokens_limit: Type.Optional(F64()),
  output_tokens_remaining: Type.Optional(F64()),
  output_tokens_limit: Type.Optional(F64()),
  resets_at: Type.Optional(Type.String()),
});
export type RateLimitSnapshot = Static<typeof RateLimitSnapshot>;

export const UsageRateLimitReading = Type.Object({ host: Type.String(), observed_at: Type.String(), ...RateLimitSnapshot.properties });
export type UsageRateLimitReading = Static<typeof UsageRateLimitReading>;

export const NanoGptWeeklyInputTokens = Type.Object({ used: F64(), remaining: F64(), limit: F64(), resetAt: Type.String() });
export type NanoGptWeeklyInputTokens = Static<typeof NanoGptWeeklyInputTokens>;

export const NanoGptRouting = Type.Object({ recommendedMode: Type.Optional(Type.String()) });
export type NanoGptRouting = Static<typeof NanoGptRouting>;

export const NanoGptSubscriptionState = Type.Object({
  version: Ref(PayloadVersion1),
  fetched_at: Type.String(),
  active: Type.Boolean(),
  state: Ref(NanoGptAccountState),
  weeklyInputTokens: Type.Optional(Ref(NanoGptWeeklyInputTokens)),
  routing: Type.Optional(Ref(NanoGptRouting)),
});
export type NanoGptSubscriptionState = Static<typeof NanoGptSubscriptionState>;

export const ClaudePlanLimit = Type.Object({
  window: Ref(ClaudePlanWindow),
  percent_used: F64(),
  resets_at: Nullable(Type.String()),
  status: Ref(UsageBudgetLevel),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  limit_at: F64(),
  action: Ref(UsageBudgetAction),
  over_limit: Type.Boolean(),
});
export type ClaudePlanLimit = Static<typeof ClaudePlanLimit>;

export const ClaudeAccountWindow = Type.Object({ window: Ref(ClaudePlanWindow), percent_used: F64(), resets_at: Nullable(Type.String()) });
export type ClaudeAccountWindow = Static<typeof ClaudeAccountWindow>;

export const ClaudeAccountState = Enum(["ok", "limited", "out", "unknown"]);
export type ClaudeAccountState = Static<typeof ClaudeAccountState>;

export const ClaudeAccountReport = Type.Object({
  name: Type.String(),
  in_use: Type.Boolean(),
  state: Ref(ClaudeAccountState),
  detail: Type.String(),
  email: Nullable(Type.String()),
  subscription_type: Nullable(Type.String()),
  windows: Type.Array(Ref(ClaudeAccountWindow)),
  login_command: Type.Optional(Type.String()),
});
export type ClaudeAccountReport = Static<typeof ClaudeAccountReport>;

export const ClaudePlanLimitsReport = Type.Object({
  updated_at: Type.String(),
  subscription_type: Nullable(Type.String()),
  windows: Type.Array(Ref(ClaudePlanLimit)),
  account: Type.Optional(Type.String()),
  accounts: Type.Array(Ref(ClaudeAccountReport), { default: [] }),
});
export type ClaudePlanLimitsReport = Static<typeof ClaudePlanLimitsReport>;

export const UsageSummaryReport = Type.Object({
  period: Type.String(),
  period_since: Type.Optional(Type.String()),
  timezone: Type.String(),
  summary: Type.Array(Ref(UsageSummaryRow)),
  cache_health: Type.Array(Ref(UsageCacheHealth)),
  anomaly_count_7d: Usize(),
  anomaly_counts_7d: Type.Array(Ref(UsageAnomalyCount)),
  cache_coverage: Type.Array(Ref(UsageCacheCoverage)),
  cost_sources: Type.Array(Ref(UsageCostSource)),
  rate_limits: Type.Array(Ref(UsageRateLimitReading)),
  nanogpt_subscription: Nullable(Ref(NanoGptSubscriptionState)),
  claude_plan_limits: Nullable(Ref(ClaudePlanLimitsReport)),
  call_attempts: Ref(UsageCallAttempts),
  budgets: Type.Array(Ref(UsageBudget)),
});
export type UsageSummaryReport = Static<typeof UsageSummaryReport>;

export const UsageGroupedReport = Type.Object({
  dimension: Ref(UsageDimension),
  period: Type.String(),
  period_since: Type.Optional(Type.String()),
  summary: Type.Array(Ref(GroupedUsageRow)),
});
export type UsageGroupedReport = Static<typeof UsageGroupedReport>;

export const UsageBudgetReport = Type.Object({
  timezone: Type.String(),
  budgets: Type.Array(Ref(UsageBudget)),
  call_attempts: Ref(UsageCallAttempts),
  claude_plan_limits: Type.Optional(Ref(ClaudePlanLimitsReport)),
});
export type UsageBudgetReport = Static<typeof UsageBudgetReport>;

export const UsageAnomaliesReport = Type.Object({ anomalies: Type.Array(Ref(UsageAnomaly)) });
export type UsageAnomaliesReport = Static<typeof UsageAnomaliesReport>;

export const UsageExportReport = Type.Object({ data: Type.String() });
export type UsageExportReport = Static<typeof UsageExportReport>;

export const UsageResult = OneOf([
  Tagged("mode", "summary", UsageSummaryReport),
  Tagged("mode", "summary_by", UsageGroupedReport),
  Tagged("mode", "budget", UsageBudgetReport),
  Tagged("mode", "anomalies", UsageAnomaliesReport),
  Tagged("mode", "csv", UsageExportReport),
  Tagged("mode", "tsv", UsageExportReport),
]);
export type UsageResult = Static<typeof UsageResult>;

export const RunToolArgs = Type.Object({
  tool: Type.String({ minLength: 1 }),
  input: Type.Optional(Dict(Type.Unknown())),
  pairs: Type.Optional(Dict(Type.String())),
  raw: Type.Optional(Nullable(Type.Boolean())),
  describe: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type RunToolArgs = Static<typeof RunToolArgs>;

export const ToolKind = Enum(["builtin", "subagent", "mcp"]);
export type ToolKind = Static<typeof ToolKind>;

export const ToolDescriptionMode = Enum(["tool_definition"]);
export type ToolDescriptionMode = Static<typeof ToolDescriptionMode>;

export const ToolDescription = Type.Object({
  mode: Ref(ToolDescriptionMode),
  tool: Type.String(),
  kind: Ref(ToolKind),
  enabled: Type.Boolean(),
  description: Type.String(),
  input_schema: Dict(Type.Unknown()),
});
export type ToolDescription = Static<typeof ToolDescription>;

export const NestedToolCall = Type.Object({
  tool: Type.String(),
  subagent: Nullable(Type.String()),
  ok: Type.Boolean(),
  input: Type.String(),
  output: Type.String(),
});
export type NestedToolCall = Static<typeof NestedToolCall>;

export const ToolRunReport = Type.Object({
  tool: Type.String(),
  character: Type.String(),
  kind: Ref(ToolKind),
  enabled: Type.Boolean(),
  input: Dict(Type.Unknown()),
  ok: Type.Boolean(),
  rejected: Type.Boolean(),
  duration_ms: F64({ minimum: 0 }),
  output: Type.String(),
  truncated: Type.Boolean(),
  result_chars: Usize(),
  raw: Nullable(Type.String()),
  calls: Type.Array(Ref(NestedToolCall)),
  images: Type.Optional(Type.Array(Ref(ImageRef))),
});
export type ToolRunReport = Static<typeof ToolRunReport>;

export const RunToolResult = Type.Union([Ref(ToolDescription), Ref(ToolRunReport)]);
export type RunToolResult = Static<typeof RunToolResult>;

export const CompactArgs = Type.Object({
  dry_run: Type.Optional(Nullable(Type.Boolean())),
  keep_turns: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
}, { additionalProperties: false });
export type CompactArgs = Static<typeof CompactArgs>;

export const SegmentAction = Enum(["list", "show", "find", "exclude", "include", "label", "note"]);
export type SegmentAction = Static<typeof SegmentAction>;

export const SegmentMutation = Enum(["exclude", "include", "label", "note"]);
export type SegmentMutation = Static<typeof SegmentMutation>;

export const SegmentsArgs = Type.Object({
  action: Type.Optional(Nullable(Ref(SegmentAction))),
  index: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
  value: Type.Optional(Nullable(Type.String())),
  msg_ids: Type.Optional(Nullable(Type.Array(Type.String()))),
  thread: Type.Optional(Nullable(Type.String())),
  auto: Type.Optional(Nullable(Type.Boolean())),
  replace: Type.Optional(Nullable(Type.Boolean())),
  model: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type SegmentsArgs = Static<typeof SegmentsArgs>;

export const SegmentSummary = Type.Object({
  index: U64(),
  first_message_at: Nullable(Type.String()),
  last_message_at: Nullable(Type.String()),
  compacted_at: Type.String(),
  turn_count: Usize(),
  excluded: Type.Boolean(),
  label: Nullable(Type.String()),
  note: Nullable(Type.String()),
  memory_before: Nullable(Type.String()),
  memory_after: Nullable(Type.String()),
});
export type SegmentSummary = Static<typeof SegmentSummary>;

export const SegmentsListing = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  segments: Type.Array(Ref(SegmentSummary)),
  count: Usize(),
});
export type SegmentsListing = Static<typeof SegmentsListing>;

export const SegmentInspection = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  segment: Ref(SegmentSummary),
  messages: Type.Array(Ref(Message)),
});
export type SegmentInspection = Static<typeof SegmentInspection>;

export const SegmentChanged = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  action: Ref(SegmentMutation),
  segment: Ref(SegmentSummary),
  skipped: Omittable(Type.Boolean()),
});
export type SegmentChanged = Static<typeof SegmentChanged>;

export const MessageCopy = Type.Object({ thread: Type.String(), segment: Nullable(U64()), excluded: Type.Boolean() });
export type MessageCopy = Static<typeof MessageCopy>;

export const FoundMessage = Type.Object({ msg_id: Type.String(), copies: Type.Array(Ref(MessageCopy)) });
export type FoundMessage = Static<typeof FoundMessage>;

export const SegmentsFound = Type.Object({ character: Type.String(), found: Type.Array(Ref(FoundMessage)) });
export type SegmentsFound = Static<typeof SegmentsFound>;

export const SegmentsResult = Type.Union([Ref(SegmentsListing), Ref(SegmentInspection), Ref(SegmentChanged), Ref(SegmentsFound)]);
export type SegmentsResult = Static<typeof SegmentsResult>;

export const CompactionReport = OneOf([
  Type.Object({
    status: Type.Literal("rotated"),
    character: Type.String(),
    compacted_turns: Usize(),
    retained_turns: Usize(),
    dry_run: Type.Boolean(),
  }),
]);
export type CompactionReport = Static<typeof CompactionReport>;

export const RunningWorkKind = Enum(["message", "wake"]);
export type RunningWorkKind = Static<typeof RunningWorkKind>;

export const RunningWork = Type.Object({
  kind: Ref(RunningWorkKind),
  character: Type.String(),
  thread: Nullable(Type.String()),
  started_at: Type.String(),
  running_secs: U64(),
});
export type RunningWork = Static<typeof RunningWork>;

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

export const TranscriptSource = Enum(["wake"]);
export type TranscriptSource = Static<typeof TranscriptSource>;

export const TranscriptArgs = Type.Object({
  source: Type.Optional(Nullable(Ref(TranscriptSource))),
  count: Type.Optional(Nullable(U32())),
}, { additionalProperties: false });
export type TranscriptArgs = Static<typeof TranscriptArgs>;

export const SubagentTraceArgs = Type.Object({
  ids: Type.Optional(Nullable(Type.Array(Type.String()))),
  count: Type.Optional(Nullable(U32())),
}, { additionalProperties: false });
export type SubagentTraceArgs = Static<typeof SubagentTraceArgs>;

export const WakeEventKind = Enum(["tick_fired", "call_failed", "message_sent", "message_skipped", "tool_use", "dormant", "wake", "timeout", "dormant_ping", "budget_paused", "recap_written", "recap_missing"]);
export type WakeEventKind = Static<typeof WakeEventKind>;

export const WakeEvent = Type.Object({ timestamp: Type.String(), kind: Ref(WakeEventKind), detail: Type.String() });
export type WakeEvent = Static<typeof WakeEvent>;

export const WakeLogResult = Type.Object({ events: Type.Array(Ref(WakeEvent)) });
export type WakeLogResult = Static<typeof WakeLogResult>;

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

export const AutonomyState = Enum(["Active", "Dormant"]);
export type AutonomyState = Static<typeof AutonomyState>;

export const ActivityHourClass = Enum(["peak", "trough", "normal"]);
export type ActivityHourClass = Static<typeof ActivityHourClass>;

export const AutonomyStatusReport = Type.Object({
  state: Ref(AutonomyState),
  wakes_without_user: U64(),
  dormant_after_wakes: U64(),
  last_user_at: Omittable(Type.String()),
  seconds_since_user: Omittable(U64()),
  dormant_after_idle_time_secs: U64(),
  recent_events: Type.Array(Ref(WakeEvent)),
});
export type AutonomyStatusReport = Static<typeof AutonomyStatusReport>;

export const TriggerStatusReport = Type.Object({ name: Type.String(), does: Type.String(), status: Type.String() });
export type TriggerStatusReport = Static<typeof TriggerStatusReport>;

export const NextWakeReport = Type.Object({ trigger: Type.String(), thread: Omittable(Type.String()), at: Type.String() });
export type NextWakeReport = Static<typeof NextWakeReport>;

export const AskedWakeReport = Type.Object({ thread: Type.String(), does: Type.String(), status: Type.String() });
export type AskedWakeReport = Static<typeof AskedWakeReport>;

export const TriggersStatusReport = Type.Object({
  enabled: Type.Boolean(),
  next_wake: Omittable(Ref(NextWakeReport)),
  triggers: Type.Array(Ref(TriggerStatusReport)),
  not_running: Type.Array(Type.String()),
  asked: Type.Array(Ref(AskedWakeReport), { default: [] }),
});
export type TriggersStatusReport = Static<typeof TriggersStatusReport>;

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
  autonomy: Nullable(Ref(AutonomyStatusReport)),
  triggers: Omittable(Ref(TriggersStatusReport)),
  activity: Nullable(Ref(ActivityStatusReport)),
  history_index: Nullable(Ref(HistoryIndexResult)),
  mcp: Omittable(Ref(McpStatusReport)),
  running: Omittable(Ref(RunningStatusReport)),
  halted_since: Omittable(Type.String()),
  sections: Type.Array(Type.String()),
});
export type StatusReport = Static<typeof StatusReport>;

export const CallSummary = Type.Object({
  id: I64(),
  call_id: Type.String(),
  ts: Type.String(),
  call_type: Nullable(Type.String()),
  character: Nullable(Type.String()),
  model: Nullable(Type.String()),
  provider: Nullable(Type.String()),
  finish_reason: Nullable(Type.String()),
  usage: Ref(DiagnosticUsage),
  duration_ms: Nullable(F64()),
  error: Nullable(Type.String()),
  request_bytes: U64(),
  response_bytes: U64(),
});
export type CallSummary = Static<typeof CallSummary>;

export const CallDetail = Type.Object({ request: Type.Unknown(), response: Type.Unknown(), ...CallSummary.properties });
export type CallDetail = Static<typeof CallDetail>;

export const HttpExchange = Type.Object({
  id: I64(),
  call_id: Type.String(),
  seq: Usize(),
  ts: Type.String(),
  character: Nullable(Type.String()),
  call_type: Nullable(Type.String()),
  rid: Nullable(Type.String()),
  method: Type.String(),
  url: Type.String(),
  status: Nullable(U32()),
  status_text: Nullable(Type.String()),
  duration_ms: Nullable(F64()),
  error: Nullable(Type.String()),
  request_bytes: U64(),
  response_bytes: U64(),
  request_headers: Omittable(Type.Array(Tuple([Type.String(), Type.String()]))),
  response_headers: Omittable(Type.Array(Tuple([Type.String(), Type.String()]))),
  request_body: Type.Optional(Type.Unknown()),
  response_body: Type.Optional(Type.Unknown()),
});
export type HttpExchange = Static<typeof HttpExchange>;

export const PayloadDiffOperation = Enum(["equal", "added", "removed"]);
export type PayloadDiffOperation = Static<typeof PayloadDiffOperation>;

export const CallDiffSource = Enum(["wire", "internal"]);
export type CallDiffSource = Static<typeof CallDiffSource>;

export const PayloadDiffCounts = Type.Object({ equal: U64(), added: U64(), removed: U64() });
export type PayloadDiffCounts = Static<typeof PayloadDiffCounts>;

export const PayloadDiffEntry = Type.Object({
  op: Ref(PayloadDiffOperation),
  hash: Type.String(),
  bytes: U64(),
  text: Nullable(Type.String()),
});
export type PayloadDiffEntry = Static<typeof PayloadDiffEntry>;

export const CallDiff = Type.Object({
  from_payload: I64(),
  to_payload: I64(),
  from_call: I64(),
  to_call: I64(),
  source: Ref(CallDiffSource),
  chunks: Ref(PayloadDiffCounts),
  bytes: Ref(PayloadDiffCounts),
  entries: Type.Array(Ref(PayloadDiffEntry)),
});
export type CallDiff = Static<typeof CallDiff>;

export const CallListing = Type.Object({ enabled: Type.Boolean(), entries: Type.Array(Ref(CallSummary)) });
export type CallListing = Static<typeof CallListing>;

export const CallInspection = Type.Object({
  enabled: Type.Boolean(),
  call: Ref(CallDetail),
  wire: Type.Array(Ref(HttpExchange)),
  diff: Omittable(Ref(CallDiff)),
});
export type CallInspection = Static<typeof CallInspection>;

export const CallLogResult = Type.Union([Ref(CallListing), Ref(CallInspection)]);
export type CallLogResult = Static<typeof CallLogResult>;

export const TranscriptRow = Type.Object({
  id: I64(),
  ts: Type.String(),
  source: Type.String(),
  character: Nullable(Type.String()),
  call_type: Nullable(Type.String()),
  iteration: Usize(),
  model: Nullable(Type.String()),
  provider: Nullable(Type.String()),
  finish_reason: Nullable(Type.String()),
  usage: Ref(DiagnosticUsage),
  entry: Type.Unknown(),
});
export type TranscriptRow = Static<typeof TranscriptRow>;

export const TranscriptResult = Type.Object({
  enabled: Type.Boolean(),
  source: Ref(TranscriptSource),
  character: Omittable(Type.String()),
  entries: Type.Array(Ref(TranscriptRow)),
});
export type TranscriptResult = Static<typeof TranscriptResult>;

export const StoredSubagentTrace = Type.Object({
  ts: Type.String(),
  subagent: Type.String(),
  parent_tool_use_id: Type.String(),
  rid: Omittable(Type.String()),
  model: Type.String(),
  messages: Type.Array(Ref(Message)),
  messages_expired: Omittable(Type.Boolean()),
  result: Omittable(Type.String()),
  error: Omittable(Type.String()),
});
export type StoredSubagentTrace = Static<typeof StoredSubagentTrace>;

export const SubagentTraceResult = Type.Object({
  character: Type.String(),
  requested_ids: Omittable(Type.Array(Type.String())),
  entries: Type.Array(Ref(StoredSubagentTrace)),
});
export type SubagentTraceResult = Static<typeof SubagentTraceResult>;

export const WakeControlStatus = Enum(["queued", "dormant", "active"]);
export type WakeControlStatus = Static<typeof WakeControlStatus>;

export const WakeControlResult = Type.Object({ status: Ref(WakeControlStatus), character: Type.String(), warning: Omittable(Type.String()) });
export type WakeControlResult = Static<typeof WakeControlResult>;

export const PresenceArgs = Type.Object({
  on: Type.Optional(Type.Array(Type.String())),
  off: Type.Optional(Type.Array(Type.String())),
  clear: Type.Optional(Type.Boolean()),
  forget: Type.Optional(Type.Array(Type.String())),
}, { additionalProperties: false });
export type PresenceArgs = Static<typeof PresenceArgs>;

export const PresenceStatus = Type.Object({ status: Type.String(), set_at: Type.String() });
export type PresenceStatus = Static<typeof PresenceStatus>;

export const PresenceResult = Type.Object({ statuses: Type.Array(Ref(PresenceStatus)), history: Type.Array(Type.String()) });
export type PresenceResult = Static<typeof PresenceResult>;

export const HaltArgs = Type.Object({ on: Omittable(Type.Boolean()) }, { additionalProperties: false });
export type HaltArgs = Static<typeof HaltArgs>;

export const HaltState = Type.Object({ halted: Type.Boolean(), since: Omittable(Type.String()) });
export type HaltState = Static<typeof HaltState>;

export const KeepaliveRequestSource = Enum(["cached_last_request", "rebuilt_from_disk"]);
export type KeepaliveRequestSource = Static<typeof KeepaliveRequestSource>;

export const KeepalivePingDetail = Type.Object({
  character: Type.String(),
  source: Ref(KeepaliveRequestSource),
  input_tokens: U64(),
  cache_read_tokens: U64(),
  cache_creation_tokens: U64(),
  note: Type.String(),
});
export type KeepalivePingDetail = Static<typeof KeepalivePingDetail>;

export const KeepalivePingSkipped = Type.Object({ character: Type.String(), reason: Type.String() });
export type KeepalivePingSkipped = Static<typeof KeepalivePingSkipped>;

export const KeepalivePingResult = OneOf([
  Tagged("status", "skipped", KeepalivePingSkipped),
  Tagged("status", "warm", KeepalivePingDetail),
  Tagged("status", "cold", KeepalivePingDetail),
]);
export type KeepalivePingResult = Static<typeof KeepalivePingResult>;

export const ScheduledKeepalivePing = Type.Object({ interval_secs: U64(), next_ping_at: Type.String(), seconds_until_ping: I64() });
export type ScheduledKeepalivePing = Static<typeof ScheduledKeepalivePing>;

export const PrimedKeepalivePing = Type.Object({
  input_tokens: U64(),
  cache_read_tokens: U64(),
  cache_creation_tokens: U64(),
  wrote_cache: Type.Boolean(),
  ...ScheduledKeepalivePing.properties,
});
export type PrimedKeepalivePing = Static<typeof PrimedKeepalivePing>;

export const KeepaliveActivationDetail = Type.Object({ detail: Type.String() });
export type KeepaliveActivationDetail = Static<typeof KeepaliveActivationDetail>;

export const KeepaliveActivation = OneOf([
  Tagged("status", "unavailable", KeepaliveActivationDetail),
  Type.Object({ status: Type.Literal("off") }),
  Tagged("status", "resumed", ScheduledKeepalivePing),
  Tagged("status", "primed", PrimedKeepalivePing),
  Tagged("status", "skipped", KeepaliveActivationDetail),
  Tagged("status", "failed", KeepaliveActivationDetail),
]);
export type KeepaliveActivation = Static<typeof KeepaliveActivation>;

export const SessionActivated = Type.Object({
  character: Type.String(),
  registered: Type.Boolean(),
  keepalive: Ref(KeepaliveActivation),
  triggers: Nullable(Ref(AutonomyState)),
});
export type SessionActivated = Static<typeof SessionActivated>;

export const BackgroundModelTarget = Enum(["all", "wake"]);
export type BackgroundModelTarget = Static<typeof BackgroundModelTarget>;

export const ModelPreferenceScope = Enum(["character", "global"]);
export type ModelPreferenceScope = Static<typeof ModelPreferenceScope>;

export const ListModelsArgs = Type.Object({
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
  favorites_only: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ListModelsArgs = Static<typeof ListModelsArgs>;

export const FavoriteModelArgs = Type.Object({
  name: Type.String(),
  favorite: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type FavoriteModelArgs = Static<typeof FavoriteModelArgs>;

export const ModelInfoArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ModelInfoArgs = Static<typeof ModelInfoArgs>;

export const SwitchModelArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type SwitchModelArgs = Static<typeof SwitchModelArgs>;

export const ResetModelArgs = Type.Object({
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ResetModelArgs = Static<typeof ResetModelArgs>;

export const ModelSettingsArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  key: Type.Optional(Nullable(Type.String())),
  overview: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ModelSettingsArgs = Static<typeof ModelSettingsArgs>;

export const SetModelSettingArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  key: Type.String(),
  scope: Type.Optional(Nullable(Ref(ModelPreferenceScope))),
  value: Type.Optional(Type.Unknown()),
}, { additionalProperties: false });
export type SetModelSettingArgs = Static<typeof SetModelSettingArgs>;

export const ModelSource = Enum(["static", "discovered", "favorite"]);
export type ModelSource = Static<typeof ModelSource>;

export const ModelSummary = Type.Object({
  name: Type.String(),
  qualified_name: Type.String(),
  sdk: Type.String(),
  model_id: Type.String(),
  source: Ref(ModelSource),
  hidden: Type.Boolean(),
  favorite: Type.Boolean(),
  subscription_included: Omittable(Type.Boolean()),
});
export type ModelSummary = Static<typeof ModelSummary>;

export const ModelRole = Type.Object({ role: Type.String(), model: Nullable(Type.String()), source: Nullable(Type.String()) });
export type ModelRole = Static<typeof ModelRole>;

export const ModelListing = Type.Object({
  models: Dict(Type.Array(Ref(ModelSummary))),
  active: Nullable(Type.String()),
  roles: Type.Array(Ref(ModelRole)),
  include_hidden: Type.Boolean(),
  favorites_only: Type.Boolean(),
  favorite_count: Usize(),
  hidden_count: Usize(),
});
export type ModelListing = Static<typeof ModelListing>;

export const ModelFavorite = Type.Object({
  qualified_name: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  favorite: Type.Boolean(),
  changed: Type.Boolean(),
  favorites: Type.Array(Type.String()),
});
export type ModelFavorite = Static<typeof ModelFavorite>;

export const ModelSettingKind = Enum(["number", "u32", "boolean", "string", "duration", "duration_or_off", "json_object"]);
export type ModelSettingKind = Static<typeof ModelSettingKind>;

export const ModelSettingApplicability = Enum(["always", "honored", "ignored", "rejected"]);
export type ModelSettingApplicability = Static<typeof ModelSettingApplicability>;

export const ModelSettingEditor = OneOf([Type.Object({ kind: Type.Literal("slider"), min: F64(), max: F64(), step: F64() })]);
export type ModelSettingEditor = Static<typeof ModelSettingEditor>;

export const ModelSettingSchemaEntry = Type.Object({
  key: Type.String(),
  kind: Ref(ModelSettingKind),
  applicability: Ref(ModelSettingApplicability),
  suggestions: Type.Array(Type.String()),
  allow_custom: Type.Boolean(),
  editor: Omittable(Ref(ModelSettingEditor)),
});
export type ModelSettingSchemaEntry = Static<typeof ModelSettingSchemaEntry>;

export const ModelInfoResult = Type.Object({
  name: Type.String(),
  qualified_name: Type.String(),
  category: Type.String(),
  provider_key: Type.String(),
  sdk: Type.String(),
  model_id: Type.String(),
  api_key_env: Nullable(Type.String()),
  base_url: Nullable(Type.String()),
  max_context_tokens: Nullable(F64()),
  max_output_tokens: Nullable(F64()),
  temperature: Nullable(F64()),
  top_p: Nullable(F64()),
  reasoning_budget_tokens: Nullable(F64()),
  gemini_thinking_mode: Nullable(Type.String()),
  max_tool_rounds: Nullable(F64()),
  reasoning_effort: Nullable(Type.String()),
  cache_ttl: Nullable(Type.String()),
  cache_keepalive: Nullable(Type.String()),
  cache_keepalive_pings: Nullable(F64()),
  reasoning_replay: Nullable(Type.String()),
  zai_clear_reasoning: Nullable(Type.Boolean()),
  supports_images: Nullable(Type.Boolean()),
  openrouter_routing: Type.Unknown(),
  effective_sampler: Omittable(Dict(Type.Unknown())),
  scopes: Omittable(Dict(Nullable(Type.String()))),
});
export type ModelInfoResult = Static<typeof ModelInfoResult>;

export const ModelInvalidated = Type.Object({ cached_request: Omittable(Type.Boolean()) });
export type ModelInvalidated = Static<typeof ModelInvalidated>;

export const ModelActive = Type.Object({ active: Nullable(Type.String()) });
export type ModelActive = Static<typeof ModelActive>;

export const ModelSelected = Type.Object({
  active: Type.String(),
  qualified_name: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  changed: Type.Boolean(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type ModelSelected = Static<typeof ModelSelected>;

export const CharacterModelSelected = Type.Object({ shadowed_by_thread: Type.Optional(Nullable(Type.String())), ...ModelSelected.properties });
export type CharacterModelSelected = Static<typeof CharacterModelSelected>;

export const RoleModelSelected = Type.Object({
  role: Type.String(),
  config_key: Type.String(),
  cleared: Type.Array(Type.String()),
  file: Type.String(),
  restart_required: Type.Array(Type.String()),
  ...ModelSelected.properties,
});
export type RoleModelSelected = Static<typeof RoleModelSelected>;

export const ModelSwitchResult = OneOf([
  Tagged("target", "current", ModelActive),
  Tagged("target", "thread", ModelSelected),
  Tagged("target", "character", CharacterModelSelected),
  Tagged("target", "role", RoleModelSelected),
]);
export type ModelSwitchResult = Static<typeof ModelSwitchResult>;

export const ThreadModelReset = Type.Object({
  active: Nullable(Type.String()),
  reset_to: Type.String(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type ThreadModelReset = Static<typeof ThreadModelReset>;

export const CharacterModelReset = Type.Object({
  active: Nullable(Type.String()),
  previous_provider: Nullable(Type.String()),
  previous_model_id: Nullable(Type.String()),
  reset_to: Type.String(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type CharacterModelReset = Static<typeof CharacterModelReset>;

export const RoleModelReset = Type.Object({
  active: Nullable(Type.String()),
  role: Type.String(),
  cleared: Type.Array(Type.String()),
  source: Nullable(Type.String()),
  file: Nullable(Type.String()),
  reset_to: Type.String(),
  roles: Type.Array(Ref(ModelRole)),
});
export type RoleModelReset = Static<typeof RoleModelReset>;

export const ModelResetResult = OneOf([
  Tagged("target", "thread", ThreadModelReset),
  Tagged("target", "character", CharacterModelReset),
  Tagged("target", "role", RoleModelReset),
]);
export type ModelResetResult = Static<typeof ModelResetResult>;

export const ModelSettingChanged = Type.Object({
  changed: Type.Boolean(),
  scope: Ref(ModelPreferenceScope),
  model: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  key: Type.String(),
  value: Type.Unknown(),
  subagent: Omittable(Type.String()),
  applies_to: Omittable(Type.String()),
  background_task: Omittable(Ref(BackgroundModelTarget)),
  invalidated: Omittable(Ref(ModelInvalidated)),
  warning: Omittable(Type.String()),
});
export type ModelSettingChanged = Static<typeof ModelSettingChanged>;

export const SavedModelSetting = Type.Object({ key: Type.String(), value: Type.Unknown(), scope: Ref(ModelPreferenceScope) });
export type SavedModelSetting = Static<typeof SavedModelSetting>;

export const ModelOverviewRole = Type.Object({
  role: Type.String(),
  flag: Type.String(),
  model: Nullable(Type.String()),
  source: Nullable(Type.String()),
  inherited: Type.Boolean(),
  settings: Type.Array(Ref(SavedModelSetting)),
  error: Nullable(Type.String()),
});
export type ModelOverviewRole = Static<typeof ModelOverviewRole>;

export const ModelSettingsOverview = Type.Object({
  overview: Type.Boolean(),
  character: Nullable(Type.String()),
  roles: Type.Array(Ref(ModelOverviewRole)),
  inherited_count: Usize(),
});
export type ModelSettingsOverview = Static<typeof ModelSettingsOverview>;

export const ModelSettingsDetail = Type.Object({
  model: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  subagent: Omittable(Type.String()),
  applies_to: Omittable(Type.String()),
  key: Omittable(Type.String()),
  effective_sampler: Dict(Type.Unknown()),
  saved_global: Nullable(Dict(Type.Unknown())),
  saved_character: Nullable(Dict(Type.Unknown())),
  setting_schema: Type.Array(Ref(ModelSettingSchemaEntry)),
  scopes: Dict(Nullable(Type.String())),
});
export type ModelSettingsDetail = Static<typeof ModelSettingsDetail>;

export const ModelSettingsResult = Type.Union([Ref(ModelSettingsOverview), Ref(ModelSettingsDetail)]);
export type ModelSettingsResult = Static<typeof ModelSettingsResult>;

export const ConfigSources = Type.Object({
  chat_models: Type.Array(Type.String()),
  tools: Type.Array(Type.String()),
  subagents: Type.Array(Type.String()),
  characters: Type.Array(Type.String()),
  providers: Type.Array(Type.String()),
});
export type ConfigSources = Static<typeof ConfigSources>;

export const ConfigSchemaResult = Type.Object({ schema: Type.Array(Ref(ConfigSchemaEntry)), sources: Ref(ConfigSources) });
export type ConfigSchemaResult = Static<typeof ConfigSchemaResult>;

export const ConfigArgs = Type.Object({
  key: Type.Optional(Nullable(Type.String())),
  value: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ConfigArgs = Static<typeof ConfigArgs>;

export const ConfigReloadArgs = Type.Object({
  apply: Type.Optional(Nullable(Type.Boolean())),
  refresh_prompts: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ConfigReloadArgs = Static<typeof ConfigReloadArgs>;

export const ConfigView = Type.Object({ key: Omittable(Type.String()), config: Type.Unknown(), defaults: Type.Unknown() });
export type ConfigView = Static<typeof ConfigView>;

export const ConfigInvalidated = Type.Object({
  merged_character_configs: Omittable(Type.Boolean()),
  character_discovery: Omittable(Type.Boolean()),
  removed_character_engines: Omittable(Usize()),
});
export type ConfigInvalidated = Static<typeof ConfigInvalidated>;

export const ConfigSetResult = Type.Object({
  set: Type.String(),
  value: Type.Unknown(),
  previous: Type.Unknown(),
  file: Type.String(),
  action: Type.String(),
  restart_required: Type.Array(Type.String()),
  masked_by_preference: Nullable(Type.String()),
  invalidated: Omittable(Ref(ConfigInvalidated)),
});
export type ConfigSetResult = Static<typeof ConfigSetResult>;

export const ConfigResult = Type.Union([Ref(ConfigSetResult), Ref(ConfigView)]);
export type ConfigResult = Static<typeof ConfigResult>;

export const ConfigCheckResult = Type.Object({
  valid: Type.Boolean(),
  warnings: Type.Array(Type.String()),
  info: Type.Array(Type.String()),
  config_dir: Type.String(),
  data_dir: Type.String(),
  cache_dir: Type.String(),
  chat_models: Usize(),
  providers: Usize(),
});
export type ConfigCheckResult = Static<typeof ConfigCheckResult>;

export const ConfigReloadResult = Type.Object({
  applied: Type.Boolean(),
  config_path: Type.String(),
  character: Nullable(Type.String()),
  changed_prompt_files: Type.Array(Type.String()),
  prompts_refreshed: Omittable(Type.Boolean()),
  restart_required: Omittable(Type.Array(Type.String())),
  invalidated: Omittable(Ref(ConfigInvalidated)),
});
export type ConfigReloadResult = Static<typeof ConfigReloadResult>;

export const ToolAccess = Type.Object({ tool: Type.String(), main: Type.Boolean(), subagents: Type.Array(Type.String()) });
export type ToolAccess = Static<typeof ToolAccess>;

export const SubagentAccess = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  tools: Type.Array(Type.String()),
  model: Nullable(Type.String()),
});
export type SubagentAccess = Static<typeof SubagentAccess>;

export const ToolAccessResult = Type.Object({
  tools: Type.Array(Ref(ToolAccess)),
  subagents: Type.Array(Ref(SubagentAccess)),
  mcp: Type.Array(Type.String()),
  warnings: Type.Array(Type.String()),
});
export type ToolAccessResult = Static<typeof ToolAccessResult>;

export const TextOwner = Enum(["shore", "yours", "off", "cli"]);
export type TextOwner = Static<typeof TextOwner>;

export const TextValue = Type.Object({ name: Type.String(), about: Type.String() });
export type TextValue = Static<typeof TextValue>;

export const TextEntry = Type.Object({
  name: Type.String(),
  place: Type.String(),
  group: Type.String({ default: "" }),
  owner: Ref(TextOwner),
  required: Type.Boolean(),
  wording: Nullable(Type.String()),
  shipped: Type.String(),
  file: Nullable(Type.String()),
  error: Nullable(Type.String()),
  values: Type.Array(Ref(TextValue)),
  changed: Type.Boolean(),
  previous: Nullable(Type.String()),
});
export type TextEntry = Static<typeof TextEntry>;

export const TextListing = Type.Object({ texts: Type.Array(Ref(TextEntry)) });
export type TextListing = Static<typeof TextListing>;

export const ProviderArgs = Type.Object({ provider: Type.String() }, { additionalProperties: false });
export type ProviderArgs = Static<typeof ProviderArgs>;

export const ProviderModelsArgs = Type.Object({
  provider: Type.String(),
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ProviderModelsArgs = Static<typeof ProviderModelsArgs>;

export const ProviderKeyStatus = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  warn_on_fallback: Type.Boolean(),
  env_set: Type.Boolean(),
});
export type ProviderKeyStatus = Static<typeof ProviderKeyStatus>;

export const CredentialKind = Enum(["api_key", "env", "login", "none"]);
export type CredentialKind = Static<typeof CredentialKind>;

export const CredentialStanding = Enum(["works", "invalid", "over_quota", "signed_out", "missing", "not_checked"]);
export type CredentialStanding = Static<typeof CredentialStanding>;

export const CredentialSelection = Enum(["order", "room"]);
export type CredentialSelection = Static<typeof CredentialSelection>;

export const CredentialLimit = Type.Object({
  cost_usd: F64(),
  period: Ref(UsageBudgetPeriod),
  spent_usd: F64(),
  at_limit: Type.Boolean(),
  resets_at: Type.String(),
});
export type CredentialLimit = Static<typeof CredentialLimit>;

export const CredentialUsage = Type.Object({ cost_usd: F64(), calls: Usize(), since: Type.String() });
export type CredentialUsage = Static<typeof CredentialUsage>;

export const CredentialWindow = Type.Object({
  window: Type.String(),
  label: Type.String(),
  percent_used: F64(),
  resets_at: Nullable(Type.String()),
  limit: F64(),
  limit_set: Type.Boolean(),
  at_limit: Type.Boolean(),
});
export type CredentialWindow = Static<typeof CredentialWindow>;

export const CredentialStatus = Type.Object({
  name: Type.String(),
  kind: Ref(CredentialKind),
  enabled: Type.Boolean(),
  standing: Ref(CredentialStanding),
  detail: Nullable(Type.String()),
  hint: Nullable(Type.String()),
  env: Nullable(Type.String()),
  checked_at: Nullable(Type.String()),
  pinned: Type.Boolean(),
  in_use: Type.Boolean(),
  warn_on_fallback: Type.Boolean(),
  limit: Nullable(Ref(CredentialLimit)),
  usage: Nullable(Ref(CredentialUsage)),
  login_command: Omittable(Type.String()),
  windows: Type.Array(Ref(CredentialWindow), { default: [] }),
  plan: Omittable(Type.String()),
});
export type CredentialStatus = Static<typeof CredentialStatus>;

export const ProviderCacheStatus = Type.Object({
  present: Type.Boolean(),
  models: Usize(),
  visible: Usize(),
  hidden: Usize(),
  fetched_at: Nullable(Type.String()),
});
export type ProviderCacheStatus = Static<typeof ProviderCacheStatus>;

export const ProviderStatus = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  sdk: Type.String(),
  base_url: Nullable(Type.String()),
  discovery_enabled: Type.Boolean(),
  keys: Type.Array(Ref(ProviderKeyStatus)),
  ignore_models: Type.Array(Type.String()),
  subscription: Type.Boolean(),
  no_auth: Type.Boolean(),
  selection: Ref(CredentialSelection),
  pinned: Nullable(Type.String()),
  credential_kind: Omittable(Ref(CredentialKind)),
  selection_detail: Omittable(Type.String()),
  credentials: Type.Array(Ref(CredentialStatus)),
  cache: Ref(ProviderCacheStatus),
});
export type ProviderStatus = Static<typeof ProviderStatus>;

export const ProviderListing = Type.Object({ providers: Type.Array(Ref(ProviderStatus)) });
export type ProviderListing = Static<typeof ProviderListing>;

export const ProviderPreset = Type.Object({
  name: Type.String(),
  sdk: Type.String(),
  base_url: Nullable(Type.String()),
  credential_kind: Ref(CredentialKind),
  api_key_env: Nullable(Type.String()),
  discover: Type.Boolean(),
  configured: Type.Boolean(),
});
export type ProviderPreset = Static<typeof ProviderPreset>;

export const ProviderPresetListing = Type.Object({ presets: Type.Array(Ref(ProviderPreset)), sdks: Type.Array(Type.String()) });
export type ProviderPresetListing = Static<typeof ProviderPresetListing>;

export const AddProviderArgs = Type.Object({
  name: Type.String(),
  sdk: Omittable(Type.String()),
  base_url: Omittable(Type.String()),
  no_auth: Omittable(Type.Boolean()),
  discover: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type AddProviderArgs = Static<typeof AddProviderArgs>;

export const UpdateProviderArgs = Type.Object({
  provider: Type.String(),
  enabled: Omittable(Type.Boolean()),
  sdk: Type.Optional(Nullable(Type.String())),
  base_url: Type.Optional(Nullable(Type.String())),
  discover: Omittable(Type.Boolean()),
  ignore_models: Omittable(Type.Array(Type.String())),
  subscription: Omittable(Type.Boolean()),
  no_auth: Omittable(Type.Boolean()),
  setting: Omittable(Type.String()),
  value: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type UpdateProviderArgs = Static<typeof UpdateProviderArgs>;

export const ProviderChanged = Type.Object({ provider: Ref(ProviderStatus), message: Type.String(), file: Type.String() });
export type ProviderChanged = Static<typeof ProviderChanged>;

export const ProviderRemoved = Type.Object({ provider: Type.String(), keys_removed: Usize(), limits_removed: Usize(), file: Type.String() });
export type ProviderRemoved = Static<typeof ProviderRemoved>;

export const AddCredentialArgs = Type.Object({
  provider: Type.String(),
  name: Omittable(Type.String()),
  secret: Omittable(Type.String()),
  env: Omittable(Type.String()),
  no_check: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type AddCredentialArgs = Static<typeof AddCredentialArgs>;

export const UpdateCredentialArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  enabled: Omittable(Type.Boolean()),
  rename: Omittable(Type.String()),
  secret: Omittable(Type.String()),
  warn_on_fallback: Omittable(Type.Boolean()),
  no_check: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type UpdateCredentialArgs = Static<typeof UpdateCredentialArgs>;

export const CredentialArgs = Type.Object({ provider: Type.String(), credential: Type.String() }, { additionalProperties: false });
export type CredentialArgs = Static<typeof CredentialArgs>;

export const OrderCredentialsArgs = Type.Object({ provider: Type.String(), order: Type.Array(Type.String()) }, { additionalProperties: false });
export type OrderCredentialsArgs = Static<typeof OrderCredentialsArgs>;

export const SelectCredentialArgs = Type.Object({
  provider: Type.String(),
  credential: Defaulted(Nullable(Type.String())),
}, { additionalProperties: false });
export type SelectCredentialArgs = Static<typeof SelectCredentialArgs>;

export const CredentialWindowLimit = Type.Object({ window: Type.String(), limit: Defaulted(Nullable(F64())) }, { additionalProperties: false });
export type CredentialWindowLimit = Static<typeof CredentialWindowLimit>;

export const SetCredentialLimitArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  cost_usd: Type.Optional(Nullable(F64())),
  period: Omittable(Ref(UsageBudgetPeriod)),
  windows: Omittable(Type.Array(Ref(CredentialWindowLimit))),
}, { additionalProperties: false });
export type SetCredentialLimitArgs = Static<typeof SetCredentialLimitArgs>;

export const StartSignInArgs = Type.Object({
  provider: Type.String(),
  credential: Omittable(Type.String()),
  add: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type StartSignInArgs = Static<typeof StartSignInArgs>;

export const SignInStarted = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  url: Type.String(),
  expires_at: Type.String(),
  message: Type.String(),
});
export type SignInStarted = Static<typeof SignInStarted>;

export const FinishSignInArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  code: Type.String(),
}, { additionalProperties: false });
export type FinishSignInArgs = Static<typeof FinishSignInArgs>;

export const SignInCancelled = Type.Object({ provider: Type.String(), credential: Type.String(), message: Type.String() });
export type SignInCancelled = Static<typeof SignInCancelled>;

export const CredentialTested = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  ok: Type.Boolean(),
  standing: Ref(CredentialStanding),
  detail: Type.String(),
  model_count: Nullable(Usize()),
});
export type CredentialTested = Static<typeof CredentialTested>;

export const DiscoveredModelSource = Enum(["discovered"]);
export type DiscoveredModelSource = Static<typeof DiscoveredModelSource>;

export const StaticModelSource = Enum(["static"]);
export type StaticModelSource = Static<typeof StaticModelSource>;

export const ProviderDiscoveredModel = Type.Object({
  source: Ref(DiscoveredModelSource),
  model_id: Type.String(),
  display_name: Nullable(Type.String()),
  sdk: Type.String(),
  owned_by: Nullable(Type.String()),
  context_length: Nullable(U64()),
  max_output_tokens: Nullable(U64()),
  supports_tools: Nullable(Type.Boolean()),
  supports_images: Nullable(Type.Boolean()),
  supports_reasoning: Nullable(Type.Boolean()),
  supports_prompt_cache: Nullable(Type.Boolean()),
  subscription_included: Omittable(Type.Boolean()),
  subscription_input_multiplier: Omittable(F64()),
  discovered_at: Type.String(),
});
export type ProviderDiscoveredModel = Static<typeof ProviderDiscoveredModel>;

export const ProviderStaticModel = Type.Object({
  source: Ref(StaticModelSource),
  name: Type.String(),
  qualified_name: Type.String(),
  model_id: Type.String(),
  sdk: Type.String(),
  max_output_tokens: Nullable(U64()),
});
export type ProviderStaticModel = Static<typeof ProviderStaticModel>;

export const ProviderModelCache = Type.Object({ fetched_at: Nullable(Type.String()), model_count: Usize() });
export type ProviderModelCache = Static<typeof ProviderModelCache>;

export const ProviderModelListing = Type.Object({
  provider: Type.String(),
  discovered: Type.Array(Ref(ProviderDiscoveredModel)),
  hidden: Type.Array(Ref(ProviderDiscoveredModel)),
  static: Type.Array(Ref(ProviderStaticModel)),
  include_hidden: Type.Boolean(),
  cache: Ref(ProviderModelCache),
});
export type ProviderModelListing = Static<typeof ProviderModelListing>;

export const ProviderRefreshed = Type.Object({
  provider: Type.String(),
  model_count: Usize(),
  fetched_at: Type.String(),
  cache_path: Type.String(),
});
export type ProviderRefreshed = Static<typeof ProviderRefreshed>;

export const ProviderRefreshResult = Type.Union([
  Type.Object({ ok: Ref(ProviderRefreshSucceeded), ...ProviderRefreshed.properties }),
  Type.Object({ provider: Type.String(), ok: Ref(ProviderRefreshFailed), error: Type.String() }),
]);
export type ProviderRefreshResult = Static<typeof ProviderRefreshResult>;

export const ProviderSkipReason = Enum(["disabled", "discovery disabled"]);
export type ProviderSkipReason = Static<typeof ProviderSkipReason>;

export const ProviderSkipped = Type.Object({ provider: Type.String(), reason: Ref(ProviderSkipReason) });
export type ProviderSkipped = Static<typeof ProviderSkipped>;

export const ProvidersRefreshed = Type.Object({ results: Type.Array(Ref(ProviderRefreshResult)), skipped: Type.Array(Ref(ProviderSkipped)) });
export type ProvidersRefreshed = Static<typeof ProvidersRefreshed>;

export const ConversationLogArgs = Type.Object({
  turns: Type.Optional(Nullable(U64())),
  count: Type.Optional(Nullable(U64())),
  role: Type.Optional(Ref(Role)),
  segment: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
}, { additionalProperties: false });
export type ConversationLogArgs = Static<typeof ConversationLogArgs>;

export const HistoryPageArgs = Type.Object({
  turns: Type.Optional(Nullable(U64())),
  count: Type.Optional(Nullable(U64())),
  role: Type.Optional(Ref(Role)),
  segment: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
  before: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
}, { additionalProperties: false });
export type HistoryPageArgs = Static<typeof HistoryPageArgs>;

export const GetMessageArgs = Type.Object({ ref: Type.String(), role: Type.Optional(Ref(Role)) }, { additionalProperties: false });
export type GetMessageArgs = Static<typeof GetMessageArgs>;

export const EditMessageArgs = Type.Object({ ref: Type.String(), content: Type.String() }, { additionalProperties: false });
export type EditMessageArgs = Static<typeof EditMessageArgs>;

export const MessageReferences = Type.Union([Type.String(), Type.Array(Type.String())]);
export type MessageReferences = Static<typeof MessageReferences>;

export const DeleteMessagesArgs = Type.Object({ refs: Ref(MessageReferences) }, { additionalProperties: false });
export type DeleteMessagesArgs = Static<typeof DeleteMessagesArgs>;

export const DeleteWakeArgs = Type.Object({ ref: Type.String() }, { additionalProperties: false });
export type DeleteWakeArgs = Static<typeof DeleteWakeArgs>;

export const ListAlternativesArgs = Type.Object({ ref: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type ListAlternativesArgs = Static<typeof ListAlternativesArgs>;

export const AlternativeDirection = Enum(["next", "prev", "previous", "first", "last"]);
export type AlternativeDirection = Static<typeof AlternativeDirection>;

export const SelectAlternativeArgs = Type.Object({
  ref: Type.Optional(Nullable(Type.String())),
  index: Type.Optional(Nullable(U64())),
  position: Type.Optional(Nullable(U64())),
  direction: Type.Optional(Nullable(Ref(AlternativeDirection))),
}, { additionalProperties: false });
export type SelectAlternativeArgs = Static<typeof SelectAlternativeArgs>;

export const InjectSystemArgs = Type.Object({ text: Type.String() }, { additionalProperties: false });
export type InjectSystemArgs = Static<typeof InjectSystemArgs>;

export const ConversationPage = Type.Object({
  messages: Type.Array(Ref(Message)),
  cursor: Usize(),
  next_before: Usize(),
  has_more_before: Type.Boolean(),
  total_turns: Usize(),
  segment: Nullable(Ref(SegmentSummary)),
  previous_segment: Nullable(Ref(SegmentSummary)),
  next_segment: Nullable(Ref(SegmentSummary)),
});
export type ConversationPage = Static<typeof ConversationPage>;

export const MessageEdited = Type.Object({ ref: Type.String(), edited: Type.Boolean() });
export type MessageEdited = Static<typeof MessageEdited>;

export const WorkspaceKept = Enum(["later_turns"]);
export type WorkspaceKept = Static<typeof WorkspaceKept>;

export const WorkspaceRewind = Type.Object({
  restored: Type.Array(Type.String()),
  skipped: Type.Array(Type.String()),
  kept: Omittable(Ref(WorkspaceKept)),
});
export type WorkspaceRewind = Static<typeof WorkspaceRewind>;

export const MessagesDeleted = Type.Object({ deleted: Type.Array(Type.String()), workspace: Omittable(Ref(WorkspaceRewind)) });
export type MessagesDeleted = Static<typeof MessagesDeleted>;

export const WakeThreadDeleted = Type.Object({
  thread: Type.String(),
  deleted: Type.Array(Type.String()),
  workspace: Omittable(Ref(WorkspaceRewind)),
});
export type WakeThreadDeleted = Static<typeof WakeThreadDeleted>;

export const WakeDeleted = Type.Object({ threads: Type.Array(Ref(WakeThreadDeleted)), archived: Omittable(Type.String()) });
export type WakeDeleted = Static<typeof WakeDeleted>;

export const AlternativeView = Type.Object({
  index: Usize(),
  position: Usize(),
  active: Type.Boolean(),
  content: Type.String(),
  images: Type.Array(Ref(ImageRef)),
  timestamp: Type.String(),
});
export type AlternativeView = Static<typeof AlternativeView>;

export const AlternativeListing = Type.Object({
  ref: Type.String(),
  alt_index: Nullable(Usize()),
  position: Nullable(Usize()),
  alt_count: Usize(),
  alternatives: Type.Array(Ref(AlternativeView)),
});
export type AlternativeListing = Static<typeof AlternativeListing>;

export const AlternativeSelected = Type.Object({
  ref: Type.String(),
  alt_index: Usize(),
  position: Usize(),
  alt_count: Usize(),
  content: Type.String(),
  workspace: Omittable(Ref(WorkspaceRewind)),
});
export type AlternativeSelected = Static<typeof AlternativeSelected>;

export const MarkKind = Enum(["like", "dislike"]);
export type MarkKind = Static<typeof MarkKind>;

export const AttemptAsked = Enum(["first", "reroll", "another_take", "with_reason"]);
export type AttemptAsked = Static<typeof AttemptAsked>;

export const MarkArgs = Type.Object({
  ref: Type.Optional(Nullable(Type.String())),
  position: Type.Optional(Nullable(U64())),
  kind: Ref(MarkKind),
  phrase: Type.Optional(Nullable(Type.String())),
  reason: Type.Optional(Nullable(Type.String())),
  tags: Type.Optional(Nullable(Type.Array(Type.String()))),
}, { additionalProperties: false });
export type MarkArgs = Static<typeof MarkArgs>;

export const UnmarkArgs = Type.Object({
  ref: Type.Optional(Nullable(Type.String())),
  position: Type.Optional(Nullable(U64())),
  phrase: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type UnmarkArgs = Static<typeof UnmarkArgs>;

export const ListMarksArgs = Type.Object({ refs: Type.Optional(Nullable(Ref(MessageReferences))) }, { additionalProperties: false });
export type ListMarksArgs = Static<typeof ListMarksArgs>;

export const MarkView = Type.Object({
  kind: Ref(MarkKind),
  phrase: Nullable(Type.String()),
  reason: Nullable(Type.String()),
  tags: Type.Array(Type.String()),
  at: Type.String(),
});
export type MarkView = Static<typeof MarkView>;

export const AttemptMarks = Type.Object({
  position: Usize(),
  shown: Type.Boolean(),
  attempt: Nullable(Type.String()),
  asked: Nullable(Ref(AttemptAsked)),
  marks: Type.Array(Ref(MarkView)),
});
export type AttemptMarks = Static<typeof AttemptMarks>;

export const ReplyMarks = Type.Object({ ref: Type.String(), attempts: Type.Array(Ref(AttemptMarks)) });
export type ReplyMarks = Static<typeof ReplyMarks>;

export const MarkListing = Type.Object({
  like_tags: Type.Array(Type.String()),
  dislike_tags: Type.Array(Type.String()),
  replies: Type.Array(Ref(ReplyMarks)),
});
export type MarkListing = Static<typeof MarkListing>;

export const MarkChanged = Type.Object({
  ref: Type.String(),
  position: Usize(),
  attempt: Type.String(),
  phrase: Nullable(Type.String()),
  changed: Type.Boolean(),
  marks: Type.Array(Ref(MarkView)),
});
export type MarkChanged = Static<typeof MarkChanged>;

export const SystemInjected = Type.Object({ injected: Type.Boolean() });
export type SystemInjected = Static<typeof SystemInjected>;

export const EmptyOperationArgs = EmptyObject({ additionalProperties: false });
export type EmptyOperationArgs = Static<typeof EmptyOperationArgs>;

export const NamedOperationArgs = Type.Object({ name: Type.String() }, { additionalProperties: false });
export type NamedOperationArgs = Static<typeof NamedOperationArgs>;

export const CharacterInfoArgs = Type.Object({ name: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type CharacterInfoArgs = Static<typeof CharacterInfoArgs>;

export const CreateThreadArgs = Type.Object({
  name: Type.String(),
  label: Type.Optional(Nullable(Type.String())),
  purpose: Type.Optional(Nullable(Type.String())),
  pins: Type.Optional(Nullable(Type.Array(Type.String()))),
  model: Type.Optional(Nullable(Type.String())),
  compaction: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type CreateThreadArgs = Static<typeof CreateThreadArgs>;

export const SwitchCharacterArgs = Type.Object({
  name: Type.String(),
  thread: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type SwitchCharacterArgs = Static<typeof SwitchCharacterArgs>;

export const SwitchThreadArgs = Type.Object({
  name: Type.String(),
  resync: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type SwitchThreadArgs = Static<typeof SwitchThreadArgs>;

export const ThreadLabelArgs = Type.Object({
  name: Type.String(),
  label: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadLabelArgs = Static<typeof ThreadLabelArgs>;

export const ThreadPurposeArgs = Type.Object({
  name: Type.String(),
  purpose: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadPurposeArgs = Static<typeof ThreadPurposeArgs>;

export const WorkspaceFileListing = Type.Object({ files: Type.Array(Type.String()) });
export type WorkspaceFileListing = Static<typeof WorkspaceFileListing>;

export const PinShown = Enum(["whole", "cut", "left_out", "nothing"]);
export type PinShown = Static<typeof PinShown>;

export const ThreadPinStatus = Type.Object({ pin: Type.String(), bytes: Usize(), shown: Ref(PinShown), changed: Type.Boolean() });
export type ThreadPinStatus = Static<typeof ThreadPinStatus>;

export const ThreadPromptPart = Type.Object({ label: Type.String(), text: Type.String(), changed: Type.Boolean() });
export type ThreadPromptPart = Static<typeof ThreadPromptPart>;

export const ThreadPromptView = Type.Object({
  thread: Type.String(),
  parts: Type.Array(Ref(ThreadPromptPart)),
  pins: Type.Array(Ref(ThreadPinStatus)),
});
export type ThreadPromptView = Static<typeof ThreadPromptView>;

export const ThreadForkOrigin = Type.Object({ fork_id: Type.String(), source: Type.String(), created_at: Type.String(), turns: U64() });
export type ThreadForkOrigin = Static<typeof ThreadForkOrigin>;

export const ThreadView = Type.Object({
  id: Type.String(),
  label: Omittable(Type.String()),
  purpose: Omittable(Type.String()),
  pins: Omittable(Type.Array(Type.String())),
  created_at: Type.String(),
  created_by: Omittable(Type.String()),
  last_active: Omittable(Type.String()),
  chat_model: Omittable(Type.String()),
  reasoning_effort: Omittable(Type.String()),
  compaction: Type.Boolean(),
  locked: Omittable(Type.Boolean()),
  on_hold: Omittable(Type.Boolean()),
  later: Omittable(Type.String()),
  archived: Omittable(Type.String()),
  folder: Omittable(Type.String()),
  position: Omittable(U64()),
  home: Type.Boolean(),
  wakes: Omittable(Type.Boolean()),
  current: Type.Boolean(),
  turns: Omittable(U64()),
  unread: Omittable(U64()),
  warm: Omittable(Type.Boolean()),
  forked_from: Omittable(Ref(ThreadForkOrigin)),
});
export type ThreadView = Static<typeof ThreadView>;

export const CharacterThreads = Type.Object({ character: Type.String(), threads: Type.Array(Ref(ThreadView)) });
export type CharacterThreads = Static<typeof CharacterThreads>;

export const AllThreads = Type.Object({ characters: Type.Array(Ref(CharacterThreads)) });
export type AllThreads = Static<typeof AllThreads>;

export const ContextLimitMode = Enum(["compaction", "trim", "off"]);
export type ContextLimitMode = Static<typeof ContextLimitMode>;

export const ThreadContextUse = Type.Object({
  thread: Type.String(),
  mode: Ref(ContextLimitMode),
  turns: U64(),
  min_turns: U64(),
  max_turns: U64(),
  context_tokens: Omittable(U64()),
  max_context_tokens: U64(),
  message_tokens: U64(),
  trim_at: U64(),
});
export type ThreadContextUse = Static<typeof ThreadContextUse>;

export const ThreadPinsArgs = Type.Object({
  name: Type.String(),
  pins: Type.Optional(Nullable(Type.Array(Type.String()))),
}, { additionalProperties: false });
export type ThreadPinsArgs = Static<typeof ThreadPinsArgs>;

export const ThreadLockArgs = Type.Object({ name: Type.String(), locked: Type.Boolean() }, { additionalProperties: false });
export type ThreadLockArgs = Static<typeof ThreadLockArgs>;

export const ThreadHoldArgs = Type.Object({ name: Type.String(), on_hold: Type.Boolean() }, { additionalProperties: false });
export type ThreadHoldArgs = Static<typeof ThreadHoldArgs>;

export const ThreadLaterArgs = Type.Object({ name: Type.String(), later: Type.Boolean() }, { additionalProperties: false });
export type ThreadLaterArgs = Static<typeof ThreadLaterArgs>;

export const ThreadMoveArgs = Type.Object({
  name: Type.String(),
  folder: Type.Optional(Nullable(Type.String())),
  before: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadMoveArgs = Static<typeof ThreadMoveArgs>;

export const ThreadSortArgs = Type.Object({ by_activity: Type.Boolean() }, { additionalProperties: false });
export type ThreadSortArgs = Static<typeof ThreadSortArgs>;

export const ThreadFolderRenameArgs = Type.Object({ name: Type.String(), to: Type.String() }, { additionalProperties: false });
export type ThreadFolderRenameArgs = Static<typeof ThreadFolderRenameArgs>;

export const ThreadFolderMoveArgs = Type.Object({
  name: Type.String(),
  before: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadFolderMoveArgs = Static<typeof ThreadFolderMoveArgs>;

export const ThreadFolderSortArgs = Type.Object({ name: Type.String(), by_activity: Type.Boolean() }, { additionalProperties: false });
export type ThreadFolderSortArgs = Static<typeof ThreadFolderSortArgs>;

export const ThreadCompactionArgs = Type.Object({ name: Type.String(), compaction: Type.Boolean() }, { additionalProperties: false });
export type ThreadCompactionArgs = Static<typeof ThreadCompactionArgs>;

export const ThreadModelArgs = Type.Object({
  name: Type.String(),
  model: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadModelArgs = Static<typeof ThreadModelArgs>;

export const ThreadEffortArgs = Type.Object({
  name: Type.String(),
  effort: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ThreadEffortArgs = Static<typeof ThreadEffortArgs>;

export const MarkThreadReadArgs = Type.Object({
  name: Type.String(),
  through: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type MarkThreadReadArgs = Static<typeof MarkThreadReadArgs>;

export const ForkThreadArgs = Type.Object({
  name: Type.String(),
  from: Type.Optional(Nullable(Type.String())),
  turns: Type.Optional(Nullable(U64({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }))),
}, { additionalProperties: false });
export type ForkThreadArgs = Static<typeof ForkThreadArgs>;

export const CharacterListing = Type.Object({ characters: Type.Array(Ref(CharacterInfo)) });
export type CharacterListing = Static<typeof CharacterListing>;

export const CharacterCreated = Type.Object({ character: Type.String(), workspace_dir: Type.String(), config_dir: Type.String() });
export type CharacterCreated = Static<typeof CharacterCreated>;

export const CharacterDetails = Type.Object({
  name: Type.String(),
  active: Type.Boolean(),
  config_dir: Type.String(),
  workspace_dir: Type.String(),
  prompt_files: Type.Array(Type.String()),
  has_config_override: Type.Boolean(),
  pending_deferred_edits: Type.Array(Type.String()),
  data_dir: Type.String(),
  has_data: Type.Boolean(),
});
export type CharacterDetails = Static<typeof CharacterDetails>;

export const CharacterSelection = Type.Object({
  character: Type.String(),
  changed: Type.Boolean(),
  selected_character: Omittable(Type.String()),
  active_model: Type.Optional(Nullable(Type.String())),
});
export type CharacterSelection = Static<typeof CharacterSelection>;

export const CacheInvalidation = Type.Object({ cached_request: Type.Boolean() });
export type CacheInvalidation = Static<typeof CacheInvalidation>;

export const ThreadSelection = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  changed: Type.Boolean(),
  selected_thread: Omittable(Type.String()),
  invalidated: Omittable(Ref(CacheInvalidation)),
});
export type ThreadSelection = Static<typeof ThreadSelection>;

export const ThreadUnread = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  unread: U64(),
  last_active: Omittable(Type.String()),
  reply: Omittable(Type.String()),
});
export type ThreadUnread = Static<typeof ThreadUnread>;

export const ThreadFolderView = Type.Object({ name: Type.String(), by_activity: Omittable(Type.Boolean()) });
export type ThreadFolderView = Static<typeof ThreadFolderView>;

export const ThreadListing = Type.Object({
  character: Type.String(),
  threads: Type.Array(Ref(ThreadView)),
  home: Type.String(),
  current: Type.String(),
  folders: Omittable(Type.Array(Ref(ThreadFolderView))),
  manual_order: Omittable(Type.Boolean()),
  invalidated: Omittable(Ref(CacheInvalidation)),
});
export type ThreadListing = Static<typeof ThreadListing>;

export const ForkScope = Enum(["full", "last_turns"]);
export type ForkScope = Static<typeof ForkScope>;

export const ThreadForkDetails = Type.Object({
  fork_id: Type.String(),
  thread: Type.String(),
  source: Type.String(),
  created_at: Type.String(),
  turns: U64(),
  scope: Ref(ForkScope),
  requested_turns: Omittable(U64()),
});
export type ThreadForkDetails = Static<typeof ThreadForkDetails>;

export const ThreadForkResult = Type.Object({ fork: Ref(ThreadForkDetails), ...ThreadListing.properties });
export type ThreadForkResult = Static<typeof ThreadForkResult>;

export const TranscriptToolCall = Type.Object({ name: Type.String(), input: Type.Unknown(), output: Type.String(), is_error: Type.Boolean() });
export type TranscriptToolCall = Static<typeof TranscriptToolCall>;

export const TranscriptEntry = Type.Object({ reasoning: Type.Array(Type.String()), text: Type.String(), tool_calls: Type.Array(Ref(TranscriptToolCall)) });
export type TranscriptEntry = Static<typeof TranscriptEntry>;

export const operationContracts = {
  export_character: { input: ExportCharacterArgs, output: ExportCharacterResult },
  import_character: { input: ImportCharacterArgs, output: ImportCharacterResult },
  delete_character: { input: DeleteCharacterArgs, output: DeleteCharacterResult },
  export_backup: { input: ExportBackupArgs, output: BackupExported },
  import_archive: { input: ImportArchiveArgs, output: ArchiveImported },
  usage: { input: UsageArgs, output: UsageResult },
  run_tool: { input: RunToolArgs, output: RunToolResult },
  compact: { input: CompactArgs, output: CompactionReport },
  segments: { input: SegmentsArgs, output: SegmentsResult },
  status: { input: EmptyOperationArgs, output: StatusReport },
  error_log: { input: DiagnosticCountArgs, output: ErrorLogResult },
  wake_log: { input: DiagnosticCountArgs, output: WakeLogResult },
  call_log: { input: CallLogArgs, output: CallLogResult },
  transcript: { input: TranscriptArgs, output: TranscriptResult },
  subagent_trace: { input: SubagentTraceArgs, output: SubagentTraceResult },
  wake_now: { input: EmptyOperationArgs, output: WakeControlResult },
  presence: { input: PresenceArgs, output: PresenceResult },
  halt: { input: HaltArgs, output: HaltState },
  set_dormant: { input: EmptyOperationArgs, output: WakeControlResult },
  set_active: { input: EmptyOperationArgs, output: WakeControlResult },
  keepalive_ping_now: { input: EmptyOperationArgs, output: KeepalivePingResult },
  session_activate: { input: EmptyOperationArgs, output: SessionActivated },
  discover_operations: { input: EmptyOperationArgs, output: OperationCatalogue },
  list_models: { input: ListModelsArgs, output: ModelListing },
  favorite_model: { input: FavoriteModelArgs, output: ModelFavorite },
  model_info: { input: ModelInfoArgs, output: ModelInfoResult },
  switch_model: { input: SwitchModelArgs, output: ModelSwitchResult },
  reset_model: { input: ResetModelArgs, output: ModelResetResult },
  model_settings: { input: ModelSettingsArgs, output: ModelSettingsResult },
  set_model_setting: { input: SetModelSettingArgs, output: ModelSettingChanged },
  config: { input: ConfigArgs, output: ConfigResult },
  config_check: { input: EmptyOperationArgs, output: ConfigCheckResult },
  config_schema: { input: EmptyOperationArgs, output: ConfigSchemaResult },
  config_reload: { input: ConfigReloadArgs, output: ConfigReloadResult },
  tools: { input: EmptyOperationArgs, output: ToolAccessResult },
  texts: { input: EmptyOperationArgs, output: TextListing },
  texts_seen: { input: EmptyOperationArgs, output: TextListing },
  list_providers: { input: EmptyOperationArgs, output: ProviderListing },
  list_provider_models: { input: ProviderModelsArgs, output: ProviderModelListing },
  refresh_provider_models: { input: ProviderArgs, output: ProviderRefreshed },
  refresh_all_provider_models: { input: EmptyOperationArgs, output: ProvidersRefreshed },
  provider_detail: { input: ProviderArgs, output: ProviderStatus },
  provider_presets: { input: EmptyOperationArgs, output: ProviderPresetListing },
  add_provider: { input: AddProviderArgs, output: ProviderChanged },
  update_provider: { input: UpdateProviderArgs, output: ProviderChanged },
  remove_provider: { input: ProviderArgs, output: ProviderRemoved },
  add_credential: { input: AddCredentialArgs, output: ProviderChanged },
  update_credential: { input: UpdateCredentialArgs, output: ProviderChanged },
  remove_credential: { input: CredentialArgs, output: ProviderChanged },
  test_credential: { input: CredentialArgs, output: CredentialTested },
  order_credentials: { input: OrderCredentialsArgs, output: ProviderChanged },
  select_credential: { input: SelectCredentialArgs, output: ProviderChanged },
  set_credential_limit: { input: SetCredentialLimitArgs, output: ProviderChanged },
  start_sign_in: { input: StartSignInArgs, output: SignInStarted },
  finish_sign_in: { input: FinishSignInArgs, output: ProviderChanged },
  cancel_sign_in: { input: CredentialArgs, output: SignInCancelled },
  log: { input: ConversationLogArgs, output: ConversationPage },
  history_page: { input: HistoryPageArgs, output: ConversationPage },
  get: { input: GetMessageArgs, output: Message },
  edit: { input: EditMessageArgs, output: MessageEdited },
  delete: { input: DeleteMessagesArgs, output: MessagesDeleted },
  delete_wake: { input: DeleteWakeArgs, output: WakeDeleted },
  list_alternatives: { input: ListAlternativesArgs, output: AlternativeListing },
  alt: { input: SelectAlternativeArgs, output: AlternativeSelected },
  mark: { input: MarkArgs, output: MarkChanged },
  unmark: { input: UnmarkArgs, output: MarkChanged },
  marks: { input: ListMarksArgs, output: MarkListing },
  inject_system: { input: InjectSystemArgs, output: SystemInjected },
  list_characters: { input: EmptyOperationArgs, output: CharacterListing },
  create_character: { input: NamedOperationArgs, output: CharacterCreated },
  switch_character: { input: SwitchCharacterArgs, output: CharacterSelection },
  character_info: { input: CharacterInfoArgs, output: CharacterDetails },
  list_threads: { input: EmptyOperationArgs, output: ThreadListing },
  all_threads: { input: EmptyOperationArgs, output: AllThreads },
  workspace_files: { input: EmptyOperationArgs, output: WorkspaceFileListing },
  switch_thread: { input: SwitchThreadArgs, output: ThreadSelection },
  create_thread: { input: CreateThreadArgs, output: ThreadListing },
  archive_thread: { input: NamedOperationArgs, output: ThreadListing },
  unarchive_thread: { input: NamedOperationArgs, output: ThreadListing },
  fork_thread: { input: ForkThreadArgs, output: ThreadForkResult },
  thread_home: { input: NamedOperationArgs, output: ThreadListing },
  thread_label: { input: ThreadLabelArgs, output: ThreadListing },
  thread_purpose: { input: ThreadPurposeArgs, output: ThreadListing },
  thread_pins: { input: ThreadPinsArgs, output: ThreadListing },
  thread_prompt: { input: NamedOperationArgs, output: ThreadPromptView },
  context_use: { input: EmptyOperationArgs, output: ThreadContextUse },
  thread_prompt_refresh: { input: NamedOperationArgs, output: ThreadPromptView },
  thread_lock: { input: ThreadLockArgs, output: ThreadListing },
  thread_hold: { input: ThreadHoldArgs, output: ThreadListing },
  thread_later: { input: ThreadLaterArgs, output: ThreadListing },
  thread_compaction: { input: ThreadCompactionArgs, output: ThreadListing },
  thread_move: { input: ThreadMoveArgs, output: ThreadListing },
  thread_sort: { input: ThreadSortArgs, output: ThreadListing },
  thread_folder_create: { input: NamedOperationArgs, output: ThreadListing },
  thread_folder_rename: { input: ThreadFolderRenameArgs, output: ThreadListing },
  thread_folder_delete: { input: NamedOperationArgs, output: ThreadListing },
  thread_folder_move: { input: ThreadFolderMoveArgs, output: ThreadListing },
  thread_folder_sort: { input: ThreadFolderSortArgs, output: ThreadListing },
  thread_model: { input: ThreadModelArgs, output: ThreadListing },
  thread_effort: { input: ThreadEffortArgs, output: ThreadListing },
  mark_thread_read: { input: MarkThreadReadArgs, output: ThreadUnread },
};

export const OperationResponse = Responses(operationContracts);
export type OperationResponse = Static<typeof OperationResponse>;
export type OperationRequest = Requests<typeof operationContracts>;
