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

function argWord(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value) ?? "";
}

function optionWords(input: Record<string, unknown>, options: Record<string, string>): string[] {
  return Object.entries(options).flatMap(([field, option]) => {
    const value = input[field];
    if (value === undefined || value === false) return [];
    if (value === true) return [option];
    if (Array.isArray(value)) return value.length === 0 ? [`--no-${option.slice(2)}s`] : value.flatMap((each) => [option, argWord(each)]);
    return [option, argWord(value)];
  });
}

function wordsFor(name: string, input: Record<string, unknown>): string[] {
  switch (name) {
    case "send_message":
      return ["send", ...optionWords(input, { thread: "--to", push: "--push" }), "--", argWord(input["text"] ?? "")];
    case "wake_in_thread":
      return ["wake", ...optionWords(input, { when: "--when", limit: "--limit", overwrite: "--overwrite", call_off: "--call-off" }), "--", argWord(input["thread"] ?? ""), ...(input["reason"] === undefined ? [] : [argWord(input["reason"])])];
    case "threads": {
      const { action, name: thread, ...rest } = input;
      return ["thread", argWord(action), ...optionWords(rest, { label: "--label", purpose: "--purpose", pins: "--file", opening: "--opening", folder: "--folder", sealed_until: "--sealed-until" }), "--", argWord(thread ?? "")];
    }
    case "list_triggers":
      return ["triggers"];
    case "guide":
      return ["guide", ...(input["topic"] === undefined ? [] : [argWord(input["topic"])])];
    default:
      throw new Error(`${name} is not one of the tools shore self took over`);
  }
}

export function shellCall(name: string, input: Record<string, unknown>): { name: "bash"; input: { command: string } } {
  return { name: "bash", input: { command: selfLine(...wordsFor(name, input)) } };
}
