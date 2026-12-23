import { Type, type Static, type TUnsafe } from "typebox";
import { Enum, Nullable, Omittable, OneOf, Ref, U32, U64 } from "./schema.ts";

export const Role = Enum(["user", "assistant", "system"]);
export type Role = Static<typeof Role>;

export const ImageRef = Type.Object({
  path: Type.String(),
  caption: Type.Optional(Nullable(Type.String())),
  data: Type.Optional(Nullable(Type.String())),
  digest: Type.Optional(Type.String()),
  embed: Type.Optional(Nullable(Type.String())),
  file: Type.Optional(Nullable(Type.Boolean())),
  name: Type.Optional(Nullable(Type.String())),
  problem: Type.Optional(Nullable(Type.String())),
  sha256: Type.Optional(Nullable(Type.String())),
  url: Type.Optional(Type.String()),
});
export type ImageRef = Static<typeof ImageRef>;

export type ToolResultContent = string | ContentBlock[];
export const ToolResultContent: TUnsafe<ToolResultContent> = Type.Unsafe<ToolResultContent>(Type.Union([Type.String(), Type.Array(Ref(() => ContentBlock))]));

export const ImageSource = OneOf([Type.Object({ type: Type.Literal("base64"), media_type: Type.String(), data: Type.String(), url: Type.Optional(Type.String()) })]);
export type ImageSource = Static<typeof ImageSource>;

export const ContentBlock = OneOf([
  Type.Object({ type: Type.Literal("text"), text: Type.String() }),
  Type.Object({
    type: Type.Literal("thinking"),
    thinking: Type.String(),
    signature: Type.Optional(Nullable(Type.String())),
  }),
  Type.Object({
    type: Type.Literal("tool_use"),
    id: Type.String(),
    name: Type.String(),
    input: Type.Unknown(),
    thought_signature: Omittable(Type.String()),
  }),
  Type.Object({ type: Type.Literal("redacted_thinking"), data: Type.String() }),
  Type.Object({ type: Type.Literal("image"), source: Ref(ImageSource) }),
  Type.Object({ type: Type.Literal("media"), source: Ref(ImageSource) }),
  Type.Object({
    type: Type.Literal("tool_result"),
    tool_use_id: Type.String(),
    content: Ref(() => ToolResultContent),
    is_error: Type.Optional(Nullable(Type.Boolean())),
  }),
]);
export type ContentBlock = Static<typeof ContentBlock>;

export const MessageOrigin = Enum(["user_input", "assistant_reply", "autonomous"]);
export type MessageOrigin = Static<typeof MessageOrigin>;

export const NotePlace = Enum(["before", "start", "instead", "end", "after"]);
export type NotePlace = Static<typeof NotePlace>;

export const MessageNote = Type.Object({ place: Ref(NotePlace), text: Type.String() });
export type MessageNote = Static<typeof MessageNote>;

export const UnfinishedCall = Type.Object({ name: Type.String(), input: Type.Unknown() });
export type UnfinishedCall = Static<typeof UnfinishedCall>;

export const MessageAlternative = Type.Object({
  content: Type.String({ default: "" }),
  images: Type.Array(Ref(ImageRef), { default: [] }),
  content_blocks: Type.Array(Ref(ContentBlock)),
  timestamp: Type.String({ default: "" }),
  provider_key: Type.Optional(Nullable(Type.String())),
  model: Type.Optional(Nullable(Type.String())),
  failed: Type.Optional(Type.String()),
  cut_off: Type.Optional(Type.Array(Ref(UnfinishedCall))),
});
export type MessageAlternative = Static<typeof MessageAlternative>;

export const MessageWake = Type.Object({
  at: Type.String(),
  thread: Type.String(),
  set_off: Type.Optional(Type.String()),
  asked: Type.Optional(Type.Object({ thread: Type.String(), at: Type.String() })),
});
export type MessageWake = Static<typeof MessageWake>;

export const Message = Type.Object({
  msg_id: Type.String(),
  role: Ref(Role),
  content: Type.String({ default: "" }),
  images: Type.Array(Ref(ImageRef), { default: [] }),
  content_blocks: Type.Array(Ref(ContentBlock)),
  alt_index: Type.Optional(Nullable(U32())),
  alt_count: Type.Optional(Nullable(U32())),
  alternatives: Type.Optional(Type.Array(Ref(MessageAlternative))),
  timestamp: Type.String(),
  provider_key: Type.Optional(Nullable(Type.String())),
  model: Type.Optional(Nullable(Type.String())),
  origin: Type.Optional(Nullable(Ref(MessageOrigin))),
  notes: Type.Optional(Type.Array(Ref(MessageNote))),
  failed: Type.Optional(Type.String()),
  cut_off: Type.Optional(Type.Array(Ref(UnfinishedCall))),
  wake: Type.Optional(Ref(MessageWake)),
});
export type Message = Static<typeof Message>;

export const TokenCounts = Type.Object({ input: U64(), output: U64(), cache_read: U64(), cache_write: U64() });
export type TokenCounts = Static<typeof TokenCounts>;

export const TimingInfo = Type.Object({ total_ms: U32(), ttft_ms: U32() });
export type TimingInfo = Static<typeof TimingInfo>;

export const StreamMetadata = Type.Object({ tokens: Ref(TokenCounts), timing: Ref(TimingInfo), model: Type.String() });
export type StreamMetadata = Static<typeof StreamMetadata>;

export const CharacterAvatar = Type.Object({ mime_type: Type.String(), data: Type.String(), url: Type.Optional(Type.String()) });
export type CharacterAvatar = Static<typeof CharacterAvatar>;

export const CharacterInfo = Type.Object({ name: Type.String(), avatar: Type.Optional(Nullable(Ref(CharacterAvatar))) });
export type CharacterInfo = Static<typeof CharacterInfo>;

export const ErrorCode = Enum(["protocol_error", "invalid_request", "not_found", "busy", "provider_error", "timeout", "internal_error", "unauthorized"]);
export type ErrorCode = Static<typeof ErrorCode>;
