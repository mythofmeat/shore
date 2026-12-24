import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import type { KeepaliveActivation, KeepalivePingResult, RunToolResult, SessionActivated, ToolDescription, ToolRunReport } from "../protocol/operations.ts";
import { formatDurationMs, painted, screenOf, textLines, wrapLine, type Screen } from "./drawing.ts";
import { isRecord, natural } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, list, text, type Check, type CommandSpec, type Invocation } from "./spec.ts";
import { compactDuration } from "./status.ts";
import { printJson } from "./terminal.ts";
import { formatToolOutput } from "./tool_display.ts";
import { indentTo, note, section } from "./vocab.ts";

const JSON_OPTION = { long: "json", help: "Output raw JSON" } as const;
const RAW_OPTION = { long: "raw", help: "Print untruncated output" } as const;

export const keyValue: Check = (value) => {
  const equals = value.indexOf("=");
  if (equals === -1) return `expected key=value, got '${value}'; use --input '{...}' for nested JSON`;
  return equals === 0 ? `missing key name before '=' in '${value}'` : undefined;
};

export const jsonObject: Check = (value) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    return `invalid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  return isRecord(parsed) ? undefined : "expected a JSON object, e.g. '{\"path\":\"notes.md\"}'";
};

function cacheTokens(tokens: number): string {
  return `${String(tokens)} cache ${tokens === 1 ? "token" : "tokens"}`;
}

export function keepaliveText(keepalive: KeepaliveActivation): string {
  switch (keepalive.status) {
    case "primed": {
      const paid = keepalive.cache_creation_tokens > 0 ? `wrote ${cacheTokens(keepalive.cache_creation_tokens)}` : `read ${cacheTokens(keepalive.cache_read_tokens)}, wrote 0`;
      return `started (${paid}); next ping in ${compactDuration(keepalive.seconds_until_ping)}`;
    }
    case "resumed":
      return `already warm; next ping in ${compactDuration(keepalive.seconds_until_ping)}`;
    case "off":
      return "disabled (model sets cache_keepalive = off)";
    case "unavailable":
    case "skipped":
      return `not started: ${keepalive.detail}`;
    case "failed":
      return `initial ping failed: ${keepalive.detail}`;
  }
}

export function sessionText(data: SessionActivated): string {
  return `${data.registered ? `Started cache keepalive for ${data.character}` : `Cache keepalive already running for ${data.character}`}\n  keepalive  ${keepaliveText(data.keepalive)}\n`;
}

export function pingText(data: KeepalivePingResult): string {
  const who = `Keepalive ping for ${data.character}`;
  if (data.status === "skipped") return `${who}: skipped (${data.reason})\n`;
  const said = data.status === "warm" ? `${who}: cache warm (read ${cacheTokens(data.cache_read_tokens)})` : `${who}: cache cold (wrote ${cacheTokens(data.cache_creation_tokens)})`;
  return `${said}\n  source     ${data.source}\n  ${data.note}\n`;
}

function definitionText(screen: Screen, data: ToolDescription): string {
  let drawn = section(screen, data.tool, data.kind);
  if (!data.enabled) drawn += `${note(screen, "disabled for this character (hidden from the model)")}\n`;
  if (data.description === "") drawn += note(screen, "(no description)");
  for (const line of textLines(data.description)) {
    drawn += line.trim() === "" ? "\n" : wrapLine(line, screen.width - 4).map((wrapped) => `${indentTo(0)}${wrapped}\n`).join("");
  }
  const schema = JSON.stringify(data.input_schema, null, 2).split("\n").map((line) => `${indentTo(0)}${line}\n`).join("");
  return `${drawn}\n${section(screen, "input schema")}${schema}`;
}

function runNotes(data: ToolRunReport): string[] {
  const notes: string[] = [];
  if (data.rejected) notes.push("rejected before execution; no changes made");
  if (data.truncated) {
    const tail = data.raw === null ? " (pass --raw for full output)" : " (showing full output below)";
    notes.push(`truncated: model sees ${String(Array.from(data.output).length)} of ${String(data.result_chars)} chars${tail}`);
  }
  if (!data.enabled) notes.push("disabled for this character: ran directly, but unavailable to the model (see `shore config tools`)");
  return notes;
}

function reportText(screen: Screen, data: ToolRunReport): string {
  const subtitle = data.kind === "builtin" ? "" : data.kind;
  const drawn = section(screen, data.tool, subtitle)
    + `${painted(screen, data.ok ? "good" : "bad", data.ok ? "  ok" : "  failed")}${painted(screen, "muted", ` · ${formatDurationMs(natural(data.duration_ms) ?? 0)} · ${String(data.result_chars)} characters`)}\n`
    + runNotes(data).map((line) => note(screen, line)).join("");
  const body = data.raw ?? data.output;
  const shown = body === "" ? note(screen, "(empty output)") : textLines(formatToolOutput(body)).map((line) => `${indentTo(0)}${line}\n`).join("");
  return `${drawn}\n${shown}`;
}

export function runToolText(screen: Screen, data: RunToolResult): string {
  return "mode" in data ? definitionText(screen, data) : reportText(screen, data);
}

function plain<N extends OperationName>(name: N, args: OperationInput<N>, render: (screen: Screen, data: OperationResult<N>) => string): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    terminal.out(render(screenOf(terminal), await connection.operation(name, args, terminal)));
  };
}

async function runTool(invocation: Invocation, args: { readonly tool: string; readonly input: Record<string, unknown>; readonly pairs: Record<string, string>; readonly describe?: boolean }): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("run_tool", { ...args, raw: flag(invocation, "raw") }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(runToolText(screenOf(terminal), data));
}

function pairsOf(invocation: Invocation): Record<string, string> {
  return Object.fromEntries(list(invocation, "args").map((pair) => {
    const equals = pair.indexOf("=");
    return [pair.slice(0, equals), pair.slice(equals + 1)];
  }));
}

async function debugTool(invocation: Invocation): Promise<void> {
  const input = text(invocation, "input");
  await runTool(invocation, {
    tool: text(invocation, "name") ?? "",
    input: input === undefined ? {} : (JSON.parse(input) as Record<string, unknown>),
    pairs: pairsOf(invocation),
    describe: flag(invocation, "describe"),
  });
}

export const CONTROL: readonly CommandSpec[] = [
  { name: "start-keepalive", about: "Start cache keepalive without sending a message", run: plain("session_activate", {}, (_screen, data) => sessionText(data)) },
];

export const DEBUG: CommandSpec = {
  name: "debug",
  about: "Run tools directly or test cache keepalive",
  commands: [
    { name: "keepalive-ping", about: "Send a cache keepalive ping immediately and report cache status", run: plain("keepalive_ping_now", {}, (_screen, data) => pingText(data)) },
    {
      name: "tool",
      about: "Execute a tool directly and print its output",
      more: "Executes for real on the daemon host (e.g. `bash` runs shell commands).",
      examples: ["shore debug tool bash \"command=cat notes.md\"", "shore debug tool read file_path=notes.md limit=20"],
      args: [
        { name: "NAME", completes: "tools", help: "Built-in tool name or `mcp__<server>__<tool>`" },
        { name: "ARGS", optional: true, many: true, check: keyValue, completes: "tool-arguments", help: "Tool arguments as key=value pairs" },
      ],
      options: [
        { long: "input", value: "INPUT", check: jsonObject, help: "Tool arguments as a JSON object (overridden by key=value pairs)" },
        { long: "describe", help: "Print tool description and input schema instead of executing" },
        RAW_OPTION,
        JSON_OPTION,
      ],
      run: debugTool,
    },
  ],
};
