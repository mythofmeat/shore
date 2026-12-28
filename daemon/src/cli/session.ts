import type { WebHello } from "../protocol/web.ts";
import { chosenAddress } from "./address.ts";
import { Connection, type Fetch } from "./connection.ts";
import { leafOf, type Invocation, type Leading } from "./spec.ts";
import { readActiveCharacter, readActiveThread, writeActiveThread } from "./state.ts";
import { printError, Reported, type Terminal } from "./terminal.ts";

export interface Session {
  readonly connection: Connection;
  readonly hello: WebHello;
  readonly character: string;
}

const quoted = (text: string): string => JSON.stringify(text);

function filled(text: string | null | undefined): string | undefined {
  return text === null || text === undefined || text === "" ? undefined : text;
}

export function characterNotFound(name: string): Error {
  return new Error(`character ${quoted(name)} not found; run \`shore character\` to list available characters`);
}

function unresolvedThread(invocation: Invocation, requested: string, serving: string, character: string): Reported {
  const problem = `thread ${quoted(requested)} not found for ${character}`;
  printError(invocation.terminal, problem);
  invocation.terminal.err([
    "",
    "  requested via --thread",
    `  daemon default: ${quoted(serving)}`,
    "",
    "  shore thread             list available threads",
    `  shore thread new ${requested}   create thread`,
    `  shore thread use ${requested}   set as active thread`,
    "",
  ].join("\n"));
  return new Reported(problem);
}

interface Opened {
  readonly connection: Connection;
  readonly hello: WebHello;
  readonly thread: string | undefined;
  readonly missing?: string;
}

export async function openChosen(addr: string, terminal: Terminal, named: Pick<Leading, "character" | "thread">, fetcher: Fetch = fetch): Promise<Opened> {
  const asked = named.character ?? readActiveCharacter(terminal.env);
  const thread = named.thread ?? (asked === undefined ? undefined : readActiveThread(terminal.env, asked));
  const opened = await Connection.open(addr, terminal, asked, thread, fetcher);
  const missing = filled(asked);
  if (missing === undefined || opened.hello.selected_character === missing) return { ...opened, thread };
  if (named.character === undefined) return { ...(await Connection.open(addr, terminal, undefined, named.thread, fetcher)), thread: named.thread, missing };
  opened.connection.character = missing;
  return { ...opened, thread, missing };
}

export async function connect(invocation: Invocation, fetcher: Fetch = fetch): Promise<Session> {
  const { terminal, leading } = invocation;
  const addr = chosenAddress(leading.addr, terminal);
  const opened = await openChosen(addr, terminal, leading, fetcher);
  const { missing } = opened;
  let { connection, hello } = opened;
  const character = filled(connection.character) ?? "Assistant";
  if (missing !== undefined && leading.character !== undefined) {
    if (leafOf(invocation.path).readsThread === true) throw characterNotFound(missing);
    return { connection, hello, character };
  }
  if (missing !== undefined && connection.character !== undefined) terminal.err(`character ${quoted(missing)} not found; falling back to ${quoted(character)}\n`);
  const wanted = filled(opened.thread);
  const serving = filled(hello.selected_thread);
  if (wanted === undefined || serving === undefined || serving === wanted) return { connection, hello, character };
  if (leading.thread !== undefined && !leading.threadFromEnv) {
    if (leafOf(invocation.path).readsThread === true) throw unresolvedThread(invocation, wanted, serving, character);
    return { connection, hello, character };
  }
  const saved = leading.thread === undefined ? undefined : readActiveThread(terminal.env, character);
  if (saved !== undefined && saved !== wanted && saved !== serving) ({ connection, hello } = await Connection.open(addr, terminal, character, saved, fetcher));
  const selected = hello.selected_thread;
  if (selected !== undefined && selected !== null) {
    terminal.err(`thread ${quoted(wanted)} not found for ${character}; falling back to ${quoted(selected)}\n`);
    try {
      writeActiveThread(terminal.env, character, selected);
    } catch (error) {
      terminal.err(`failed to save active thread ${quoted(selected)}: ${String(error)}\n`);
    }
  }
  return { connection, hello, character };
}
