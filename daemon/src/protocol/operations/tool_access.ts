import { Type, type Static } from "typebox";
import { Nullable, Ref } from "../schema.ts";

export const ToolAccess = Type.Object({ tool: Type.String(), main: Type.Boolean(), subagents: Type.Array(Type.String()) });
export type ToolAccess = Static<typeof ToolAccess>;

export const SubagentAccess = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  tools: Type.Array(Type.String()),
  model: Nullable(Type.String()),
});
export type SubagentAccess = Static<typeof SubagentAccess>;

export const ToolAccessResult = Type.Object({
  tools: Type.Array(Ref(ToolAccess)),
  subagents: Type.Array(Ref(SubagentAccess)),
  mcp: Type.Array(Type.String()),
  warnings: Type.Array(Type.String()),
});
export type ToolAccessResult = Static<typeof ToolAccessResult>;
