import { Type, type Static } from "typebox";
import { Dict, Enum, Nullable, Omittable, Ref, U32 } from "../schema.ts";

export const LinePart = Type.Object({ text: Omittable(Type.String()), at: Omittable(Type.String()) });
export type LinePart = Static<typeof LinePart>;

export const ScheduleState = Enum(["next", "running", "paused", "waiting", "failing", "off"]);
export type ScheduleState = Static<typeof ScheduleState>;

export const ScheduleShown = Type.Object({
  name: Type.String(),
  file: Type.String(),
  does: Type.String(),
  wakes: Type.Boolean(),
  thread: Omittable(Type.String()),
  status: Type.Array(Ref(LinePart)),
  state: Ref(ScheduleState),
  paused: Type.Boolean(),
  paused_until: Omittable(Type.String()),
  text: Type.String(),
  cant_run: Omittable(Type.String()),
});
export type ScheduleShown = Static<typeof ScheduleShown>;

export const ScheduleProblemShown = Type.Object({ file: Type.String(), problem: Type.String(), folder: Type.Boolean() });
export type ScheduleProblemShown = Static<typeof ScheduleProblemShown>;

export const AskedWakeShown = Type.Object({
  number: U32(),
  asked_at: Type.String(),
  at: Omittable(Type.String()),
  sealed: Type.Boolean(),
  thread: Omittable(Type.String()),
  from: Omittable(Type.String()),
  text: Omittable(Type.String()),
  schedule: Omittable(Type.String()),
});
export type AskedWakeShown = Static<typeof AskedWakeShown>;

export const WakeSetOffShown = Type.Object({
  schedules: Type.Array(Type.String()),
  asked: Omittable(U32()),
  asked_from: Omittable(Type.String()),
  by_hand: Type.Boolean(),
});
export type WakeSetOffShown = Static<typeof WakeSetOffShown>;

export const RunningWakeShown = Type.Object({
  since: Type.String(),
  stopping: Type.Boolean(),
  sealed: Type.Boolean(),
  thread: Omittable(Type.String()),
  set_off: Ref(WakeSetOffShown),
});
export type RunningWakeShown = Static<typeof RunningWakeShown>;

export const WakeEnded = Enum(["finished", "limit", "stopped", "interrupted", "failed", "budget"]);
export type WakeEnded = Static<typeof WakeEnded>;

export const PastWakeShown = Type.Object({
  at: Type.String(),
  started_at: Type.String(),
  ended_at: Type.String(),
  sealed: Type.Boolean(),
  thread: Omittable(Type.String()),
  set_off: Omittable(Ref(WakeSetOffShown)),
  woken: Omittable(Type.String()),
  tool_calls: U32(),
  tools: Type.Array(Type.String()),
  sent: Type.Array(Type.String()),
  ended: Ref(WakeEnded),
  why: Omittable(Type.String()),
});
export type PastWakeShown = Static<typeof PastWakeShown>;

export const WakesView = Type.Object({
  character: Type.String(),
  home: Type.String(),
  wakes_on: Type.Boolean(),
  stopped: Type.Boolean(),
  dormant: Type.Boolean(),
  wakes_left: U32(),
  folders: Type.String(),
  attention: Type.Boolean(),
  running: Nullable(Ref(RunningWakeShown)),
  schedules: Type.Array(Ref(ScheduleShown)),
  problems: Type.Array(Ref(ScheduleProblemShown)),
  asked: Type.Array(Ref(AskedWakeShown)),
  recent: Type.Array(Ref(PastWakeShown)),
});
export type WakesView = Static<typeof WakesView>;

export const SchedulePauseArgs = Type.Object({ name: Type.String(), until: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type SchedulePauseArgs = Static<typeof SchedulePauseArgs>;

export const ScheduleNameArgs = Type.Object({ name: Type.String() }, { additionalProperties: false });
export type ScheduleNameArgs = Static<typeof ScheduleNameArgs>;

export const WakeNumberArgs = Type.Object({ number: U32() }, { additionalProperties: false });
export type WakeNumberArgs = Static<typeof WakeNumberArgs>;

export const ScheduleRunStarted = Enum(["queued", "handed"]);
export type ScheduleRunStarted = Static<typeof ScheduleRunStarted>;

export const ScheduleRunResult = Type.Object({ started: Ref(ScheduleRunStarted) });
export type ScheduleRunResult = Static<typeof ScheduleRunResult>;

export const SchedulePauseResult = Type.Object({ name: Type.String(), until: Omittable(Type.String()) });
export type SchedulePauseResult = Static<typeof SchedulePauseResult>;

export const WakesDone = Type.Object({ done: Type.Boolean() });
export type WakesDone = Static<typeof WakesDone>;

export const ScheduleChangesArgs = Type.Object({ count: Type.Optional(Nullable(U32())), seen: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type ScheduleChangesArgs = Static<typeof ScheduleChangesArgs>;

export const ChangedFileHow = Enum(["added", "changed", "removed"]);
export type ChangedFileHow = Static<typeof ChangedFileHow>;

export const ChangedFile = Type.Object({ path: Type.String(), how: Ref(ChangedFileHow) });
export type ChangedFile = Static<typeof ChangedFile>;

export const ScheduleChange = Type.Object({
  id: Type.String(),
  at: Type.String(),
  what: Type.String(),
  during: Type.Array(Type.String()),
  found: Omittable(Type.String()),
  files: Type.Array(Ref(ChangedFile)),
  facts: Dict(Type.String()),
  gap: Omittable(Type.String()),
});
export type ScheduleChange = Static<typeof ScheduleChange>;

export const RecordFailing = Type.Object({ since: Type.String(), why: Type.String() });
export type RecordFailing = Static<typeof RecordFailing>;

export const RecordTouched = Type.Object({ at: Type.String(), was: Type.String(), is: Type.String(), rewritten: Type.Boolean() });
export type RecordTouched = Static<typeof RecordTouched>;

export const RecordShown = Type.Object({
  remote: Type.Boolean(),
  failing: Omittable(Ref(RecordFailing)),
  touched: Omittable(Ref(RecordTouched)),
  unpushed: Omittable(Ref(RecordFailing)),
});
export type RecordShown = Static<typeof RecordShown>;

export const ScheduleChangesResult = Type.Object({
  entries: Type.Array(Ref(ScheduleChange)),
  record: Ref(RecordShown),
  seen_is_gone: Type.Boolean(),
});
export type ScheduleChangesResult = Static<typeof ScheduleChangesResult>;
