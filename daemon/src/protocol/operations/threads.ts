import { Type, type Static } from "typebox";
import { EmptyObject, Enum, Nullable, Omittable, Ref, U64, Usize } from "../schema.ts";
import { CharacterInfo } from "../types.ts";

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
  archived_name: Omittable(Type.String()),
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
