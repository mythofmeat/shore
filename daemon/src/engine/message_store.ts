import { appendConversationLine, conversationPath, readConversation, replaceConversationSuffix, startConversation, updateConversationLines, writeConversation, conversationLines, type Conversation } from "../storage/conversations.ts";
import { required } from "../util/required.ts";

import { shoreLog } from "../log.ts";


import { rustTrim } from "../memory/lines.ts";
import {
  auditAlternatives,
  describeAlternativeDefects,
  type AlternativeDefect,
} from "./alt_audit.ts";
import { lastReply } from "./last_reply.ts";
import { mergeToolLoopMessages, toolLoopGroups, turnMsgIds } from "./merge";
import { replyWithWords } from "./reply_words.ts";
import { quarantineLines } from "./quarantine.ts";
import type { ContentBlock, ImageRef, Message, MessageAlternative, MessageNote } from "./types";
import { alternativeVersionOf, isRealUserTurn, newMessageVersion, versionOf } from "./versions.ts";

export class MessageNotFound extends Error {
  constructor(msgId: string) {
    super(`message not found: ${msgId}`);
    this.name = "MessageNotFound";
  }
}

export class InvalidAlt extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAlt";
  }
}

export interface PendingAlt {
  alternatives: MessageAlternative[];
}

export interface AltSelection {
  msg_id: string;
  alt_index: number;
  alt_count: number;
  content: string;
}

function versioned(msg: Message): Message {
  return versionOf(msg) === undefined ? { ...msg, version: newMessageVersion() } : msg;
}

interface Mutation<T> {
  changed: boolean;
  result: T;
}

const changed = <T>(result: T): Mutation<T> => ({ changed: true, result });
const unchanged = <T>(result: T): Mutation<T> => ({ changed: false, result });

function toolResultBlockText(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

export function deriveContentFromBlocks(
  blocks: ContentBlock[],
  includeToolResults: boolean,
): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text") {
      const t = rustTrim(b.text);
      if (t !== "") parts.push(t);
    } else if (b.type === "tool_result" && includeToolResults) {
      const raw = typeof b.content === "string" ? b.content : toolResultBlockText(b.content);
      const t = rustTrim(raw);
      if (t !== "") parts.push(t);
    }
  }
  return parts.join("\n");
}

type Retired = "heartbeat_running" | "wake_running" | "schedules_told" | "presence" | "responds_to";

export function normalizeMessage(msg: Message & Partial<Record<Retired, unknown>>): Message {
  const { heartbeat_running: _heartbeat, wake_running: _running, schedules_told: _told, presence: _presence, responds_to: _responds, ...current } = msg;
  const m: Message = {
    ...current,
    content: deriveContentFromBlocks(msg.content_blocks, true),
  };

  if (m.alternatives !== undefined && m.alternatives.length > 0) {
    m.alternatives = m.alternatives.map(normalizeAlternative);
    m.alt_count = m.alternatives.length;
    const last = m.alt_count - 1;
    m.alt_index = Math.min(m.alt_index ?? last, last);
  }
  return m;
}

function normalizeAlternative(alt: MessageAlternative): MessageAlternative {
  return {
    ...alt,
    content: deriveContentFromBlocks(alt.content_blocks, true),
  };
}

const stripImageData = (images: ImageRef[] | undefined): ImageRef[] | undefined =>
  images?.map(({ data: _data, ...image }) => image);

