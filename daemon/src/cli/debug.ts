import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import type { KeepaliveActivation, KeepalivePingResult, NestedToolCall, RunToolResult, SessionActivated, ToolDescription, ToolRunReport, WakeControlResult } from "../protocol/operations.ts";
import { formatDurationMs, painted, screenOf, sectionHeader, textLines, wrapLine, type Screen } from "./drawing.ts";
import { isRecord, natural } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, list, text, type Check, type CommandSpec, type Invocation } from "./spec.ts";
import { compactDuration } from "./status.ts";
import { printJson } from "./terminal.ts";
import { formatToolOutput } from "./tool_display.ts";
import { indentTo, index, note } from "./vocab.ts";

const BULLET = "•";
const JSON_OPTION = { long: "json", help: "Output raw JSON" } as const;
const RAW_OPTION = { long: "raw", help: "Also print the untruncated result and full nested tool output" } as const;

export const keyValue: Check = (value) => {
  const equals = value.indexOf("=");
  if (equals === -1) return `expected key=value, got '${value}' — pass nested payloads with --input '{...}'`;
  return equals === 0 ? `'${value}' has no argument name before the '='` : undefined;
};

export const jsonObject: Check = (value) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    return `not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  return isRecord(parsed) ? undefined : "must be a JSON object, e.g. '{\"path\":\"notes.md\"}'";
};

export function wakeNowText(screen: Screen, data: WakeControlResult): string {
  return `Started a wake for ${data.character}.\n${data.warning === undefined ? "" : `${painted(screen, "warn", data.warning)}\n`}`;
}

export function keepaliveText(keepalive: KeepaliveActivation): string {
  switch (keepalive.status) {
    case "primed": {
      const paid = keepalive.cache_creation_tokens > 0 ? `wrote ${String(keepalive.cache_creation_tokens)} cache tokens` : `read ${String(keepalive.cache_read_tokens)} cache tokens, no write`;
      return `primed — ${paid}; next ping in ${compactDuration(keepalive.seconds_until_ping)}`;
    }
    case "resumed":
      return `already warm; next ping in ${compactDuration(keepalive.seconds_until_ping)}`;
    case "off":
      return "off — this character's model sets cache_keepalive = off";
    case "unavailable":
    case "skipped":
      return `not armed — ${keepalive.detail}`;
    case "failed":
      return `priming call failed — ${keepalive.detail}`;
  }
}

export function sessionText(data: SessionActivated): string {
  const triggers = data.triggers === null ? "no state (registration failed)" : data.triggers.toLowerCase();
  return `${data.registered ? `Activated ${data.character}.` : `${data.character} was already active.`}\n  Keepalive: ${keepaliveText(data.keepalive)}\n  Triggers: ${triggers}\n`;
}

export function pingText(data: KeepalivePingResult): string {
  const who = `Ping for ${data.character}`;
  if (data.status === "skipped") return `${who}: skipped.\n`;
  const said = data.status === "warm" ? `${who}: warm — read ${String(data.cache_read_tokens)} cached tokens.` : `${who}: COLD — read nothing, wrote ${String(data.cache_creation_tokens)} cache tokens.`;
  return `${said}\n  Sent from: ${data.source}\n  ${data.note}\n`;
}

function definitionText(screen: Screen, data: ToolDescription): string {
  let drawn = sectionHeader(screen, data.tool, data.kind);
  if (!data.enabled) drawn += `${note(screen, "(not enabled for this character — it is not on the wire)")}\n`;
  if (data.description === "") drawn += note(screen, "(no description)");
  for (const line of textLines(data.description)) {
    drawn += line.trim() === "" ? "\n" : wrapLine(line, screen.width - 4).map((wrapped) => `${indentTo(0)}${wrapped}\n`).join("");
  }
  const schema = JSON.stringify(data.input_schema, null, 2).split("\n").map((line) => `${indentTo(0)}${line}\n`).join("");
  return `${drawn}\n${sectionHeader(screen, "input schema", "")}${schema}`;
}

function runNotes(data: ToolRunReport): string[] {
  const notes: string[] = [];
  if (data.rejected) notes.push("refused before dispatch — nothing ran, nothing changed");
  if (data.truncated) {
    const tail = data.raw === null ? " (--raw for the rest)" : " (--raw shown below)";
    notes.push(`truncated — the model would see ${String(Array.from(data.output).length)} of ${String(data.result_chars)} chars${tail}`);
  }
  if (!data.enabled) notes.push("not on this character's tool surface — it ran here, but the model cannot call it (`shore tools`)");
  return notes;
}

function nestedCall(screen: Screen, call: NestedToolCall): string {
  const asked = call.subagent === null ? "" : painted(screen, "muted", `  (ask_${call.subagent})`);
  return `${painted(screen, call.ok ? "good" : "bad", `  ${BULLET} `)}${painted(screen, "active", call.tool)}${asked}\n`
    + `${painted(screen, "muted", `      ${call.input}`)}\n`
    + textLines(call.output).map((line) => `${painted(screen, "muted", `      → ${line}`)}\n`).join("");
}

function reportText(screen: Screen, data: ToolRunReport): string {
  const subtitle = data.kind === "builtin" ? "" : data.kind;
  let drawn = sectionHeader(screen, data.tool, subtitle)
    + `${painted(screen, data.ok ? "good" : "bad", data.ok ? "  ok" : "  failed")}${painted(screen, "muted", `  in ${formatDurationMs(natural(data.duration_ms) ?? 0)}  ${BULLET}  ${String(data.result_chars)} chars`)}\n`
    + runNotes(data).map((line) => note(screen, line)).join("");
  if (data.calls.length > 0) drawn += `\n${sectionHeader(screen, "nested calls", String(data.calls.length))}${data.calls.map((call) => nestedCall(screen, call)).join("")}`;
  const body = data.raw ?? data.output;
  const shown = body === "" ? note(screen, "(the tool returned nothing)") : textLines(formatToolOutput(body)).map((line) => `${indentTo(0)}${line}\n`).join("");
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

async function debugSubagent(invocation: Invocation): Promise<void> {
  await runTool(invocation, { tool: `ask_${text(invocation, "name") ?? ""}`, input: { query: list(invocation, "query").join(" ") }, pairs: {} });
}

export const DEBUG: CommandSpec = {
  name: "debug",
  about: "Start a wake, make the character dormant or awake, or run a tool, by hand",
  run: async ({ terminal }) => {
    terminal.out(index(screenOf(terminal), "debug", "make the daemon do something now, out of band", [
      ["debug wake-now", "start a wake now"],
      ["debug set-dormant", "make the character dormant"],
      ["debug set-awake", "make the character awake again"],
      ["debug keepalive-ping", "send a cache keepalive ping now"],
      ["debug start-triggers", "start triggers and keepalive without a message"],
      ["debug tool <name>", "run one tool by hand"],
      ["debug subagent <name>", "ask one subagent directly"],
    ]));
  },
  commands: [
    { name: "wake-now", aliases: ["wake_now"], about: "Start a wake in the character's home thread now", run: plain("wake_now", {}, wakeNowText) },
    { name: "set-dormant", aliases: ["set_dormant"], about: "Make the character dormant: nothing wakes it until your next message", run: plain("set_dormant", {}, (_screen, data) => `${data.character} is now dormant.\n`) },
    { name: "set-awake", aliases: ["set_active"], about: "Make the character awake again, so its triggers can wake it", run: plain("set_active", {}, (_screen, data) => `${data.character} is now active.\n`) },
    { name: "keepalive-ping", aliases: ["keepalive_ping_now"], about: "Send a cache keepalive ping now and say whether it read the cache", run: plain("keepalive_ping_now", {}, (_screen, data) => pingText(data)) },
    { name: "start-triggers", aliases: ["session_activate"], about: "Start this character's triggers and cache keepalive without sending a message", run: plain("session_activate", {}, (_screen, data) => sessionText(data)) },
    {
      name: "tool",
      about: "Run one tool by hand and print what the model would get back",
      more: "It runs for real: `bash` runs commands on the daemon's machine, and\n`ask_<subagent>` spends tokens.\n\n`shore debug tool bash \"command=cat notes.md\"`\n`shore debug tool search query=cache mode=hybrid`\n`shore debug tool ask_librarian query=\"what did we decide about TTLs\"`",
      args: [
        { name: "NAME", completes: "tools", help: "A built-in tool, `ask_<subagent>`, or `mcp__<server>__<tool>`" },
        { name: "ARGS", optional: true, many: true, check: keyValue, completes: "tool-arguments", help: "Arguments as key=value" },
      ],
      options: [
        { long: "input", value: "INPUT", check: jsonObject, help: "All the arguments as a JSON object, for nested values; key=value pairs override it" },
        { long: "describe", help: "Print the tool's description as the character sees it, instead of running it" },
        RAW_OPTION,
        JSON_OPTION,
      ],
      run: debugTool,
    },
    {
      name: "subagent",
      about: "Ask a subagent something directly, as the character would",
      args: [
        { name: "NAME", completes: "subagents", help: "Subagent name, without the `ask_` prefix" },
        { name: "QUERY", many: true, help: "The query to send" },
      ],
      options: [RAW_OPTION, JSON_OPTION],
      run: debugSubagent,
    },
  ],
};
