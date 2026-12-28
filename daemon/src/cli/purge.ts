import { pushUndo } from "../commands/purge_undo.ts";
import type { OperationInput } from "../operations/types.ts";
import type { PurgeCommit, Purged, PurgeHandover, PurgeReader, PurgeRemoved } from "../protocol/operations.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, optional, text, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, type Terminal } from "./terminal.ts";
import { clock, parseTimestamp } from "./transcript.ts";
import { section } from "./vocab.ts";

const REMOVED: readonly (readonly [keyof Omit<PurgeRemoved, "messages">, string, string])[] = [
  ["sessions", "model session", "model sessions"],
  ["transcript_entries", "stored transcript entry", "stored transcript entries"],
  ["claude_code_files", "Claude Code file", "Claude Code files"],
  ["captures", "captured call", "captured calls"],
  ["pictures", "sent picture", "sent pictures"],
  ["commits", "commit", "commits"],
  ["outputs", "tool output", "tool outputs"],
];

const MATCHED: Readonly<Record<PurgeReader["matched"], string>> = { id: "references a purged message ID", time: "queried purged time range", text: "quotes purged text" };

function many(count: number, one: string, more: string): string {
  return `${String(count)} ${count === 1 ? one : more}`;
}

function commitLine(commit: PurgeCommit): string {
  return `  ${commit.repo}  ${commit.ref}  ${commit.from.slice(0, 12)}..${commit.to.slice(0, 12)}\n`;
}

function pushedLines(commit: PurgeCommit): string {
  const undo = pushUndo(commit);
  return undo === undefined ? commitLine(commit) : `${commitLine(commit)}    ${undo}\n`;
}

function readerLine(reader: PurgeReader): string {
  const at = parseTimestamp(reader.at);
  return `  ${reader.thread}  ${at === undefined ? reader.at : clock(at)}  ${reader.msg_id}  ${reader.tool}, ${MATCHED[reader.matched]}\n`;
}

function handoverLine({ thread, segment }: PurgeHandover): string {
  return `  ${thread}  shore -t ${thread} handover --segment ${String(segment)} --edit\n`;
}

export const PURGE_OPTIONS: readonly OptionSpec[] = [
  { long: "yes", short: "y", help: "Skip confirmation prompt" },
  { long: "dry-run", help: "Preview what would be purged without deleting anything" },
];

export function purgedText(screen: Screen, data: Purged): string {
  const verb = data.dry_run === true ? "Would purge" : "Purged";
  const lines = data.threads.filter((each) => each.deleted.length > 0).map((each) => {
    const where = each.segment === null ? `"${each.thread}"` : `segment ${String(each.segment)} of "${each.thread}"`;
    return `${verb} ${many(each.deleted.length, "message", "messages")} from ${where}\n`;
  });
  const elsewhere = data.removed.messages - data.threads.reduce((sum, each) => sum + each.deleted.length, 0);
  if (elsewhere > 0) lines.push(`${verb} ${many(elsewhere, "message", "messages")} cross-posted in other threads\n`);
  const also = REMOVED.filter(([key]) => data.removed[key] > 0).map(([key, one, more]) => many(data.removed[key], one, more));
  if (also.length > 0) lines.push(`${data.dry_run === true ? "Would also remove" : "Also removed"} ${also.join(", ")}\n`);
  if (data.pushed.length > 0) lines.push(section(screen, "Pushed commits left in place", "run the command under each to revert on remote"), ...data.pushed.map(pushedLines));
  if (data.moved.length > 0) lines.push(section(screen, "Modified commits left in place"), ...data.moved.map(commitLine));
  if (data.readers.length > 0) lines.push(section(screen, "Subsequent turns referencing purged messages"), ...data.readers.map(readerLine));
  if (data.handovers.length > 0) lines.push(section(screen, "Subsequent handovers", "may still reference purged messages"), ...data.handovers.map(handoverLine));
  return lines.join("");
}

async function confirmed(terminal: Terminal, prompt: string, what: string): Promise<boolean> {
  if (!terminal.inIsTerminal) throw new Error(`${what} cannot be undone; pass --yes to confirm (or --dry-run to preview)`);
  terminal.err(`${prompt} [y/N]\n`);
  const answer = (await terminal.readLine()).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

function purging(
  args: (invocation: Invocation) => OperationInput<"purge">,
  describe: (invocation: Invocation) => { readonly prompt: string; readonly what: string },
): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const dry = flag(invocation, "dry-run");
    if (!dry && !flag(invocation, "yes")) {
      const { prompt, what } = describe(invocation);
      if (!(await confirmed(terminal, prompt, what))) {
        terminal.err("Cancelled; nothing purged\n");
        return;
      }
    }
    const data = await connection.operation("purge", { ...args(invocation), ...optional("dry_run", dry || undefined) }, terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(purgedText(screenOf(terminal), data));
  };
}

export const purgeRefs = purging(
  (invocation) => ({ refs: [...list(invocation, "msg_refs")] }),
  (invocation) => {
    const refs = list(invocation, "msg_refs");
    return {
      prompt: `Permanently purge ${refs.join(", ")} and all associated artifacts?`,
      what: `purging ${refs.join(", ")}`,
    };
  },
);
export const purgeSince = purging(
  (invocation) => ({ since: text(invocation, "time") ?? "" }),
  (invocation) => {
    const since = text(invocation, "time") ?? "";
    return {
      prompt: `Permanently roll back and purge all turns across all threads since ${since}?`,
      what: `rolling back since ${since}`,
    };
  },
);
export const purgeSegment = purging(
  (invocation) => ({ segment: Number(text(invocation, "index")) }),
  (invocation) => {
    const index = text(invocation, "index") ?? "";
    return {
      prompt: `Permanently purge all messages in segment ${index} and all associated artifacts?`,
      what: `purging segment ${index}`,
    };
  },
);
