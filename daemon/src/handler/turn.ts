import { shoreLog } from "../log.ts";

import type { LoadedConfig } from "../config/loader.ts";
import type { Message } from "../engine/types.ts";
import type { PendingAlt } from "../engine/message_store.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { StreamResult } from "../llm/stream.ts";
import { emitStreamEnd } from "../llm/stream.ts";
import type { Usage } from "../llm/types.ts";
import { isWakeOpener, readThreadsIndex } from "../engine/threads.ts";
import { isToolResultOnly, MessageStore } from "../engine/message_store.ts";
import { threadArchive } from "../engine/segments.ts";
import { conversationOf } from "../storage/conversations.ts";
import { MAIN_THREAD } from "../config/dirs.ts";
import type { Texts } from "../texts/texts.ts";
import { emitNewMessageEvent } from "./persistence.ts";
import { ingestImages, type ImageUpload } from "./images.ts";
import { DEFAULT_IMAGE_SETTINGS, type ImageSettings } from "../llm/image_settings.ts";

export interface TurnEngine {
  readonly thread?: string;
  messages(): readonly Message[];
  appendMessage(msg: Message): Promise<void>;
  currentRevision(): number;
  userTurnCount(): number;
  pendingRegenAlt(): PendingAlt | undefined;
  messagesAfterLastUserTurn(): readonly Message[];
  segments(): { segmentCount(): number; readSegment(index: number): Promise<Message[]>; userTurnTimes(): readonly string[] };
  reload(): Promise<void>;
}

export interface TurnAutonomy {
  ensureState(character: string, config: LoadedConfig): boolean;
  needsActivityBackfill(character: string): boolean;
  backfillActivity(character: string, timestamps: readonly Date[]): void;
  onUserMessage(character: string): void;
}

export interface TurnContext {
  emitEvent: (message: ServerMessage) => void;
  sendDirect: (message: ServerMessage) => void;
  accepted?: () => Promise<void>;
  autonomy: TurnAutonomy;
  now: () => string;
  newMessageId: () => string;
}

export interface TurnBody {
  text: string;
  images: readonly string[];
  image_data: readonly ImageUpload[];
}

export function bodyHasContent(body: TurnBody): boolean {
  return body.text !== "" || body.images.length > 0 || body.image_data.length > 0;
}

export async function appendUserTurn(
  ctx: TurnContext,
  engine: TurnEngine,
  cacheDir: string,
  charName: string,
  body: TurnBody,
  regen: boolean,
  texts: Texts,
  rid: string | null = null,
  uploadSettings: Readonly<ImageSettings> = DEFAULT_IMAGE_SETTINGS,
  annotations: Pick<Message, "last_elsewhere" | "prompt_changes" | "origin"> = {},
): Promise<PendingAlt | undefined> {
  if (regen) return engine.pendingRegenAlt() ?? { alternatives: [] };
  if (!bodyHasContent(body)) return undefined;

  const { images, blocks } = await ingestImages(
    texts,
    cacheDir,
    charName,
    body.images,
    body.image_data,
    uploadSettings,
  );

  const contentBlocks = [...blocks];
  if (body.text !== "") contentBlocks.push({ type: "text", text: body.text });

  const userMsg: Message = {
    msg_id: ctx.newMessageId(),
    role: "user",
    content: body.text,
    images,
    content_blocks: contentBlocks,
    alternatives: [],
    timestamp: ctx.now(),
    ...annotations,
  };

  await engine.appendMessage(userMsg);

  emitNewMessageEvent(
    ctx.emitEvent,
    charName,
    "user_input",
    engine.currentRevision(),
    { ...userMsg, images: userMsg.images.map((i) => ({ ...i })) },
    engine.thread,
    rid,
  );
  await ctx.accepted?.();

  return undefined;
}

const ACTIVITY_BACKFILL_DAYS = 90;

export async function ensureAndBackfillAutonomy(
  ctx: Pick<TurnContext, "autonomy">,
  engine: TurnEngine,
  charName: string,
  config: LoadedConfig,
  now: Date = new Date(),
): Promise<void> {
  ctx.autonomy.ensureState(charName, config);
  if (!ctx.autonomy.needsActivityBackfill(charName)) return;

  const cutoff = now.getTime() - ACTIVITY_BACKFILL_DAYS * 24 * 60 * 60 * 1000;
  const timestamps: Date[] = [];
  const collect = (messages: readonly Message[], archived: readonly string[]): void => {
    const live = messages.filter((msg) => msg.role === "user" && !isToolResultOnly(msg) && !isWakeOpener(msg));
    for (const timestamp of [...live.map((msg) => msg.timestamp), ...archived]) {
      const at = new Date(timestamp);
      if (at.getTime() >= cutoff) timestamps.push(at);
    }
  };

  collect(engine.messages(), engine.segments().userTurnTimes());
  const dataDir = config.dirs.data;
  const index = await readThreadsIndex(dataDir, charName);
  const current = engine.thread ?? MAIN_THREAD;
  for (const thread of index?.threads ?? []) {
    if (thread.id === current) continue;
    try {
      const store = await MessageStore.load(conversationOf(dataDir, charName, thread.id));
      const archive = await threadArchive(dataDir, charName, thread.id);
      try {
        collect(store.messages(), archive.userTurnTimes());
      } finally {
        archive.close();
      }
    } catch (e) {
      shoreLog.warn(`shore: could not read ${charName}/${thread.id} for activity history: ${String(e)}`);
    }
  }

  ctx.autonomy.backfillActivity(charName, timestamps);
}

export function notifyUserMessageIfFresh(
  ctx: TurnContext,
  charName: string,
  body: TurnBody,
  regen: boolean,
): void {
  if (regen || !bodyHasContent(body)) return;
  ctx.autonomy.onUserMessage(charName);
}

const U64_MAX = 18_446_744_073_709_551_615n;

export function contextTokensFor(usage: Usage): number {
  const sum =
    BigInt(usage.input_tokens) +
    BigInt(usage.cache_read_tokens) +
    BigInt(usage.cache_creation_tokens);
  return Math.min(Number(sum), Number(U64_MAX));
}

export function emitPostPersistStreamEnd(
  ctx: TurnContext,
  engine: TurnEngine,
  rid: string | undefined,
  result: StreamResult,
): void {
  const last = engine.messages().findLast((message) => message.role === "assistant");
  emitStreamEnd(ctx.sendDirect, result, {
    isFinal: true,
    ...(rid === undefined ? {} : { rid }),
    ...(last === undefined ? {} : { msgId: last.msg_id }),
    revision: engine.currentRevision(),
  });
}
