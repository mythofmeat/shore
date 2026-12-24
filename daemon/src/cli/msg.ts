import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { basename } from "node:path";

import type { AlternativeDirection, AlternativeListing, AlternativeSelected, AttemptMarks, MarkChanged, MarkListing, MarkView } from "../protocol/operations.ts";
import type { ImageUpload } from "../protocol/client.ts";
import type { Message } from "../protocol/types.ts";
import { MAX_ATTACHMENTS } from "../swp/limits.ts";
import { withProgress } from "./archives.ts";
import type { Connection } from "./connection.ts";
import { charCount, GUTTER, painted, screenOf, textLines, type Screen } from "./drawing.ts";
import { chosenEditor, editedText, editText } from "./editor.ts";
import { PURGE_OPTIONS, purgeRefs, purgeSince } from "./purge.ts";
import { streamReply, type StreamReplyOptions } from "./reply.ts";
import { connect } from "./session.ts";
import { flag, list, messageRef, optional, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { section } from "./vocab.ts";

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
export const MESSAGE_REFS = "message ID, 1-based index (e.g. 3), negative offset (-1, -2), or 'last'";
const REPLY_REF = `Target reply, including archived segments (${MESSAGE_REFS}; default: latest reply)`;
const RESPONSE: OptionSpec = { long: "response", value: "N", help: "Response alternative number (default: active response)", check: wholeNumber(Number.MAX_SAFE_INTEGER) };
const ALT_PREVIEW_CHARS = 160;
const RECENT_REFS = ["last", "-1", "-2", "-3"];

function refArg(name: string, help: string, shape: Pick<ArgSpec, "optional" | "many">): ArgSpec {
  return { name, help, ...shape, hyphens: true, check: messageRef, suggests: RECENT_REFS, completes: "messages" };
}

function attemptOf(invocation: Invocation): Partial<Record<"position", number>> {
  const attempt = text(invocation, "response");
  return optional("position", attempt === undefined ? undefined : Number(attempt));
}

function markLine(mark: MarkView): string {
  const verb = mark.kind === "like" ? "liked" : "disliked";
  const what = mark.phrase === null ? "" : ` "${mark.phrase}"`;
  const why = [...mark.tags, ...(mark.reason === null ? [] : [mark.reason])];
  return why.length === 0 ? `${verb}${what}` : `${verb}${what}: ${why.join("; ")}`;
}

const ASKED: Readonly<Record<NonNullable<AttemptMarks["asked"]>, string>> = { first: "initial", reroll: "regenerated", another_take: "another take", with_reason: "another take with reason" };

function attemptLines(attempt: AttemptMarks): string[] {
  const labels = [...(attempt.shown ? ["active"] : []), ...(attempt.asked === null ? [] : [ASKED[attempt.asked]])];
  const head = `  response ${String(attempt.position)}${labels.length === 0 ? "" : ` (${labels.join(", ")})`}`;
  return attempt.marks.length === 0 ? [`${head}: no marks`] : [`${head}:`, ...attempt.marks.map((mark) => `    ${markLine(mark)}`)];
}

export function marksListing(listing: MarkListing): string {
  const lines = listing.replies.flatMap((reply) => [`reply ${reply.ref}`, ...reply.attempts.flatMap(attemptLines)]);
  for (const [kind, tags] of [["like", listing.like_tags], ["dislike", listing.dislike_tags]] as const) {
    lines.push(tags.length === 0 ? `No ${kind} tags configured (set marks.${kind}_tags)` : `${kind === "like" ? "Like" : "Dislike"} tags: ${tags.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

export function markChange(changed: MarkChanged, shown: string): string {
  const at = `Response ${String(changed.position)} to ${shown}`;
  return changed.marks.length === 0 ? `${at}: no marks\n` : `${at}: ${changed.marks.map(markLine).join("; ")}\n`;
}

function firstLinePreview(content: string): string {
  const line = textLines(content).find((candidate) => candidate.trim() !== "")?.trim() ?? "";
  return charCount(line) <= ALT_PREVIEW_CHARS ? line : `${Array.from(line).slice(0, ALT_PREVIEW_CHARS).join("")}…`;
}

export function alternativeChosen(screen: Screen, selected: AlternativeSelected, shown: string): string {
  const preview = firstLinePreview(selected.content);
  return `Showing response ${String(selected.position)} of ${String(selected.alt_count)} to ${shown}\n${preview === "" ? "" : painted(screen, "muted", `${GUTTER}${preview}\n`)}`;
}

function alternativePreview(content: string, width: number): string {
  const compact = content.split(/\s+/).filter((word) => word !== "").join(" ");
  if (Buffer.byteLength(compact) <= width) return compact;
  let kept = "";
  for (const char of compact) {
    if (Buffer.byteLength(kept) > width - 3) break;
    kept += char;
  }
  return `${kept}...`;
}

export function alternativeListing(screen: Screen, listing: AlternativeListing, shown: string): string {
  if (listing.alternatives.length === 0) return `No responses to ${shown}\n`;
  const width = Math.max(screen.width - 14, 24);
  const rows = listing.alternatives.map((alternative) => `${GUTTER}${alternative.active ? "*" : " "} ${String(alternative.position)}/${String(listing.alt_count)}  ${alternativePreview(alternative.content, width)}\n`);
  return `${section(screen, "responses", shown)}${rows.join("")}`;
}

async function handling<T>(verb: string, path: string, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new Error(`failed to ${verb} attachment ${path}: ${(error as Error).message}`, { cause: error });
  }
}

function readableSize(path: string): number {
  accessSync(path, constants.R_OK);
  const info = statSync(path);
  if (info.isDirectory()) throw new Error("is a directory");
  return info.size;
}

async function attach(invocation: Invocation, connection: Connection, paths: readonly string[]): Promise<ImageUpload[]> {
  if (paths.length > MAX_ATTACHMENTS) throw new Error(`maximum ${String(MAX_ATTACHMENTS)} attachments allowed`);
  const files = await Promise.all(paths.map(async (path) => ({ path, size: await handling("read", path, () => readableSize(path)), upload: randomUUID() })));
  const total = files.reduce((sum, { size }) => sum + size, 0);
  let before = 0;
  for (const { path, size, upload } of files) {
    const contents = Bun.file(path).stream();
    const body = flag(invocation, "quiet") ? contents : withProgress(invocation.terminal, contents, total, "Uploading", before);
    await handling("upload", path, () => connection.attach(upload, body));
    before += size;
  }
  return files.map(({ path, upload }) => ({ filename: basename(path), upload }));
}

const STREAM_OPTIONS: readonly OptionSpec[] = [
  { long: "content", help: "Print reply text only (omit thinking, tools, and metadata)" },
  { long: "quiet", short: "q", help: "Suppress spinner and response summary" },
  { long: "no-thinking", help: "Omit model reasoning output" },
  { long: "no-tools", help: "Omit tool calls and results" },
  JSON_OPTION,
];

function replyOptions(invocation: Invocation, signal: AbortSignal): StreamReplyOptions {
  return {
    content: flag(invocation, "content"),
    quiet: flag(invocation, "quiet"),
    thinking: !flag(invocation, "no-thinking"),
    tools: !flag(invocation, "no-tools"),
    json: flag(invocation, "json"),
    signal,
  };
}

async function runStreamed(
  invocation: Invocation,
  connection: Awaited<ReturnType<typeof connect>>["connection"],
  name: "message" | "regen",
  body: Record<string, unknown>,
): Promise<void> {
  const stop = new AbortController();
  const onSigint = (): void => {
    void connection.cancel();
    stop.abort();
  };
  process.once("SIGINT", onSigint);
  try {
    await streamReply(connection.request(name, body, stop.signal), invocation.terminal, undefined, replyOptions(invocation, stop.signal));
  } finally {
    process.off("SIGINT", onSigint);
  }
}

async function send(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const words = list(invocation, "message");
  const images = list(invocation, "attach");
  const typed = words.length > 0 ? words.join(" ") : terminal.inIsTerminal ? await editText(chosenEditor(terminal.env), "") : (await terminal.readInput()).trim();
  if (typed === "" && images.length === 0) return;
  if (flag(invocation, "system")) {
    const result = await connection.operation("inject_system", { text: typed }, terminal);
    if (flag(invocation, "json")) printJson(terminal, result);
    else terminal.out("Added system instruction\n");
    return;
  }
  await runStreamed(invocation, connection, "message", { text: typed, stream: true, images, image_data: await attach(invocation, connection, images) });
}

async function regen(invocation: Invocation): Promise<void> {
  const { connection } = await connect(invocation);
  const body = { stream: true, another_take: flag(invocation, "another-take"), tags: list(invocation, "tag"), ...optional("reason", text(invocation, "reason")) };
  await runStreamed(invocation, connection, "regen", body);
}

function marking(kind: "like" | "dislike"): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const tags = list(invocation, "tag");
    const changed = await connection.operation("mark", {
      ...optional("ref", text(invocation, "msg_ref")), ...attemptOf(invocation), kind,
      ...optional("phrase", text(invocation, "phrase")), ...optional("reason", text(invocation, "reason")), ...(tags.length === 0 ? {} : { tags: [...tags] }),
    }, terminal);
    if (flag(invocation, "json")) printJson(terminal, changed);
    else terminal.out(markChange(changed, text(invocation, "msg_ref") ?? "latest reply"));
  };
}

async function unmark(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const changed = await connection.operation("unmark", { ...optional("ref", text(invocation, "msg_ref")), ...attemptOf(invocation), ...optional("phrase", text(invocation, "phrase")) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(markChange(changed, text(invocation, "msg_ref") ?? "latest reply"));
}

async function marks(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const refs = list(invocation, "msg_refs");
  const listing = await connection.operation("marks", refs.length === 0 ? {} : { refs: [...refs] }, terminal);
  if (flag(invocation, "json")) printJson(terminal, listing);
  else terminal.out(marksListing(listing));
}

function choice(selector: string): { position: number } | { direction: AlternativeDirection } {
  return /^\+?\d+$/.test(selector) && Number(selector) <= U32_MAX ? { position: Number(selector) } : { direction: selector as AlternativeDirection };
}

async function alt(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const ref = text(invocation, "ref");
  const selector = text(invocation, "which") ?? "";
  const shown = ref ?? "latest reply";
  const json = flag(invocation, "json");
  if (selector === "" || selector === "list") {
    const listing = await connection.operation("list_alternatives", optional("ref", ref), terminal);
    if (json) printJson(terminal, listing);
    else terminal.out(alternativeListing(screenOf(terminal), listing, shown));
    return;
  }
  const selected = await connection.operation("alt", { ...optional("ref", ref), ...choice(selector) }, terminal);
  if (json) printJson(terminal, selected);
  else terminal.out(alternativeChosen(screenOf(terminal), selected, shown));
}

export function emptyEditRefusal(ref: string): string {
  return `cannot replace ${ref} with empty text; use \`shore msg delete ${ref}\` to delete it`;
}

function typedReplacement(typed: string, ref: string): string {
  const replacement = typed.trim();
  if (replacement === "") throw new Error(emptyEditRefusal(ref));
  return replacement;
}

export function messageText(message: Pick<Message, "content" | "content_blocks">): string {
  const words = message.content_blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
  return words === "" ? message.content : words;
}

async function edit(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const ref = text(invocation, "msg_ref") ?? "";
  const { connection } = await connect(invocation);
  const content = list(invocation, "content");
  let target = ref;
  let replacement: string;
  if (content.length > 0) replacement = typedReplacement(content.join(" "), ref);
  else if (!terminal.inIsTerminal) replacement = typedReplacement(await terminal.readInput(), ref);
  else {
    const message = await connection.operation("get", { ref }, terminal);
    if (message.msg_id === "") throw new Error(`could not read message ${ref}: missing message ID`);
    target = message.msg_id;
    const current = messageText(message);
    const edited = editedText(current, await editText(chosenEditor(terminal.env), current));
    if (edited === undefined) {
      terminal.out(`Message ${ref} unchanged\n`);
      return;
    }
    replacement = edited;
  }
  const changed = await connection.operation("edit", { ref: target, content: replacement }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(`Edited message ${ref}\n`);
}

async function remove(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const refs = list(invocation, "msg_refs");
  const deleted = await connection.operation("delete", { refs: [...refs] }, terminal);
  if (flag(invocation, "json")) printJson(terminal, deleted);
  else terminal.out(refs.length === 1 ? `Deleted message ${refs.join("")}\n` : `Deleted ${String(refs.length)} messages: ${refs.join(", ")}\n`);
}

function markCommand(name: "like" | "dislike", about: string): CommandSpec {
  return {
    name, about, readsThread: true,
    args: [refArg("MSG_REF", REPLY_REF, { optional: true })],
    options: [RESPONSE, { long: "phrase", short: "p", value: "PHRASE", help: "Specific phrase to mark instead of the entire reply" }, { long: "reason", short: "r", value: "REASON", help: "Optional explanation" }, { long: "tag", value: "TAG", help: `Tag from marks.${name}_tags in config (repeatable)`, repeats: true, completes: `${name}-tags` }, JSON_OPTION],
    run: marking(name),
  };
}

export const MSG: CommandSpec = {
  name: "msg",
  about: "Send, regenerate, edit, delete, purge, or mark messages",
  commands: [
    {
      name: "send", about: "Send a message and print the reply", readsThread: true,
      more: "If MESSAGE is omitted, opens $EDITOR (or reads standard input when piped).",
      examples: ["shore msg send what did we decide yesterday", "shore msg send -a recording.m4a 'what is this?'", "git diff | shore msg send"],
      args: [{ name: "MESSAGE", help: "Message text (multiple arguments are joined with spaces)", optional: true, many: true }],
      options: [{ long: "attach", short: "a", value: "FILE", help: "Attach an image or file (repeatable)", repeats: true }, { long: "system", help: "Inject as a system instruction without triggering a reply" }, ...STREAM_OPTIONS],
      run: send,
    },
    {
      name: "regen", about: "Regenerate the latest reply", readsThread: true,
      more: "Generates a fresh alternative without showing previous attempts. Earlier responses are kept and can be switched with `shore msg alt`.",
      examples: ["shore msg regen", "shore msg regen --another-take", "shore msg regen -r 'too long' --tag repetitive"],
      options: [
        { long: "another-take", help: "Show previous attempts to the model and request a different approach" },
        { long: "reason", short: "r", value: "REASON", help: "Feedback explaining what to change (also marks the current response as disliked)" },
        { long: "tag", value: "TAG", help: "Dislike tag from marks.dislike_tags in config (repeatable; works with or without --reason)", repeats: true, completes: "dislike-tags" },
        ...STREAM_OPTIONS,
      ],
      run: regen,
    },
    markCommand("like", "Mark a reply or phrase as liked"),
    markCommand("dislike", "Mark a reply or phrase as disliked"),
    {
      name: "unmark", about: "Remove a like or dislike mark", readsThread: true,
      args: [refArg("MSG_REF", REPLY_REF, { optional: true })],
      options: [RESPONSE, { long: "phrase", short: "p", value: "PHRASE", help: "Marked phrase to clear (default: full-reply mark)" }, JSON_OPTION],
      run: unmark,
    },
    {
      name: "marks", about: "Show likes and dislikes on reply responses", readsThread: true,
      args: [refArg("MSG_REFS", `Target replies, including archived segments (${MESSAGE_REFS}; default: latest reply)`, { optional: true, many: true })],
      options: [JSON_OPTION],
      run: marks,
    },
    {
      name: "alt", about: "List or switch between reply alternatives", readsThread: true,
      examples: ["shore msg alt", "shore msg alt prev", "shore msg alt 2 --ref -3"],
      args: [{ name: "WHICH", help: "prev, next, first, last, or response number (omit to list)", optional: true, hyphens: true, check: messageRef, suggests: ["list", "prev", "next", "first", "last", "1", "2", "3"] }],
      options: [{ long: "ref", value: "MSG_REF", help: `Target reply (${MESSAGE_REFS}; default: latest reply)`, hyphens: true, check: messageRef, suggests: RECENT_REFS, completes: "messages" }, JSON_OPTION],
      run: alt,
    },
    {
      name: "edit", about: "Edit a message", readsThread: true,
      examples: ["shore msg edit -2", "shore msg edit last 'what I meant to say'"],
      args: [refArg("MSG_REF", `Target message (${MESSAGE_REFS})`, {}), { name: "CONTENT", help: "Replacement text (omit to open in $EDITOR; saving unchanged or empty cancels)", optional: true, many: true }],
      options: [JSON_OPTION],
      run: edit,
    },
    {
      name: "delete", about: "Delete messages", readsThread: true,
      more: "References are resolved before any deletion occurs. Deleting a message inside a tool-call turn deletes the entire turn.",
      args: [refArg("MSG_REFS", `Target messages (${MESSAGE_REFS})`, { many: true })],
      options: [JSON_OPTION],
      run: remove,
    },
    {
      name: "purge", about: "Permanently purge messages and all associated artifacts", readsThread: true,
      more: "Removes replies with their tool calls, user messages and wake notes with their replies, their copies in other threads, cross-posted messages, unpushed commits, associated model sessions, Claude Code session files, captured calls from that point onward, unreferenced images, and chat log index entries, and empties later tool outputs that showed purged content. Reclaims freed space and reports subsequent turns or handovers that may still reference purged content.",
      examples: ["shore msg purge -1", "shore msg purge m_3f9a2c"],
      args: [refArg("MSG_REFS", `Target messages (${MESSAGE_REFS})`, { many: true })],
      options: [...PURGE_OPTIONS, JSON_OPTION],
      run: purgeRefs,
    },
    {
      name: "rollback", about: "Purge all turns at or after a timestamp across all threads",
      more: "Purges every reply, wake, and user message starting at or after TIME across all threads and archived segments, along with all associated artifacts (same behavior as `shore msg purge`).",
      examples: ["shore msg rollback '2026-12-09 14:30'"],
      args: [{ name: "TIME", help: "Local timestamp (e.g. '2026-12-09 14:30') or RFC 3339 timestamp (e.g. 2026-12-09T14:30:00+11:00)" }],
      options: [...PURGE_OPTIONS, JSON_OPTION],
      run: purgeSince,
    },
  ],
};
