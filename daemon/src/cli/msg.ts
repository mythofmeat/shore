import { readFileSync } from "node:fs";
import { basename } from "node:path";

import type { AlternativeDirection, AlternativeListing, AlternativeSelected, AttemptMarks, MarkChanged, MarkListing, MarkView } from "../protocol/operations.ts";
import type { ImageUpload } from "../protocol/client.ts";
import type { Message } from "../protocol/types.ts";
import { charCount, GUTTER, painted, screenOf, sectionHeader, textLines, type Screen } from "./drawing.ts";
import { chosenEditor, editedText, editText } from "./editor.ts";
import { streamReply } from "./reply.ts";
import { connect } from "./session.ts";
import { flag, list, messageRef, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import type { Terminal } from "./terminal.ts";

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const REPLY_REF = "Reply reference (last, -1, 3, or a message id, compacted ones included); defaults to the latest reply";
const ATTEMPT: OptionSpec = { long: "attempt", short: "a", value: "ATTEMPT", help: "One-based attempt of the reply; defaults to the one shown", check: wholeNumber(Number.MAX_SAFE_INTEGER) };
const MARK_TAG_HELP = "A reason tag from your config: marks.like_tags for a like, marks.dislike_tags for a dislike; repeat for more";
const ALT_PREVIEW_CHARS = 160;
const RECENT_REFS = ["last", "-1", "-2", "-3"];

function refArg(name: string, help: string, shape: Pick<ArgSpec, "optional" | "many">): ArgSpec {
  return { name, help, ...shape, hyphens: true, check: messageRef, suggests: RECENT_REFS, completes: "messages" };
}

function printJson(terminal: Terminal, data: unknown): void {
  terminal.out(`${JSON.stringify(data, null, 2)}\n`);
}

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function attemptOf(invocation: Invocation): Partial<Record<"position", number>> {
  const attempt = text(invocation, "attempt");
  return optional("position", attempt === undefined ? undefined : Number(attempt));
}

function markLine(mark: MarkView): string {
  const verb = mark.kind === "like" ? "liked" : "disliked";
  const what = mark.phrase === null ? "" : ` "${mark.phrase}"`;
  const why = [...mark.tags, ...(mark.reason === null ? [] : [mark.reason])];
  return why.length === 0 ? `${verb}${what}` : `${verb}${what}: ${why.join("; ")}`;
}

const ASKED: Readonly<Record<NonNullable<AttemptMarks["asked"]>, string>> = { first: "first", reroll: "reroll", another_take: "another take", with_reason: "with a reason" };

function attemptLines(attempt: AttemptMarks): string[] {
  const labels = [...(attempt.shown ? ["shown"] : []), ...(attempt.asked === null ? [] : [ASKED[attempt.asked]])];
  const head = labels.length === 0 ? `  ${String(attempt.position)}.` : `  ${String(attempt.position)}. ${labels.join(", ")}`;
  return attempt.marks.length === 0 ? [`${head}: no marks`] : [`${head}:`, ...attempt.marks.map((mark) => `     ${markLine(mark)}`)];
}

export function marksListing(listing: MarkListing): string {
  const lines = listing.replies.flatMap((reply) => [reply.ref, ...reply.attempts.flatMap(attemptLines)]);
  for (const [kind, tags] of [["like", listing.like_tags], ["dislike", listing.dislike_tags]] as const) {
    lines.push(tags.length === 0 ? `No ${kind} tags are set in marks.${kind}_tags.` : `Tags for a ${kind}: ${tags.join(", ")}.`);
  }
  return `${lines.join("\n")}\n`;
}

export function markChange(changed: MarkChanged): string {
  const at = `Attempt ${String(changed.position)} of ${changed.ref}`;
  return changed.marks.length === 0 ? `${at} has no marks now.\n` : `${at}: ${changed.marks.map(markLine).join("; ")}.\n`;
}

function firstLinePreview(content: string): string {
  const line = textLines(content).find((candidate) => candidate.trim() !== "")?.trim() ?? "";
  return charCount(line) <= ALT_PREVIEW_CHARS ? line : `${Array.from(line).slice(0, ALT_PREVIEW_CHARS).join("")}…`;
}

export function alternativeChosen(screen: Screen, selected: AlternativeSelected, shown: string): string {
  const preview = firstLinePreview(selected.content);
  return `Selected alternate ${String(selected.position)}/${String(selected.alt_count)} for ${shown}\n${preview === "" ? "" : painted(screen, "muted", `${GUTTER}${preview}\n`)}`;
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
  if (listing.alternatives.length === 0) return `No alternate responses for ${shown}.\n`;
  const width = Math.max(screen.width - 14, 24);
  const rows = listing.alternatives.map((alternative) => `${GUTTER}${alternative.active ? "*" : " "} ${String(alternative.position)}/${String(listing.alt_count)}  ${alternativePreview(alternative.content, width)}\n`);
  return `${sectionHeader(screen, "Alternates", shown)}${rows.join("")}\n`;
}

function upload(path: string): ImageUpload {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new Error(`failed to read attachment ${path}: ${(error as Error).message}`, { cause: error });
  }
  return { filename: basename(path), data: bytes.toString("base64") };
}

