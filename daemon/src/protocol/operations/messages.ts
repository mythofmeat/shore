import { Type, type Static } from "typebox";
import { Enum, Nullable, Omittable, Ref, U64, Usize } from "../schema.ts";
import { ImageRef, Message, Role } from "../types.ts";
import { SegmentSummary } from "./segments.ts";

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


export const PurgeArgs = Type.Object({
  refs: Type.Optional(Ref(MessageReferences)),
  segment: Type.Optional(Nullable(U64({ maximum: Number.MAX_SAFE_INTEGER }))),
  since: Type.Optional(Nullable(Type.String())),
  thread: Type.Optional(Nullable(Type.String())),
  dry_run: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type PurgeArgs = Static<typeof PurgeArgs>;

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
  handover: Nullable(Type.String()),
});
export type ConversationPage = Static<typeof ConversationPage>;

export const RecentMessagesArgs = Type.Object({
  turns: Type.Optional(Nullable(U64())),
  role: Type.Optional(Ref(Role)),
}, { additionalProperties: false });
export type RecentMessagesArgs = Static<typeof RecentMessagesArgs>;

export const ThreadMessage = Type.Object({ thread: Type.String(), ...Message.properties });
export type ThreadMessage = Static<typeof ThreadMessage>;

export const RecentMessages = Type.Object({ turns: Usize(), messages: Type.Array(Ref(ThreadMessage)) });
export type RecentMessages = Static<typeof RecentMessages>;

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


export const PurgedThread = Type.Object({
  thread: Type.String(),
  deleted: Type.Array(Type.String()),
  segment: Nullable(Usize()),
  workspace: Omittable(Ref(WorkspaceRewind)),
});
export type PurgedThread = Static<typeof PurgedThread>;

export const PurgeRemoved = Type.Object({
  messages: Usize(),
  sessions: Usize(),
  transcript_entries: Usize(),
  claude_code_files: Usize(),
  captures: Usize(),
  pictures: Usize(),
  commits: Usize(),
  outputs: Usize(),
});
export type PurgeRemoved = Static<typeof PurgeRemoved>;

export const PurgeCommit = Type.Object({ repo: Type.String(), ref: Type.String(), from: Type.String(), to: Type.String() });
export type PurgeCommit = Static<typeof PurgeCommit>;

export const PurgeReaderMatch = Enum(["id", "time", "text"]);
export type PurgeReaderMatch = Static<typeof PurgeReaderMatch>;

export const PurgeReader = Type.Object({ thread: Type.String(), msg_id: Type.String(), at: Type.String(), tool: Type.String(), matched: Ref(PurgeReaderMatch) });
export type PurgeReader = Static<typeof PurgeReader>;

export const PurgeHandover = Type.Object({ thread: Type.String(), segment: Usize() });
export type PurgeHandover = Static<typeof PurgeHandover>;

export const Purged = Type.Object({
  dry_run: Omittable(Type.Boolean()),
  threads: Type.Array(Ref(PurgedThread)),
  removed: Ref(PurgeRemoved),
  pushed: Type.Array(Ref(PurgeCommit)),
  moved: Type.Array(Ref(PurgeCommit)),
  readers: Type.Array(Ref(PurgeReader)),
  handovers: Type.Array(Ref(PurgeHandover)),
});
export type Purged = Static<typeof Purged>;

export const AlternativeView = Type.Object({
  index: Usize(),
  position: Usize(),
  active: Type.Boolean(),
  content: Type.String(),
  images: Type.Array(Ref(ImageRef)),
  timestamp: Type.String(),
  failed: Omittable(Type.String()),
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

export const MarkReportGrouping = Enum(["model", "week"]);
export type MarkReportGrouping = Static<typeof MarkReportGrouping>;

export const MarkReportArgs = Type.Object({
  last: Type.Optional(Nullable(Type.String())),
  character: Type.Optional(Nullable(Type.String())),
  by: Type.Optional(Nullable(Ref(MarkReportGrouping))),
}, { additionalProperties: false });
export type MarkReportArgs = Static<typeof MarkReportArgs>;

export const MarkCounts = Type.Object({
  attempts: Usize(),
  regenerated: Usize(),
  liked: Usize(),
  disliked: Usize(),
});
export type MarkCounts = Static<typeof MarkCounts>;

export const MarkReportRow = Type.Object({
  model: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  week: Nullable(Type.String()),
  ...MarkCounts.properties,
});
export type MarkReportRow = Static<typeof MarkReportRow>;

export const MarkTagCount = Type.Object({ kind: Ref(MarkKind), tag: Type.String(), count: Usize() });
export type MarkTagCount = Static<typeof MarkTagCount>;

export const MarkReport = Type.Object({
  last: Type.String(),
  since: Nullable(Type.String()),
  by: Ref(MarkReportGrouping),
  rows: Type.Array(Ref(MarkReportRow)),
  total: Ref(MarkCounts),
  tags: Type.Array(Ref(MarkTagCount)),
});
export type MarkReport = Static<typeof MarkReport>;

export const SystemInjected = Type.Object({ injected: Type.Boolean() });
export type SystemInjected = Static<typeof SystemInjected>;
