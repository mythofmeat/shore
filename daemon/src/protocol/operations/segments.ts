import { Type, type Static } from "typebox";
import { Enum, Nullable, Omittable, OneOf, Ref, U64, Usize } from "../schema.ts";
import { Message } from "../types.ts";

export const CompactArgs = Type.Object({
  dry_run: Type.Optional(Nullable(Type.Boolean())),
  keep_turns: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
  handover: Type.Optional(Nullable(Type.Boolean())),
  focus: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type CompactArgs = Static<typeof CompactArgs>;

export const SegmentAction = Enum(["list", "show", "find", "exclude", "include", "label", "note", "handover"]);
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
  handover: Nullable(Type.String()),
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

export const HandoverChanged = Type.Object({
  character: Type.String(),
  thread: Type.String(),
  action: Type.Literal("handover"),
  index: Nullable(U64()),
  handover: Nullable(Type.String()),
});
export type HandoverChanged = Static<typeof HandoverChanged>;

export const MessageCopy = Type.Object({ thread: Type.String(), segment: Nullable(U64()), excluded: Type.Boolean() });
export type MessageCopy = Static<typeof MessageCopy>;

export const FoundMessage = Type.Object({ msg_id: Type.String(), copies: Type.Array(Ref(MessageCopy)) });
export type FoundMessage = Static<typeof FoundMessage>;

export const SegmentsFound = Type.Object({ character: Type.String(), found: Type.Array(Ref(FoundMessage)) });
export type SegmentsFound = Static<typeof SegmentsFound>;

export const SegmentsResult = Type.Union([Ref(SegmentsListing), Ref(SegmentInspection), Ref(SegmentChanged), Ref(HandoverChanged), Ref(SegmentsFound)]);
export type SegmentsResult = Static<typeof SegmentsResult>;

export const CompactionReport = OneOf([
  Type.Object({
    status: Type.Literal("rotated"),
    character: Type.String(),
    compacted_turns: Usize(),
    retained_turns: Usize(),
    kept_unread: Omittable(Type.Boolean()),
    dry_run: Type.Boolean(),
    handover: Omittable(Type.String()),
  }),
]);
export type CompactionReport = Static<typeof CompactionReport>;
