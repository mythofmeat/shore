import type { Message, Role } from "../protocol/types.ts";
import { screenOf } from "./drawing.ts";
import { followEvents, followJsonEvents } from "./reply.ts";
import { connect } from "./session.ts";
import { flag, messageRef, text, U32_MAX, wholeNumber, type CommandSpec, type Invocation } from "./spec.ts";
import { MESSAGE_REFS } from "./msg.ts";
import { printJson } from "./terminal.ts";
import { drawnLog, everyThreadFrame, messageWords, plainLog, segmentFrame, type LogFilter } from "./transcript.ts";

const ROLES: Readonly<Record<string, Role>> = { user: "user", character: "assistant", system: "system" };

function contents(messages: readonly Pick<Message, "content">[]): string {
  return messages.map((message) => `${message.content}\n`).join("");
}

async function log(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const filter: LogFilter = { reasoning: flag(invocation, "reasoning"), tools: flag(invocation, "tools") };
  const asked = text(invocation, "role");
  const role = asked === undefined ? undefined : ROLES[asked];
  const roleArg = role === undefined ? {} : { role };
  const screen = screenOf(terminal);
  const shown = (messages: Parameters<typeof plainLog>[0], frame: Parameters<typeof plainLog>[1]): string => (screen.decorated ? drawnLog(screen, messages, frame, character, filter) : plainLog(messages, frame, character, filter));
  const ref = text(invocation, "msg_ref");
  if (ref !== undefined) {
    const message = await connection.operation("get", { ref, ...roleArg }, terminal);
    if (flag(invocation, "json")) printJson(terminal, message);
    else terminal.out(flag(invocation, "content") ? messageWords(message) : shown([message], undefined));
    return;
  }
  if (flag(invocation, "all")) {
    const recent = await connection.operation("recent_messages", { turns: Number(text(invocation, "turns")), ...roleArg }, terminal);
    if (flag(invocation, "json")) printJson(terminal, recent);
    else terminal.out(flag(invocation, "content") ? contents(recent.messages) : shown(recent.messages, everyThreadFrame(recent)));
    return;
  }
  const events = flag(invocation, "follow") ? await connection.follow() : undefined;
  const segment = text(invocation, "segment");
  const page = await connection.operation("log", { turns: Number(text(invocation, "turns")), ...roleArg, ...(segment === undefined ? {} : { segment: Number(segment) }) }, terminal);
  if (flag(invocation, "json")) {
    if (events !== undefined) {
      terminal.out(`${JSON.stringify(page)}\n`);
      await followJsonEvents(events, terminal, role);
      return;
    }
    printJson(terminal, page);
    return;
  }
  if (flag(invocation, "content")) terminal.out(contents(page.messages));
  else terminal.out(shown(page.messages, segmentFrame(page, new Date())));
  if (events !== undefined) await followEvents(events, terminal, { role, name: character, filter, previousSegment: page.previous_segment?.index });
}

export const LOG: CommandSpec = {
  name: "log",
  about: "Show conversation history",
  examples: ["shore log", "shore log -n 5 --tools", "shore log -f", "shore log --segment 3", "shore log --all -n 10 --role character"],
  readsThread: true,
  args: [{ name: "MSG_REF", help: `Show a single message (${MESSAGE_REFS})`, optional: true, hyphens: true, check: messageRef, suggests: ["last", "-1", "-2", "-3"], completes: "messages" }],
  options: [
    { long: "turns", short: "n", value: "COUNT", help: "Maximum number of turns to show", default: "64", check: wholeNumber(U32_MAX) },
    { long: "all", short: "a", help: "Show the latest turns across all of the character's threads, archived segments included", conflicts: ["msg_ref", "segment", "follow"] },
    { long: "segment", short: "s", value: "INDEX", help: "Show archived segment INDEX instead of current context", conflicts: ["msg_ref", "follow"], check: wholeNumber(U32_MAX), completes: "segments" },
    { long: "role", value: "ROLE", help: "Filter messages by role", choices: Object.keys(ROLES) },
    { long: "follow", short: "f", help: "Stream new messages as they arrive" },
    { long: "json", help: "Output raw JSON" },
    { long: "content", help: "Print message text only" },
    { long: "reasoning", help: "Include model reasoning blocks" },
    { long: "tools", help: "Include tool calls and results" },
  ],
  run: log,
};
