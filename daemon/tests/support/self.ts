import type { ToolContext } from "../../src/tools/dispatch.ts";
import { runSelfCommand } from "../../src/tools/self_commands.ts";
import type { SelfCommand } from "../../src/tools/self_desk.ts";

export async function selfCommand(command: SelfCommand, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const answer = await runSelfCommand(command, input, ctx);
  if (answer.failed) throw new Error(answer.output);
  return answer.output;
}

function quoted(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

export function selfLine(...words: string[]): string {
  return ["shore", "self", ...words].map(quoted).join(" ");
}

export function selfCall(id: string, ...words: string[]): { type: "tool_use"; id: string; name: "bash"; input: { command: string } } {
  return { type: "tool_use", id, name: "bash", input: { command: selfLine(...words) } };
}

export function printed(result: unknown): string {
  return String(result).replace(/^bash: exit \d+\nworkdir: [^\n]*\n?/, "").replace(/^stderr:\n/, "");
}

export function shellCall(...words: string[]): { name: "bash"; input: { command: string } } {
  return { name: "bash", input: { command: selfLine(...words) } };
}
