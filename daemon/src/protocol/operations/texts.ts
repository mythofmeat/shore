import { Type, type Static } from "typebox";
import { Enum, Nullable, Ref } from "../schema.ts";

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
