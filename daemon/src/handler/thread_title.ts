import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { shortReplyCall } from "../memory/compaction/label.ts";
import type { ResolvedModel } from "../llm/request.ts";
import type { GenerateResponse, SidecarRequest } from "../llm/types.ts";
import { shoreLog } from "../log.ts";
import { Texts } from "../texts/texts.ts";

export const TITLE_CHARS = 60;

const TITLE_MESSAGE_BYTES = 2_000;

const FALLBACK_WORDS = 6;

const CUT = "…";

const WRAPPING = /^["'“”‘’«»*_`#\s]+|["'“”‘’«»*_`.。\s]+$/gu;

export interface ThreadTitleDeps {
  config: (character: string) => LoadedConfig;
  generate: (request: SidecarRequest, model: ResolvedModel, character: string) => Promise<GenerateResponse>;
  label: (character: string, thread: string, label: string) => Promise<void>;
  env?: NodeJS.ProcessEnv | undefined;
}

function shortened(text: string, room: number): string {
  const chars = Array.from(text);
  if (chars.length <= room) return text;
  const lastSpace = chars.slice(0, room).findLastIndex((char) => /\s/u.test(char));
  const kept = lastSpace === -1 ? chars.slice(0, room - 1) : chars.slice(0, lastSpace);
  return `${kept.join("").trimEnd()}${CUT}`;
}

export function titleFromReply(reply: string): string | undefined {
  const line = reply.split("\n").map((each) => each.trim()).find((each) => each !== "");
  if (line === undefined) return undefined;
  const bare = line.replace(/^title\s*:/iu, "").replace(WRAPPING, "");
  return bare === "" ? undefined : shortened(bare, TITLE_CHARS);
}

export function titleFromWords(text: string): string | undefined {
  const words = text.trim().split(/\s+/u).filter((word) => word !== "");
  if (words.length === 0) return undefined;
  const kept = words.slice(0, FALLBACK_WORDS).join(" ");
  const title = shortened(kept, TITLE_CHARS);
  return words.length > FALLBACK_WORDS && !title.endsWith(CUT) ? `${title}${CUT}` : title;
}

function messageCut(text: string): { text: string; cut: boolean } {
  if (Buffer.byteLength(text, "utf8") <= TITLE_MESSAGE_BYTES) return { text, cut: false };
  let room = TITLE_MESSAGE_BYTES;
  const kept: string[] = [];
  for (const char of text) {
    room -= Buffer.byteLength(char, "utf8");
    if (room < 0) break;
    kept.push(char);
  }
  return { text: `${kept.join("").trimEnd()}${CUT}`, cut: true };
}

export async function askThreadTitle(deps: ThreadTitleDeps, character: string, thread: string, text: string): Promise<string | undefined> {
  const effective = deps.config(character);
  const message = messageCut(text.trim());
  const prompt = Texts.of(effective).always("thread_title", { char: character, user: resolveDisplayName(effective.app.chat), cut: message.cut ? "yes" : undefined }).trim();
  const { request, model } = await shortReplyCall(character, thread, effective, [{ type: "text", text: message.text }, { type: "text", text: prompt }], deps.env);
  const reply = await deps.generate(request, model, character);
  return reply.finish_reason === "refusal" ? undefined : titleFromReply(reply.content);
}

export class ThreadTitles {
  readonly #deps: () => ThreadTitleDeps;
  readonly #running = new Set<string>();
  #pending: Promise<unknown> = Promise.resolve();

  constructor(deps: () => ThreadTitleDeps) {
    this.#deps = deps;
  }

  name(character: string, thread: string, text: string): void {
    const key = `${character}\u0000${thread}`;
    if (text.trim() === "" || this.#running.has(key)) return;
    this.#running.add(key);
    const naming = this.#name(character, thread, text)
      .catch((error: unknown) => { shoreLog.warn(`shore: thread ${thread} of ${character} was left unnamed: ${String(error)}`); })
      .finally(() => { this.#running.delete(key); });
    this.#pending = Promise.all([this.#pending, naming]);
  }

  async #name(character: string, thread: string, text: string): Promise<void> {
    const deps = this.#deps();
    let title: string | undefined;
    try {
      title = await askThreadTitle(deps, character, thread, text);
    } catch (error) {
      shoreLog.warn(`shore: the model gave no title for thread ${thread} of ${character}, so its first words name it: ${String(error)}`);
    }
    const label = title ?? titleFromWords(text);
    if (label !== undefined) await deps.label(character, thread, label);
  }

  async settled(): Promise<void> {
    await this.#pending;
  }
}