async function send(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const words = list(invocation, "message");
  const images = list(invocation, "image");
  const typed = words.length > 0 ? words.join(" ") : terminal.inIsTerminal ? await editText(chosenEditor(terminal.env), "") : (await terminal.readInput()).trim();
  if (typed === "" && images.length === 0) return;
  if (flag(invocation, "system")) {
    await connection.operation("inject_system", { text: typed }, terminal);
    terminal.out("System instruction injected.\n");
    return;
  }
  const attached = images.map(upload);
  await streamReply(connection.request("message", { text: typed, stream: true, images, image_data: attached }), terminal);
}

async function regen(invocation: Invocation): Promise<void> {
  const { connection } = await connect(invocation);
  const body = { stream: true, another_take: flag(invocation, "another-take"), tags: list(invocation, "tag"), ...optional("reason", text(invocation, "reason")) };
  await streamReply(connection.request("regen", body), invocation.terminal);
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
    else terminal.out(markChange(changed));
  };
}

async function unmark(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const changed = await connection.operation("unmark", { ...optional("ref", text(invocation, "msg_ref")), ...attemptOf(invocation), ...optional("phrase", text(invocation, "phrase")) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(markChange(changed));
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
  const selector = text(invocation, "selector") ?? "";
  const shown = ref ?? "last";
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
  return `\`msg edit ${ref}\` with empty replacement text would erase the message. Give it content, or run \`shore msg delete ${ref}\` if removing it is what you meant.`;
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
      terminal.out(`nothing to change, ${ref} left alone\n`);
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
    options: [ATTEMPT, { long: "phrase", short: "p", value: "PHRASE", help: "Words from the reply to mark instead of the whole reply" }, { long: "reason", short: "r", value: "REASON", help: "Why, in your own words" }, { long: "tag", value: "TAG", help: MARK_TAG_HELP, repeats: true, completes: `${name}-tags` }, JSON_OPTION],
    run: marking(name),
  };
}

export const MSG: CommandSpec = {
  name: "msg",
  about: "Send or change messages",
  commands: [
    {
      name: "send", about: "Send a message", readsThread: true,
      args: [{ name: "MESSAGE", help: "The message text", optional: true, many: true }],
      options: [{ long: "image", short: "i", value: "IMAGES", help: "Attach image file(s) to the message", repeats: true }, { long: "system", help: "Inject as a system instruction instead of a user message" }],
      run: send,
    },
    {
      name: "regen", about: "Regenerate the last reply: write a fresh one that doesn't see the earlier ones", readsThread: true,
      options: [
        { long: "another-take", help: "Ask for another take instead: the new reply sees the earlier ones and is asked for something different. Nothing is disliked" },
        { long: "reason", short: "r", aliases: ["--guidance", "-g"], value: "REASON", help: "Another take, told why the shown reply missed. The shown reply is kept as disliked, with this reason" },
        { long: "tag", value: "TAG", help: "A reason tag from marks.dislike_tags in your config, alone or with --reason; repeat for more", repeats: true, completes: "dislike-tags" },
      ],
      run: regen,
    },
    markCommand("like", "Like a reply, or words in it"),
    markCommand("dislike", "Dislike a reply, or words in it"),
    {
      name: "unmark", about: "Remove a like or dislike from a reply, or from words in it", readsThread: true,
      args: [refArg("MSG_REF", REPLY_REF, { optional: true })],
      options: [ATTEMPT, { long: "phrase", short: "p", value: "PHRASE", help: "The marked words; left off, the mark on the whole reply goes" }, JSON_OPTION],
      run: unmark,
    },
    {
      name: "marks", about: "Show the likes and dislikes on a reply's attempts", readsThread: true,
      args: [refArg("MSG_REFS", "Reply references (last, -1, 3, or message ids, compacted ones included); defaults to the latest reply", { optional: true, many: true })],
      options: [JSON_OPTION],
      run: marks,
    },
    {
      name: "alt", about: "List or select alternate responses for the latest assistant message", readsThread: true,
      args: [{ name: "SELECTOR", help: "Selector: list, prev, next, last, first, or 1-based alternate position", optional: true, hyphens: true, check: messageRef, suggests: ["list", "prev", "next", "first", "last", "1", "2", "3"] }],
      options: [{ long: "ref", value: "MSG_REF", help: "Assistant message reference (defaults to latest assistant)", hyphens: true, check: messageRef, suggests: RECENT_REFS, completes: "messages" }, JSON_OPTION],
      run: alt,
    },
    {
      name: "edit", about: "Replace the content of a message (last, -1, 3, etc.)", readsThread: true,
      args: [refArg("MSG_REF", "Message reference (last, -1, -2, 3, etc.)", {}), { name: "CONTENT", help: "New content. Left off, the message opens in $EDITOR for you to rewrite; saving it unchanged or empty leaves the message alone", optional: true, many: true }],
      options: [JSON_OPTION],
      run: edit,
    },
    {
      name: "delete", about: "Remove one or more messages from the conversation", readsThread: true,
      args: [refArg("MSG_REFS", "Messages to remove: last, -1, -2, 3, or an m_… id. Each refers to the conversation as it was before any are removed. A message among a turn's tool calls removes that whole turn", { many: true })],
      options: [JSON_OPTION],
      run: remove,
    },
  ],
};
