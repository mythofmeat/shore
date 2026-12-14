import type { ToolPhase } from "../tools/execute.ts";
import type { SidecarRequest } from "./types.ts";

export const ASIDE_CALL_TYPE = "compaction";

export const ASIDE_TOOL_ROUNDS = 2;

export function isAside(request: Pick<SidecarRequest, "context">): boolean {
  return request.context?.call_type === ASIDE_CALL_TYPE;
}

export function refusingTools(refusal: string): ToolPhase {
  return {
    messages: [],
    recordTurn: () => {},
    runTool: (use) => Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: refusal, is_error: true }),
    native: {
      shell: () => Promise.resolve({ env: {}, close: () => {} }),
      begin: () => Promise.resolve({ refused: refusal }),
    },
  };
}