function serializeForStorage(msg: Message): string {
  const ordered: [string, unknown][] = [
    ["msg_id", msg.msg_id],
    ["role", msg.role],
    ["content", msg.content],
    ["images", stripImageData(msg.images) ?? []],
    ["content_blocks", msg.content_blocks],
  ];
  if (msg.alt_index !== undefined) ordered.push(["alt_index", msg.alt_index]);
  if (msg.alt_count !== undefined) ordered.push(["alt_count", msg.alt_count]);
  if (msg.alternatives !== undefined && msg.alternatives.length > 0) {
    ordered.push([
      "alternatives",
      msg.alternatives.map((a) => {
        const out: Record<string, unknown> = {
          content: a.content,
          images: stripImageData(a.images) ?? [],
          content_blocks: a.content_blocks,
          timestamp: a.timestamp,
        };
        if (a.provider_key !== undefined) out["provider_key"] = a.provider_key;
        if (a.model !== undefined) out["model"] = a.model;
        if (a.version !== undefined) out["version"] = a.version;
        if (a.attempt !== undefined) out["attempt"] = a.attempt;
        if (a.failed !== undefined) out["failed"] = a.failed;
        if (a.cut_off !== undefined) out["cut_off"] = a.cut_off;
        return out;
      }),
    ]);
  }
  if (msg.version !== undefined) ordered.push(["version", msg.version]);
  if (msg.attempt !== undefined) ordered.push(["attempt", msg.attempt]);
  if (msg.failed !== undefined) ordered.push(["failed", msg.failed]);
  if (msg.cut_off !== undefined) ordered.push(["cut_off", msg.cut_off]);
  ordered.push(["timestamp", msg.timestamp]);
  if (msg.provider_key !== undefined) ordered.push(["provider_key", msg.provider_key]);
  if (msg.model !== undefined) ordered.push(["model", msg.model]);
  if (msg.origin !== undefined) ordered.push(["origin", msg.origin]);
  if (msg.last_elsewhere !== undefined) ordered.push(["last_elsewhere", msg.last_elsewhere]);
  if (msg.prompt_changes !== undefined) ordered.push(["prompt_changes", msg.prompt_changes]);
  if (msg.shown_later !== undefined) ordered.push(["shown_later", msg.shown_later]);
  if (msg.notes !== undefined) ordered.push(["notes", msg.notes]);
  if (msg.wake !== undefined) ordered.push(["wake", msg.wake]);

  const contentAt = 2;
  ordered[contentAt] = required(ordered.pop());

  const obj: Record<string, unknown> = {};
  for (const [k, v] of ordered) obj[k] = v;
  return JSON.stringify(obj);
}

export function serializeMessages(messages: readonly Message[]): string {
  let out = "";
  for (const message of messages) out += `${serializeForStorage(message)}\n`;
  return out;
}

export function isToolResultOnly(m: Pick<Message, "role" | "content_blocks">): boolean {
  return (
    m.role === "user" &&
    m.content_blocks.length > 0 &&
    m.content_blocks.every((b) => b.type === "tool_result")
  );
}

function toolUseIdsOffered(msg: Message | undefined): Set<string> {
  if (msg === undefined || msg.role !== "assistant") return new Set();
  const ids = msg.content_blocks.filter((b) => b.type === "tool_use").map((b) => b.id);
  return new Set(ids);
}

export function withoutOrphanToolResults(messages: readonly Message[]): Message[] {
  const kept: Message[] = [];
  for (const msg of messages) {
    if (!msg.content_blocks.some((b) => b.type === "tool_result")) {
      kept.push(msg);
      continue;
    }
    const offered = toolUseIdsOffered(kept[kept.length - 1]);
    const blocks = msg.content_blocks.filter(
      (b) => b.type !== "tool_result" || offered.has(b.tool_use_id),
    );
    if (blocks.length === 0) continue;
    if (blocks.length === msg.content_blocks.length) {
      kept.push(msg);
      continue;
    }
    kept.push({
      ...msg,
      content_blocks: blocks,
      content: deriveContentFromBlocks(blocks, true),
      version: newMessageVersion(),
    });
  }
  return kept;
}

function unansweredTailToolUseIds(messages: readonly Message[]): string[] {
  const latestAssistant = messages.findLastIndex((message) => message.role === "assistant");
  if (latestAssistant < 0) return [];

  const offered = required(messages[latestAssistant]).content_blocks.flatMap((block) =>
    block.type === "tool_use" ? [block.id] : [],
  );
  const answered = new Set(
    messages.slice(latestAssistant + 1).flatMap((message) =>
      message.content_blocks.flatMap((block) =>
        block.type === "tool_result" ? [block.tool_use_id] : [],
      ),
    ),
  );
  return offered.filter((id) => !answered.has(id));
}

