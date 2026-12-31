const CALLS_BY_KIND: ReadonlyMap<string, readonly string[]> = new Map([
  ["message", ["message"]],
  ["message_no_tools", ["message"]],
  ["message_with_tools", ["message", "tool_loop"]],
  ["tool_loop", ["tool_loop"]],
  ["wake", ["wake", "wake_tool_loop"]],
  ["keepalive", ["keepalive"]],
  ["compaction", ["compaction", "label"]],
  ["dreaming", ["dreaming", "dreaming_tool_loop"]],
  ["memory_query", ["memory_query"]],
  ["subagent", ["subagent"]],
]);

const KNOWN_ONCE_FINISHED: ReadonlySet<string> = new Set(["message_no_tools", "message_with_tools"]);

export function callTypesOfKinds(kinds: readonly string[]): string[] {
  return [...new Set(kinds.flatMap((kind) => CALLS_BY_KIND.get(kind) ?? []))];
}

export function finishedKinds(kinds: readonly string[]): { callTypes: string[]; byEnding: string[] } {
  return {
    callTypes: callTypesOfKinds(kinds.filter((kind) => !KNOWN_ONCE_FINISHED.has(kind))),
    byEnding: kinds.filter((kind) => KNOWN_ONCE_FINISHED.has(kind)),
  };
}
