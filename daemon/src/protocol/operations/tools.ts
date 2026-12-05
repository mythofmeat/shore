import { Type, type Static } from "typebox";
import { Dict, Enum, F64, Nullable, Ref, Usize } from "../schema.ts";
import { ImageRef } from "../types.ts";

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