export function cannotTravelInAlternative(b: ContentBlock): boolean {
  if (b.type === "tool_use" || b.type === "tool_result") return true;
  return b.type === "text" && b.text.trim() === "";
}

function keptInAlternative(b: ContentBlock): boolean {
  return !cannotTravelInAlternative(b);
}

function alternativeFromMessage(msg: Message): MessageAlternative {
  let blocks: ContentBlock[] = structuredClone(msg.content_blocks).filter(keptInAlternative);
  let content = deriveContentFromBlocks(blocks, false);
  if (content === "" && msg.content.trim() !== "") {
    content = msg.content;
    blocks = [...blocks, { type: "text", text: msg.content }];
  }
  return {
    content,
    images: [...msg.images],
    content_blocks: blocks,
    timestamp: msg.timestamp,
    ...(msg.provider_key !== undefined ? { provider_key: msg.provider_key } : {}),
    ...(msg.model !== undefined ? { model: msg.model } : {}),
    ...(versionOf(msg) === undefined ? {} : { version: msg.version }),
    ...(msg.attempt === undefined ? {} : { attempt: msg.attempt }),
    ...(msg.failed === undefined ? {} : { failed: msg.failed }),
    ...(msg.cut_off === undefined ? {} : { cut_off: msg.cut_off }),
  };
}

function responsesWith(active: Message, { alternatives = [], alt_index }: Pick<Message, "alternatives" | "alt_index"> = active): MessageAlternative[] {
  const responses = [...alternatives];
  const last = Math.max(responses.length - 1, 0);
  responses[Math.min(alt_index ?? last, last)] = alternativeFromMessage(active);
  return responses;
}

function stampAlternativeVersion(message: Message, index: number): void {
  const alternative = message.alternatives?.[index];
  if (alternative === undefined) return;
  if (alternativeVersionOf(alternative) === undefined) alternative.version = newMessageVersion();
}

