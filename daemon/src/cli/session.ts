import type { WebHello } from "../protocol/web.ts";
import { chosenAddress } from "./address.ts";
import { Connection, type Fetch } from "./connection.ts";
import { leafOf, type Invocation } from "./spec.ts";
import { readActiveCharacter, readActiveThread, writeActiveThread } from "./state.ts";
import { printError, Reported } from "./terminal.ts";

export interface Session {
  readonly connection: Connection;
  readonly hello: WebHello;
  readonly character: string;
}

const quoted = (text: string): string => JSON.stringify(text);

function filled(text: string | null | undefined): string | undefined {
  return text === null || text === undefined || text === "" ? undefined : text;
}

function unresolvedThread(invocation: Invocation, requested: string, serving: string, character: string): Reported {
  const problem = `no thread named ${quoted(requested)} for ${character}`;
  printError(invocation.terminal, problem);
  invocation.terminal.err([
    "",
    "  you asked for it with --thread",
    `  the daemon is serving ${quoted(serving)}`,
    "",
    "  shore thread             list the threads that do exist",
    `  shore thread new ${requested}   create it`,
    `  shore thread use ${requested}   make it the saved choice`,
    "",
  ].join("\n"));
  return new Reported(problem);
}

export async function connect(invocation: Invocation, fetcher: Fetch = fetch): Promise<Session> {
  const { terminal, leading } = invocation;
  const addr = chosenAddress(leading.addr, terminal);
  const asked = leading.character ?? readActiveCharacter(terminal.env);
  const thread = leading.thread ?? (asked === undefined ? undefined : readActiveThread(terminal.env, asked));
  let { connection, hello } = await Connection.open(addr, terminal, asked, thread, fetcher);
  const character = filled(hello.selected_character) ?? filled(asked) ?? "Assistant";
  const requested = filled(leading.character);
  const servingCharacter = filled(hello.selected_character);
  if (requested !== undefined && servingCharacter !== undefined && servingCharacter !== requested) {
    throw new Error(`no character named ${quoted(requested)}; the daemon is serving ${quoted(servingCharacter)}. Run \`shore character\` to list them.`);
  }
  const wanted = filled(thread);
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
    terminal.err(`thread ${quoted(wanted)} is unavailable for ${character}; using ${quoted(selected)}\n`);
    try {
      writeActiveThread(terminal.env, character, selected);
    } catch (error) {
      terminal.err(`could not save thread ${quoted(selected)}: ${String(error)}\n`);
    }
  }
  return { connection, hello, character };
}
