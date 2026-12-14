import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { Message } from "../engine/types.ts";
import { conversationLines, lineSize, shortReplyCall, spokenText } from "../memory/compaction/label.ts";
import type { ResolvedModel } from "../llm/request.ts";
import type { GenerateResponse, SidecarRequest } from "../llm/types.ts";
import { shoreLog } from "../log.ts";
import { Texts } from "../texts/texts.ts";

export const TITLE_CHARS = 60;

const TITLE_MESSAGE_BYTES = 1_000;

const TITLE_CONVERSATION_BYTES = 3_000;

const FALLBACK_WORDS = 6;

const CUT = "…";

const WRAPPING = /^["'“”‘’«»*_`#\s]+|["'“”‘’«»*_`.。\s]+$/gu;

const QUOTED_TITLE = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/u;

export type TitleFrom = "start" | "latest";

export interface ThreadTitleDeps {
  config: (character: string) => LoadedConfig;
  generate: (request: SidecarRequest, model: ResolvedModel, character: string) => Promise<GenerateResponse>;
  label: (character: string, thread: string, label: string) => Promise<void>;
  env?: NodeJS.ProcessEnv | undefined;
}

export class UnnamedThread extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnnamedThread";
  }
}

function shortened(text: string, room: number): string {
  const chars = Array.from(text);
  if (chars.length <= room) return text;
  const lastSpace = chars.slice(0, room).findLastIndex((char) => /\s/u.test(char));
  const kept = lastSpace === -1 ? chars.slice(0, room - 1) : chars.slice(0, lastSpace);
  return `${kept.join("").trimEnd()}${CUT}`;
}

function jsonTitle(reply: string): string | undefined {
  const quoted = QUOTED_TITLE.exec(reply)?.[1];
  if (quoted === undefined) return undefined;
  try {
    return JSON.parse(quoted) as string;
  } catch {
    return undefined;
  }
}

export function titleFromReply(reply: string): string | undefined {
  const line = jsonTitle(reply) ?? reply.split("\n").map((each) => each.trim()).find((each) => each !== "");
  if (line === undefined) return undefined;
  const bare = line.replace(/\s+/gu, " ").replace(/^\s*title\s*:/iu, "").replace(WRAPPING, "");
  return bare === "" ? undefined : shortened(bare, TITLE_CHARS);
}

export function titleFromWords(text: string): string | undefined {
  const words = text.trim().split(/\s+/u).filter((word) => word !== "");
  if (words.length === 0) return undefined;
  const kept = words.slice(0, FALLBACK_WORDS).join(" ");
  const title = shortened(kept, TITLE_CHARS);
  return words.length > FALLBACK_WORDS && !title.endsWith(CUT) ? `${title}${CUT}` : title;
}

export function titleConversation(messages: readonly Message[], names: { char: string; user: string }, from: TitleFrom): { text: string; cut: boolean } {
  const { lines, cut } = conversationLines(messages, names, TITLE_MESSAGE_BYTES);
  const kept: string[] = [];
  let room = TITLE_CONVERSATION_BYTES;
  for (const line of from === "start" ? lines : [...lines].reverse()) {
    room -= lineSize(line);
    if (room < 0) break;
    kept.push(line);
  }
  if (from === "latest") kept.reverse();
  return { text: kept.join("\n"), cut: cut || kept.length < lines.length };
}

export async function askThreadTitle(deps: ThreadTitleDeps, character: string, thread: string, messages: readonly Message[], from: TitleFrom): Promise<string | undefined> {
  const effective = deps.config(character);
  const names = { char: character, user: resolveDisplayName(effective.app.chat) };
  const conversation = titleConversation(messages, names, from);
  if (conversation.text === "") return undefined;
  const prompt = Texts.of(effective).always("thread_title", { ...names, cut: conversation.cut ? "yes" : undefined, latest: from === "latest" ? "yes" : undefined }).trim();
  const { request, model } = await shortReplyCall(character, thread, effective, [{ type: "text", text: conversation.text }, { type: "text", text: prompt }], deps.env);
  const reply = await deps.generate(request, model, character);
  return reply.finish_reason === "refusal" ? undefined : titleFromReply(reply.content);
}

function firstSpoken(messages: readonly Message[]): string {
  return messages.map(spokenText).find((text) => text.trim() !== "") ?? "";
}

export class ThreadTitles {
  readonly #deps: () => ThreadTitleDeps;
  readonly #running = new Set<string>();
  #pending: Promise<unknown> = Promise.resolve();

  constructor(deps: () => ThreadTitleDeps) {
    this.#deps = deps;
  }

  name(character: string, thread: string, messages: readonly Message[], fallback?: string): void {
    const key = `${character}\u0000${thread}`;
    if (this.#running.has(key)) return;
    this.#running.add(key);
    const naming = this.#name(character, thread, messages, fallback)
      .catch((error: unknown) => { shoreLog.warn(`shore: failed to generate title for thread ${thread} of ${character}: ${String(error)}`); })
      .finally(() => { this.#running.delete(key); });
    this.#pending = Promise.all([this.#pending, naming]);
  }

  async #name(character: string, thread: string, messages: readonly Message[], fallback: string | undefined): Promise<void> {
    const deps = this.#deps();
    let title: string | undefined;
    try {
      title = await askThreadTitle(deps, character, thread, messages, "start");
    } catch (error) {
      shoreLog.warn(`shore: model did not return a title for thread ${thread} of ${character}; falling back to first words: ${String(error)}`);
    }
    const label = title ?? titleFromWords(firstSpoken(messages)) ?? titleFromWords(fallback ?? "");
    if (label !== undefined) await deps.label(character, thread, label);
  }

  async rename(character: string, thread: string, messages: readonly Message[]): Promise<string> {
    if (firstSpoken(messages) === "") throw new UnnamedThread("Thread has no messages to generate a title from.");
    const title = await askThreadTitle(this.#deps(), character, thread, messages, "latest");
    if (title === undefined) throw new UnnamedThread("Model did not return a title. Try again or enter one manually.");
    return title;
  }

  async settled(): Promise<void> {
    await this.#pending;
  }
}
