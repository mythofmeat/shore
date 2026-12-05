import { Type, type Static } from "typebox";
import { Enum, F64, I64, Nullable, Omittable, Ref, Tuple, U32, U64, Usize } from "../schema.ts";
import { Message } from "../types.ts";
import { TranscriptSource, DiagnosticUsage } from "./status.ts";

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
