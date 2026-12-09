import { readFileSync } from "node:fs";
import { basename } from "node:path";

import type { AlternativeDirection, AlternativeListing, AlternativeSelected, AttemptMarks, MarkChanged, MarkListing, MarkView } from "../protocol/operations.ts";
import type { ImageUpload } from "../protocol/client.ts";
import type { Message } from "../protocol/types.ts";
import { charCount, GUTTER, painted, screenOf, textLines, type Screen } from "./drawing.ts";
import { chosenEditor, editedText, editText } from "./editor.ts";
import { purgeRefs, purgeSince } from "./purge.ts";
import { streamReply } from "./reply.ts";
import { connect } from "./session.ts";
import { flag, list, messageRef, optional, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { section } from "./vocab.ts";

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
export const MESSAGE_REFS = "-1 or last is the latest, -2 the one before, 3 the third, or give a message id";
const REPLY_REF = `The reply, compacted ones too: ${MESSAGE_REFS}. Defaults to the latest reply`;
const RESPONSE: OptionSpec = { long: "response", value: "N", help: "Which of the reply's responses, by number; defaults to the one shown", check: wholeNumber(Number.MAX_SAFE_INTEGER) };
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

const ASKED: Readonly<Record<NonNullable<AttemptMarks["asked"]>, string>> = { first: "first", reroll: "regenerated", another_take: "another take", with_reason: "another take, with a reason" };

function attemptLines(attempt: AttemptMarks): string[] {
  const labels = [...(attempt.shown ? ["shown"] : []), ...(attempt.asked === null ? [] : [ASKED[attempt.asked]])];
  const head = `  response ${String(attempt.position)}${labels.length === 0 ? "" : ` (${labels.join(", ")})`}`;
  return attempt.marks.length === 0 ? [`${head}: no marks`] : [`${head}:`, ...attempt.marks.map((mark) => `    ${markLine(mark)}`)];
}

export function marksListing(listing: MarkListing): string {
  const lines = listing.replies.flatMap((reply) => [`reply ${reply.ref}`, ...reply.attempts.flatMap(attemptLines)]);
  for (const [kind, tags] of [["like", listing.like_tags], ["dislike", listing.dislike_tags]] as const) {
    lines.push(tags.length === 0 ? `No ${kind} tags; set them in marks.${kind}_tags` : `${kind === "like" ? "Like" : "Dislike"} tags: ${tags.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

export function markChange(changed: MarkChanged, shown: string): string {
  const at = `Response ${String(changed.position)} to ${shown}`;
  return changed.marks.length === 0 ? `${at} has no marks now\n` : `${at}: ${changed.marks.map(markLine).join("; ")}\n`;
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
  const images = list(invocation, "attach");
  const typed = words.length > 0 ? words.join(" ") : terminal.inIsTerminal ? await editText(chosenEditor(terminal.env), "") : (await terminal.readInput()).trim();
  if (typed === "" && images.length === 0) return;
  if (flag(invocation, "system")) {
    await connection.operation("inject_system", { text: typed }, terminal);
    terminal.out("Added a system instruction\n");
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
    else terminal.out(markChange(changed, text(invocation, "msg_ref") ?? "the latest reply"));
  };
}

async function unmark(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const changed = await connection.operation("unmark", { ...optional("ref", text(invocation, "msg_ref")), ...attemptOf(invocation), ...optional("phrase", text(invocation, "phrase")) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, changed);
  else terminal.out(markChange(changed, text(invocation, "msg_ref") ?? "the latest reply"));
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
  const shown = ref ?? "the latest reply";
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
  return `an empty message can't replace ${ref}; to remove it, run \`shore msg delete ${ref}\``;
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
      terminal.out(`Left ${ref} as it was\n`);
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
    options: [RESPONSE, { long: "phrase", short: "p", value: "PHRASE", help: "Words from the reply to mark instead of the whole reply" }, { long: "reason", short: "r", value: "REASON", help: "Why, in your own words" }, { long: "tag", value: "TAG", help: `A tag from marks.${name}_tags in your config; repeat for more`, repeats: true, completes: `${name}-tags` }, JSON_OPTION],
    run: marking(name),
  };
}

export const MSG: CommandSpec = {
  name: "msg",
  about: "Send, regenerate, edit, delete, purge or mark messages",
  commands: [
    {
      name: "send", about: "Send a message and print the reply", readsThread: true,
      more: "With no message, it opens $EDITOR, or reads standard input when that isn't a terminal.",
      examples: ["shore msg send what did we decide yesterday", "shore msg send -a recording.m4a 'what is this?'", "git diff | shore msg send"],
      args: [{ name: "MESSAGE", help: "The message; words are joined with spaces", optional: true, many: true }],
      options: [{ long: "attach", short: "a", value: "FILE", help: "Attach a picture or any other file; repeat for more", repeats: true }, { long: "system", help: "Add it as a system instruction instead of a message from you; no reply is written" }],
      run: send,
    },
    {
      name: "regen", about: "Write a new response to the latest reply", readsThread: true,
      more: "Bare, the new response is written fresh, without seeing the earlier ones. The earlier responses stay; `shore msg alt` switches between them.",
      examples: ["shore msg regen", "shore msg regen --another-take", "shore msg regen -r 'too long' --tag repetitive"],
      options: [
        { long: "another-take", help: "Let the new response see the earlier ones and ask it for something different" },
        { long: "reason", short: "r", value: "REASON", help: "Tell the new response why the shown one missed; the shown one is marked disliked, with this reason" },
        { long: "tag", value: "TAG", help: "A tag from marks.dislike_tags in your config, alone or with --reason; repeat for more", repeats: true, completes: "dislike-tags" },
      ],
      run: regen,
    },
    markCommand("like", "Like a reply, or words in it"),
    markCommand("dislike", "Dislike a reply, or words in it"),
    {
      name: "unmark", about: "Remove a like or dislike from a reply, or from words in it", readsThread: true,
      args: [refArg("MSG_REF", REPLY_REF, { optional: true })],
      options: [RESPONSE, { long: "phrase", short: "p", value: "PHRASE", help: "The marked words; without it, the mark on the whole reply goes" }, JSON_OPTION],
      run: unmark,
    },
    {
      name: "marks", about: "Show the likes and dislikes on each of a reply's responses", readsThread: true,
      args: [refArg("MSG_REFS", `The replies, compacted ones too: ${MESSAGE_REFS}. Defaults to the latest reply`, { optional: true, many: true })],
      options: [JSON_OPTION],
      run: marks,
    },
    {
      name: "alt", about: "List a reply's responses, or show another one", readsThread: true,
      examples: ["shore msg alt", "shore msg alt prev", "shore msg alt 2 --ref -3"],
      args: [{ name: "WHICH", help: "prev, next, first, last, or a response's number; without it, the responses are listed", optional: true, hyphens: true, check: messageRef, suggests: ["list", "prev", "next", "first", "last", "1", "2", "3"] }],
      options: [{ long: "ref", value: "MSG_REF", help: `The reply: ${MESSAGE_REFS}. Defaults to the latest reply`, hyphens: true, check: messageRef, suggests: RECENT_REFS, completes: "messages" }, JSON_OPTION],
      run: alt,
    },
    {
      name: "edit", about: "Rewrite a message", readsThread: true,
      examples: ["shore msg edit -2", "shore msg edit last 'what I meant to say'"],
      args: [refArg("MSG_REF", `The message: ${MESSAGE_REFS}`, {}), { name: "CONTENT", help: "The new text; without it, the message opens in $EDITOR, and saving it unchanged or empty leaves it alone", optional: true, many: true }],
      options: [JSON_OPTION],
      run: edit,
    },
    {
      name: "delete", about: "Delete messages", readsThread: true,
      more: "Each reference counts messages as they were before any is deleted. Deleting a message among a turn's tool calls deletes the whole turn.",
      args: [refArg("MSG_REFS", `The messages: ${MESSAGE_REFS}`, { many: true })],
      options: [JSON_OPTION],
      run: remove,
    },
    {
      name: "purge", about: "Delete messages and everything they left behind", readsThread: true,
      more: "A reply goes with its tool calls, your message with the replies to it, and any message of a wake with the whole wake, here and in the wakes thread. With them go what they posted in other threads, the commits they made that weren't pushed, the model sessions that held them, Claude Code's files for those sessions, the captured calls from then on in the thread, sent pictures nothing else shows, and their lines in the wake log and the character's chat log database. Freed space is wiped. Afterwards it lists later turns that read what was purged, which may still carry it.",
      examples: ["shore msg purge -1", "shore msg purge m_3f9a2c"],
      args: [refArg("MSG_REFS", `The messages: ${MESSAGE_REFS}`, { many: true })],
      options: [JSON_OPTION],
      run: purgeRefs,
    },
    {
      name: "rollback", about: "Purge every turn from a time on, in every thread",
      more: "Takes out every reply and wake that began at or after TIME, with your messages among them, in every thread and compacted segment, and everything they left behind, as `shore msg purge` does.",
      examples: ["shore msg rollback '2026-12-09 14:30'"],
      args: [{ name: "TIME", help: "A local time, like '2026-12-09 14:30', or a time with its offset, like 2026-12-09T14:30:00+11:00" }],
      options: [JSON_OPTION],
      run: purgeSince,
    },
  ],
};
