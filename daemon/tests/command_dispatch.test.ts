import { expect, test } from "bun:test";

import { runCharacterlessCommand, runCommand, type CommandDeps, type CommandSession } from "../src/commands/dispatch.ts";
import { CommandError, engineError, notFound } from "../src/commands/errors.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { InvalidAlt, MessageNotFound } from "../src/engine/message_store.ts";
import type { Command } from "../src/protocol/Command.ts";
import { rejectionOf } from "./support/outcome.ts";

const session = {} as CommandSession;
const deps = {} as CommandDeps;
const command = (name: string): Command => ({ name, args: {} }) as unknown as Command;

async function refusal(run: () => unknown): Promise<unknown> {
  const error = await rejectionOf(Promise.resolve().then(run));
  return error instanceof CommandError ? [error.code, error.message] : error;
}

test("a command that doesn't exist is refused by name, with or without a character", async () => {
  expect(await refusal(() => runCommand({} as ConversationEngine, session, deps, command("nope")))).toEqual(["invalid_request", "Unknown command: nope"]);
  expect(await refusal(() => runCharacterlessCommand(session, deps, command("nope")))).toEqual(["invalid_request", "Command 'nope' requires a character"]);
});

test("a command about a character's threads is refused without a character", async () => {
  expect(await refusal(() => runCharacterlessCommand(session, deps, command("list_threads")))).toEqual(["invalid_request", "Command 'list_threads' requires a character"]);
});

test("an engine's missing message is not found, its bad alternative is an invalid request, and anything else is an internal error", () => {
  const described = (error: unknown) => {
    const refused = engineError(error);
    return [refused.code, refused.message];
  };
  expect(described(new MessageNotFound("m1"))).toEqual(["not_found", "message not found: m1"]);
  expect(described(new InvalidAlt("no such alternative"))).toEqual(["invalid_request", "no such alternative"]);
  expect(described(new Error("disk full"))).toEqual(["internal_error", "disk full"]);
});

test("a command's error says it is one", () => {
  expect(String(notFound("gone"))).toBe("CommandError: gone");
});
