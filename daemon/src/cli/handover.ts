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
  return compacted ? "thread has no opening handover" : "thread has not been compacted yet";
}

async function save(invocation: Invocation, connection: Connection, index: number | undefined, value: string | null): Promise<void> {
  const { terminal } = invocation;
  const changed = await connection.operation("segments", { action: "handover", value, ...optional("index", index) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(value === null ? "Cleared handover\n" : `Saved handover${index === undefined ? " (active on next message)" : ""}\n`);
}

async function handover(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const segment = text(invocation, "segment");
  const index = segment === undefined ? undefined : Number(segment);
  if (flag(invocation, "clear")) return await save(invocation, connection, index, null);
  if (flag(invocation, "edit") && !terminal.inIsTerminal) {
    const typed = (await terminal.readInput()).trim();
    if (typed === "") throw new Error("empty input; pass --clear to remove the handover");
    return await save(invocation, connection, index, typed);
  }
  const current = await found(connection, terminal, index);
  if (flag(invocation, "edit")) {
    if (!current.compacted) throw new Error(nothing(index, false));
    const edited = editedText(current.handover ?? "", await editText(chosenEditor(terminal.env), current.handover ?? ""));
    if (edited === undefined) terminal.out("Handover unchanged\n");
    else await save(invocation, connection, index, edited);
    return;
  }
  if (flag(invocation, "json")) return printJson(terminal, { index: index ?? null, handover: current.handover });
  if (current.handover === null) throw new Error(nothing(index, current.compacted));
  terminal.out(`${current.handover}\n`);
}

export const HANDOVER: CommandSpec = {
  name: "handover",
  about: "Show, edit, or clear a thread's handover",
  more: "Compacting a thread generates a handover summary that replaces archived turns at the start of the context.",
  examples: ["shore handover", "shore handover --edit", "shore handover --edit < handover.md", "shore handover --segment 2"],
  readsThread: true,
  options: [
    { long: "edit", short: "e", help: "Edit in $EDITOR or read from standard input (active on next message)" },
    { long: "clear", conflicts: ["edit"], help: "Remove the handover" },
    { long: "segment", short: "s", value: "INDEX", help: "Show or edit the compaction handover for segment INDEX instead of the opening handover", check: wholeNumber(U32_MAX), completes: "segments" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: handover,
};
