import { chosenEditor, editedText, editText } from "./editor.ts";
import type { Connection } from "./connection.ts";
import { connect } from "./session.ts";
import { flag, optional, text, U32_MAX, wholeNumber, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson, type Terminal } from "./terminal.ts";

interface Found {
  readonly handover: string | null;
  readonly compacted: boolean;
}

async function found(connection: Connection, terminal: Terminal, index: number | undefined): Promise<Found> {
  if (index === undefined) {
    const page = await connection.operation("log", { turns: 1 }, terminal);
    return { handover: page.handover, compacted: page.handover !== null || page.previous_segment !== null };
  }
  const shown = await connection.operation("segments", { action: "show", index }, terminal);
  return { handover: "messages" in shown ? shown.segment.handover : null, compacted: true };
}

function nothing(index: number | undefined, compacted: boolean): string {
  if (index !== undefined) return `segment ${String(index)} has no handover`;
  return compacted ? "this thread opens with no handover" : "this thread hasn't been compacted, so it has no handover";
}

async function save(invocation: Invocation, connection: Connection, index: number | undefined, value: string | null): Promise<void> {
  const { terminal } = invocation;
  const changed = await connection.operation("segments", { action: "handover", value, ...optional("index", index) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(value === null ? "Cleared the handover\n" : `Saved the handover${index === undefined ? "; it counts from the next message" : ""}\n`);
}

async function handover(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const segment = text(invocation, "segment");
  const index = segment === undefined ? undefined : Number(segment);
  if (flag(invocation, "clear")) return await save(invocation, connection, index, null);
  if (flag(invocation, "edit") && !terminal.inIsTerminal) {
    const typed = (await terminal.readInput()).trim();
    if (typed === "") throw new Error("no text came in to save as the handover; --clear removes it");
    return await save(invocation, connection, index, typed);
  }
  const current = await found(connection, terminal, index);
  if (flag(invocation, "edit")) {
    if (!current.compacted) throw new Error(nothing(index, false));
    const edited = editedText(current.handover ?? "", await editText(chosenEditor(terminal.env), current.handover ?? ""));
    if (edited === undefined) terminal.out("Left the handover as it was\n");
    else await save(invocation, connection, index, edited);
    return;
  }
  if (flag(invocation, "json")) return printJson(terminal, { index: index ?? null, handover: current.handover });
  if (current.handover === null) throw new Error(nothing(index, current.compacted));
  terminal.out(`${current.handover}\n`);
}

export const HANDOVER: CommandSpec = {
  name: "handover",
  about: "Show or edit what a compacted thread opens with",
  more: "Compacting a thread has its character write a handover, which the thread then opens with in place of the turns that were compacted.",
  examples: ["shore handover", "shore handover --edit", "shore handover --edit < handover.md", "shore handover --segment 2"],
  readsThread: true,
  options: [
    { long: "edit", short: "e", help: "Change it in $EDITOR, or to the text piped in; the thread's next message uses the new one" },
    { long: "clear", conflicts: ["edit"], help: "Remove it, so that the thread only says earlier turns aren't shown" },
    { long: "segment", short: "s", value: "INDEX", help: "The handover written when this segment was compacted, instead of the one the thread opens with now", check: wholeNumber(U32_MAX), completes: "segments" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: handover,
};
