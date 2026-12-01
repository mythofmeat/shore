import { expect, test } from "bun:test";

import { ToolLoopStop } from "../src/llm/tool_loop_control.ts";

test("the error that ends a tool loop early names itself, so one that escapes reads as the loop stopping and not as a failure", () => {
  const stop = new ToolLoopStop();

  expect([stop instanceof Error, String(stop)]).toEqual([true, "ToolLoopStop: Tool workflow finished"]);
});