function messageFromAlternative(template: Message, index: number): Message | undefined {
  const alternatives = template.alternatives ?? [];
  const alt = alternatives[index];
  if (alt === undefined) return undefined;
  const provider = alt.provider_key ?? template.provider_key;
  const model = alt.model ?? template.model;
  const version = alternativeVersionOf(alt);
  return normalizeMessage({
    ...(version === undefined ? {} : { version }),
    msg_id: template.msg_id,
    role: "assistant",
    content: alt.content,
    images: alt.images,
    content_blocks: alt.content_blocks,
    alt_index: index,
    alt_count: alternatives.length,
    alternatives,
    ...(provider !== undefined ? { provider_key: provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(template.origin !== undefined ? { origin: template.origin } : {}),
    ...(alt.attempt === undefined ? {} : { attempt: alt.attempt }),
    ...(alt.failed === undefined ? {} : { failed: alt.failed }),
    ...(alt.cut_off === undefined ? {} : { cut_off: alt.cut_off }),
    timestamp: alt.timestamp === "" ? template.timestamp : alt.timestamp,
  });
}

export class MessageStore {
  #messages: Message[];
  readonly #conversation: Conversation;
  #quarantined = 0;
  #repairRows = false;
  #altDefects: readonly AlternativeDefect[] = [];

  private constructor(conversation: Conversation, messages: Message[]) {
    this.#conversation = conversation;
    this.#messages = messages;
  }

  static create(conversation: Conversation): MessageStore {
    const store = new MessageStore(conversation, []);
    store.#repairRows = true;
    return store;
  }

  static async load(conversation: Conversation): Promise<MessageStore> {
    return (await MessageStore.loadWithRaw(conversation)).store;
  }

  static async loadWithRaw(
    conversation: Conversation,
  ): Promise<{ store: MessageStore; raw: string }> {
    const raw = readConversation(conversation);
    if (raw === undefined) return { store: new MessageStore(conversation, []), raw: "" };
    const messages: Message[] = [];
    const unreadable: string[] = [];
    for (const rawLine of raw.split("\n")) {
      const line = rawLine.trim();
      if (line === "") continue;
      let parsed: Message;
      try {
        parsed = JSON.parse(line) as Message;
      } catch {
        unreadable.push(rawLine);
        continue;
      }
      messages.push(normalizeMessage(parsed));
    }

    if (unreadable.length > 0) {
      const quarantined = quarantineLines(conversation, unreadable);
      shoreLog.error(
        `shore: ${String(unreadable.length)} unreadable line(s) in ${conversationPath(conversation)} were quarantined` +
          `${quarantined === undefined ? "" : ` to ${quarantined}`}; ` +
          `${String(messages.length)} message(s) loaded`,
      );
    }

    const defects = auditAlternatives(messages);
    const report = describeAlternativeDefects(conversationPath(conversation), defects);
    if (report !== undefined) shoreLog.warn(report);

    const store = new MessageStore(conversation, messages);
    store.#quarantined = unreadable.length;
    store.#repairRows = conversationLines(raw).length !== messages.length;
    store.#altDefects = defects;
    return { store, raw };
  }

  get quarantinedLines(): number {
    return this.#quarantined;
  }

  get alternativeDefects(): readonly AlternativeDefect[] {
    return this.#altDefects;
  }

  messages(): readonly Message[] {
    return this.#messages;
  }

  messageCount(): number {
    return this.#messages.length;
  }

  turnCount(): number {
    return this.#messages.filter(isRealUserTurn).length;
  }

  userTurnCount(): number {
    return this.#messages.filter((message) => isRealUserTurn(message) && message.origin !== "autonomous").length;
  }

  startedAt(): string | undefined {
    const oldest = this.#messages[0];
    if (oldest === undefined) return undefined;
    const at = new Date(oldest.timestamp);
    return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
  }

  messagesThroughLastUserTurn(): Message[] {
    const { start, before } = lastReply(this.#messages);
    return [...this.#messages.slice(0, start), ...before];
  }

  messagesAfterLastUserTurn(): Message[] {
    const { reply, later } = lastReply(this.#messages);
    return [...reply, ...later];
  }

  async append(msg: Message): Promise<void> {
    const candidate = versioned(structuredClone(msg));
    this.#prepareRows();
    appendConversationLine(this.#conversation, `${serializeForStorage(candidate)}\n`);
    this.#messages.push(candidate);
  }

  async recoverInterruptedToolLoop(msgId: string, timestamp: string, reason: string): Promise<number> {
    return this.#mutate((messages) => {
      const missing = unansweredTailToolUseIds(lastReply(messages).reply);
      if (missing.length === 0) return unchanged(0);
      const blocks: ContentBlock[] = missing.map((toolUseId) => ({
        type: "tool_result",
        tool_use_id: toolUseId,
        content: reason,
        is_error: true,
      }));
      messages.splice(messages.findLastIndex((message) => message.role !== "system") + 1, 0, {
        msg_id: msgId,
        role: "user",
        content: deriveContentFromBlocks(blocks, true),
        images: [],
        content_blocks: blocks,
        timestamp,
        version: newMessageVersion(),
      });
      return changed(missing.length);
    });
  }

  async setNotes(sent: readonly { msg_id: string; notes: MessageNote[] }[]): Promise<number | undefined> {
    const at = new Map(this.#messages.map((message, index) => [message.msg_id, index]));
    let first: number | undefined;
    const updates: [number, Message, string][] = [];
    for (const { msg_id, notes } of sent) {
      const index = at.get(msg_id);
      if (index === undefined) continue;
      const { notes: saved = [], ...msg } = required(this.#messages[index]);
      if (JSON.stringify(saved) === JSON.stringify(notes)) continue;
      const noted: Message = notes.length === 0 ? msg : { ...msg, notes: structuredClone(notes) };
      updates.push([index, noted, `${serializeForStorage(noted)}\n`]);
      first = Math.min(first ?? index, index);
    }
    if (updates.length === 0) return undefined;
    this.#prepareRows();
    updateConversationLines(this.#conversation, updates.map(([index, _noted, line]) => [index, line]));
    for (const [index, noted] of updates) this.#messages[index] = noted;
    return first;
  }

  async edit(msgId: string, newContent: string): Promise<void> {
    const group = toolLoopGroups(this.#messages).find((members) => members.some((message) => message.msg_id === msgId));
    if (group === undefined) throw new MessageNotFound(msgId);
    const reply = group.findLastIndex((message) => message.role === "assistant");
    const written = reply === -1 ? group.map((message) => ({ ...message, content_blocks: [{ type: "text" as const, text: newContent }] })) : replyWithWords(group, newContent);
    const edited = written.map((message, at) => message === group[at] && at !== reply ? message : {
      ...message, content: deriveContentFromBlocks(message.content_blocks, true), version: newMessageVersion(),
    });
    const [shown] = mergeToolLoopMessages(edited);
    if (shown?.alternatives !== undefined && shown.alternatives.length > 0) required(edited[reply]).alternatives = responsesWith(shown);
    const start = this.#messages.indexOf(required(group[0]));
    this.#prepareRows();
    updateConversationLines(this.#conversation, edited.map((message, at) => [start + at, `${serializeForStorage(message)}\n`]));
    this.#messages.splice(start, edited.length, ...edited);
  }

  async replaceAfterLastUserTurn(newMessages: Message[]): Promise<number> {
    const { start, before, reply, later } = lastReply(this.#messages);
    this.#replaceFrom(start, [...before, ...newMessages, ...later]);
    return reply.length;
  }

  async replaceFrom(msgId: string, newMessages: Message[]): Promise<void> {
    const start = this.#messages.findIndex((message) => message.msg_id === msgId);
    if (start === -1) throw new MessageNotFound(msgId);
    this.#replaceFrom(start, newMessages);
  }

  #replaceFrom(start: number, newMessages: Message[]): void {
    const replacements = structuredClone(newMessages).map(versioned);
    const candidates = new Map(replacements.map(message => [message.msg_id, message]));
    for (const previous of this.#messages.slice(start)) {
      const replacement = candidates.get(previous.msg_id);
      if (replacement === undefined || previous.version === undefined) continue;
      const { version: _beforeVersion, ...before } = previous;
      const { version: _afterVersion, ...after } = replacement;
      if (serializeForStorage(before) === serializeForStorage(after)) replacement.version = previous.version;
    }
    this.#prepareRows();
    replaceConversationSuffix(this.#conversation, start, replacements.map(message => `${serializeForStorage(message)}\n`));
    this.#messages.length = start;
    this.#messages.push(...replacements);
  }

  async replace(replacements: readonly Message[]): Promise<void> {
    const by = new Map(replacements.map((message) => [message.msg_id, message]));
    this.#mutate((messages) => {
      let replaced = false;
      for (const [index, message] of messages.entries()) {
        const next = by.get(message.msg_id);
        if (next === undefined) continue;
        messages[index] = { ...structuredClone(next), version: newMessageVersion() };
        replaced = true;
      }
      return replaced ? changed(undefined) : unchanged(undefined);
    });
  }

  async deleteAll(msgIds: readonly string[]): Promise<void> {
    const doomed = new Set(msgIds);
    this.#mutate((messages) => {
      for (const msgId of doomed) {
        if (!messages.some((m) => m.msg_id === msgId)) throw new MessageNotFound(msgId);
      }
      const kept = withoutOrphanToolResults(messages.filter((m) => !doomed.has(m.msg_id)));
      messages.length = 0;
      messages.push(...kept);
      return changed(undefined);
    });
  }

  pendingRegenAlt(): PendingAlt | undefined {
    const parts = mergeToolLoopMessages(lastReply(this.#messages).reply).filter((message) => message.role === "assistant");
    const last = parts.at(-1);
    if (last === undefined) return undefined;
    const whole = { ...last, images: parts.flatMap((part) => part.images), content_blocks: parts.flatMap((part) => part.content_blocks) };
    return { alternatives: responsesWith(whole, parts.find((part) => part.alternatives !== undefined && part.alternatives.length > 0)) };
  }

  static attachGeneratedAlt(messages: Message[], prior: MessageAlternative[]): void {
    const target = messages.findLast((m) => m.role === "assistant");
    if (target === undefined) return;
    const active = required(mergeToolLoopMessages(messages).findLast((m) => m.role === "assistant"));
    const all = [...prior, alternativeFromMessage(active)];
    target.alt_index = all.length - 1;
    target.alt_count = all.length;
    target.alternatives = all;
  }

  async stampAttempt(msgId: string, at: number, attempt: string): Promise<string> {
    return this.#mutate((messages) => {
      const group = toolLoopGroups(messages).find((members) => members.some((message) => message.msg_id === msgId));
      const reply = group === undefined ? undefined : mergeToolLoopMessages(group)[0];
      if (group === undefined || reply?.role !== "assistant") throw new MessageNotFound(msgId);
      const target = required(group.find((message) => message.msg_id === reply.msg_id));
      const alternatives = target.alternatives ?? [];
      const shownAt = Math.min(target.alt_index ?? Infinity, alternatives.length - 1);
      if (at >= Math.max(alternatives.length, 1)) {
        throw new InvalidAlt(`attempt ${String(at + 1)} out of range (reply has ${String(Math.max(alternatives.length, 1))} attempt(s))`);
      }
      const alternative = alternatives[at];
      if (alternative?.attempt !== undefined) return unchanged(alternative.attempt);
      if (alternative === undefined && target.attempt !== undefined) return unchanged(target.attempt);
      const shown = alternative === undefined || at === shownAt;
      const stamped = (shown ? target.attempt : undefined) ?? attempt;
      if (alternative !== undefined) alternative.attempt = stamped;
      if (shown) for (const message of group) if (message.role === "assistant") message.attempt ??= stamped;
      return changed(stamped);
    });
  }

  async selectAlt(msgId: string, index: number): Promise<AltSelection> {
    return this.#mutate((messages) => {
      const merged = mergeToolLoopMessages([...messages]);
      const target = merged.find((m) => m.msg_id === msgId);
      if (target === undefined) throw new MessageNotFound(msgId);

      const altCount = target.alternatives?.length ?? 0;
      if (altCount === 0) {
        throw new InvalidAlt(`message ${msgId} has no alternate responses`);
      }
      const outOfRange = (): InvalidAlt =>
        new InvalidAlt(
          `alternate index ${index + 1} out of range (message has ${altCount} alternate response(s))`,
        );
      if (index >= altCount) throw outOfRange();

      stampAlternativeVersion(target, index);

      if ((target.alt_index ?? 0) === index) {
        return unchanged({
          msg_id: target.msg_id,
          alt_index: index,
          alt_count: altCount,
          content: target.content,
        });
      }

      const selected = messageFromAlternative(target, index);
      if (selected === undefined) throw outOfRange();

      const { start, before, reply, later } = lastReply(messages);
      const isCurrentTail = mergeToolLoopMessages(reply).findLast((m) => m.role === "assistant")?.msg_id === msgId;

      if (isCurrentTail) {
        messages.splice(start, Infinity, ...before, selected, ...later);
      } else {
        const replaced = turnMsgIds(messages, msgId);
        messages.splice(messages.findIndex((m) => replaced.includes(m.msg_id)), replaced.length, selected);
      }

      return changed({
        msg_id: selected.msg_id,
        alt_index: index,
        alt_count: altCount,
        content: selected.content,
      });
    });
  }

  #prepareRows(): void {
    startConversation(this.#conversation, () => serializeMessages(this.#messages), this.#repairRows);
    this.#repairRows = false;
  }

  #mutate<T>(mutation: (messages: Message[]) => Mutation<T>): T {
    const nextMessages = structuredClone(this.#messages);
    const { changed: didChange, result } = mutation(nextMessages);
    if (!didChange) return result;
    writeConversation(this.#conversation, serializeMessages(nextMessages));
    this.#messages = nextMessages;
    return result;
  }
}
