import { Type, type Static } from "typebox";
import { Enum, Nullable, Omittable, Ref, U32 } from "../schema.ts";
import { Message } from "../types.ts";

export const LinePart = Type.Object({ text: Omittable(Type.String()), at: Omittable(Type.String()) });
export type LinePart = Static<typeof LinePart>;

export const ScheduleState = Enum(["next", "running", "paused", "waiting", "failing", "off"]);
export type ScheduleState = Static<typeof ScheduleState>;

export const ScheduleShown = Type.Object({
  name: Type.String(),
  file: Type.String(),
  when: Type.String(),
  does: Type.String(),
  wakes: Type.Boolean(),
  thread: Omittable(Type.String()),
  status: Type.Array(Ref(LinePart)),
  state: Ref(ScheduleState),
  paused: Type.Boolean(),
  paused_until: Omittable(Type.String()),
  text: Type.String(),
  prompt_files: Type.Array(Type.String()),
  cant_run: Omittable(Type.String()),
  last_printed: Omittable(Type.String()),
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

export const ScheduledFeedArgs = Type.Object({ before: Type.Optional(Nullable(Type.String())), count: Type.Optional(Nullable(U32({ minimum: 1 }))), thread: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type ScheduledFeedArgs = Static<typeof ScheduledFeedArgs>;

export const FeedRunShown = Type.Object({
  thread: Type.String(),
  at: Type.String(),
  opener: Ref(Message),
  working: Type.Array(Ref(Message)),
  sent: Type.Array(Ref(Message)),
  unread: Type.Boolean(),
});
export type FeedRunShown = Static<typeof FeedRunShown>;

export const ScheduledFeed = Type.Object({ runs: Type.Array(Ref(FeedRunShown)), more: Type.Boolean() });
export type ScheduledFeed = Static<typeof ScheduledFeed>;

export const SchedulePauseArgs = Type.Object({ name: Type.String(), until: Type.Optional(Nullable(Type.String())) }, { additionalProperties: false });
export type SchedulePauseArgs = Static<typeof SchedulePauseArgs>;

export const ScheduleNameArgs = Type.Object({ name: Type.String() }, { additionalProperties: false });
export type ScheduleNameArgs = Static<typeof ScheduleNameArgs>;

export const WakeNumberArgs = Type.Object({ number: U32() }, { additionalProperties: false });
export type WakeNumberArgs = Static<typeof WakeNumberArgs>;

export const ScheduleRunStarted = Enum(["queued"]);
export type ScheduleRunStarted = Static<typeof ScheduleRunStarted>;

export const ScheduleRunResult = Type.Object({ started: Ref(ScheduleRunStarted) });
export type ScheduleRunResult = Static<typeof ScheduleRunResult>;

export const SchedulePauseResult = Type.Object({ name: Type.String(), until: Omittable(Type.String()) });
export type SchedulePauseResult = Static<typeof SchedulePauseResult>;

export const WakesDone = Type.Object({ done: Type.Boolean() });
export type WakesDone = Static<typeof WakesDone>;
