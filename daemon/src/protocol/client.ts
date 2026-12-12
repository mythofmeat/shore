import { Type, type Static } from "typebox";
import { Defaulted, EmptyObject, Nullable, Omittable, OneOf, Ref, Tagged, U64 } from "./schema.ts";

export const ClientHello = Type.Object({
  client_type: Type.String(),
  client_name: Type.String(),
  capabilities: Defaulted(Type.Array(Type.String(), { default: [] })),
  character: Type.Optional(Nullable(Type.String())),
  thread: Type.Optional(Nullable(Type.String())),
});
export type ClientHello = Static<typeof ClientHello>;

export const ImageUpload = Type.Object({
  filename: Type.String(),
  data: Type.String(),
  mime_type: Type.Optional(Nullable(Type.String())),
});
export type ImageUpload = Static<typeof ImageUpload>;

export const RespondsTo = Type.Object({
  thread: Type.String(),
  msg_id: Type.String(),
});
export type RespondsTo = Static<typeof RespondsTo>;

export const ClientMessageBody = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  text: Type.String(),
  stream: Defaulted(Type.Boolean({ default: false })),
  images: Defaulted(Type.Array(Type.String(), { default: [] })),
  image_data: Type.Optional(Type.Array(Ref(ImageUpload))),
  absence_seconds: Omittable(U64()),
  responds_to: Type.Optional(Ref(RespondsTo)),
});
export type ClientMessageBody = Static<typeof ClientMessageBody>;

export const Regen = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  stream: Defaulted(Type.Boolean({ default: false })),
  another_take: Type.Optional(Type.Boolean()),
  reason: Type.Optional(Nullable(Type.String())),
  tags: Type.Optional(Type.Array(Type.String())),
});
export type Regen = Static<typeof Regen>;

export const Command = Type.Object({
  rid: Type.Optional(Nullable(Type.String())),
  name: Type.String(),
  args: Defaulted(Type.Unknown({ default: null })),
});
export type Command = Static<typeof Command>;

export const Cancel = EmptyObject();
export type Cancel = Static<typeof Cancel>;

export const ClientMessage = OneOf([
  Tagged("type", "hello", ClientHello),
  Tagged("type", "message", ClientMessageBody),
  Tagged("type", "regen", Regen),
  Tagged("type", "command", Command),
  Tagged("type", "cancel", Cancel),
]);
export type ClientMessage = Static<typeof ClientMessage>;
