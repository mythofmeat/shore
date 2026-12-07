import { Type, type Static } from "typebox";
import { Ref } from "../schema.ts";

export const ToolAccess = Type.Object({ tool: Type.String(), main: Type.Boolean() });
export type ToolAccess = Static<typeof ToolAccess>;

export const ToolAccessResult = Type.Object({
  tools: Type.Array(Ref(ToolAccess)),
  mcp: Type.Array(Type.String()),
  warnings: Type.Array(Type.String()),
});
export type ToolAccessResult = Static<typeof ToolAccessResult>;
