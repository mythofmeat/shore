import type { Role } from "../protocol/types.ts";
import { screenOf } from "./drawing.ts";
import { followEvents } from "./reply.ts";
import { connect } from "./session.ts";
import { flag, messageRef, text, U32_MAX, wholeNumber, type CommandSpec, type Invocation } from "./spec.ts";
import { drawnLog, messageWords, plainLog, segmentFrame, type LogFilter } from "./transcript.ts";

const ROLES: Readonly<Record<string, Role>> = { user: "user", assistant: "assistant", character: "assistant", system: "system" };

function printJson(invocation: Invocation, data: unknown): void {
  invocation.terminal.out(`${JSON.stringify(data, null, 2)}\n`);
}

async function log(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const filter: LogFilter = { reasoning: flag(invocation, "reasoning"), tools: flag(invocation, "tools"), subagentTools: flag(invocation, "subagent-tools") };
  const asked = text(invocation, "role");
  const role = asked === undefined ? undefined : ROLES[asked];
  const roleArg = role === undefined ? {} : { role };
  const screen = screenOf(terminal);
  const shown = (messages: Parameters<typeof plainLog>[0], frame: Parameters<typeof plainLog>[1]): string => (screen.decorated ? drawnLog(screen, messages, frame, character, filter) : plainLog(messages, frame, character, filter));
  const ref = text(invocation, "msg_ref");
  if (ref !== undefined) {
    const message = await connection.operation("get", { ref, ...roleArg }, terminal);
    if (flag(invocation, "json")) printJson(invocation, message);
    else terminal.out(flag(invocation, "content") ? messageWords(message) : shown([message], undefined));
    return;
  }
  const events = flag(invocation, "follow") ? await connection.follow() : undefined;
  const segment = text(invocation, "segment");
  const page = await connection.operation("log", { turns: Number(text(invocation, "turns")), ...roleArg, ...(segment === undefined ? {} : { segment: Number(segment) }) }, terminal);
  if (flag(invocation, "json")) printJson(invocation, page);
  else if (flag(invocation, "content")) terminal.out(page.messages.map((message) => `${message.content}\n`).join(""));
  else terminal.out(shown(page.messages, segmentFrame(page, new Date())));
  if (events !== undefined) await followEvents(events, terminal, { role, name: character, filter, previousSegment: page.previous_segment?.index });
}

export const LOG: CommandSpec = {
  name: "log",
  about: "Show the conversation",
  readsThread: true,
  args: [{ name: "MSG_REF", help: "Message reference — show a single message (last, -1, 3, etc.)", optional: true, hyphens: true, check: messageRef, suggests: ["last", "-1", "-2", "-3"], completes: "messages" }],
  options: [
    { long: "turns", short: "n", value: "COUNT", help: "Number of turns to show", default: "64", check: wholeNumber(U32_MAX) },
    { long: "segment", short: "s", value: "SEGMENT", help: "Read a segment of compacted turns instead of the current context", conflicts: ["msg_ref", "follow"], check: wholeNumber(U32_MAX), completes: "segments" },
    { long: "role", value: "ROLE", help: "Show only messages from one role", choices: Object.keys(ROLES) },
    { long: "follow", short: "f", help: "Follow mode: keep listening for new messages" },
    { long: "json", help: "Output raw JSON" },
    { long: "content", help: "Output only message content (no metadata)" },
    { long: "reasoning", help: "Also show reasoning/thinking blocks (hidden by default)" },
    { long: "tools", help: "Also show tool calls and their results (hidden by default)" },
    { long: "subagent-tools", help: "Also show the tools subagents call, in --follow (hidden by default)" },
  ],
  run: log,
};
