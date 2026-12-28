import { shoreLog } from "../log.ts";

import { randomUUID } from "node:crypto";

import {
  characterDataDir,
  threadDataDir,
} from "../config/dirs.ts";

import { toolGrants } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { ResolvedModel } from "../config/models.ts";
import { configView, resolveChatModelForCharacter } from "../config/preferences.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import { MessageStore, isToolResultOnly } from "../engine/message_store.ts";
import type { Message } from "../engine/types.ts";
import { buildChatShapeRequestFromDisk } from "../handler/context.ts";
import type { BuiltRequest } from "../llm/request.ts";
import { priorContext } from "../memory/compaction/archive.ts";
import { latestThreadOf, threadChatChoice } from "../engine/threads.ts";
import type { McpTools } from "../tools/mcp_holder.ts";
import { Texts } from "../texts/texts.ts";
import { conversationIn } from "../storage/conversations.ts";


export function historyIsBetweenTurns(messages: readonly Message[]): boolean {
  return messages.at(-1)?.role === "assistant";
}

export function wakeRebuildMessages(
  character: string,
  messages: readonly Message[],
  anchor: () => Message,
): Message[] | undefined {
  const hasUserTurn = messages.some((m) => m.role === "user" && !isToolResultOnly(m));

  if (hasUserTurn) {
    if (!historyIsBetweenTurns(messages)) {
      shoreLog.info(
        `shore: request rebuild for ${character} skipped — the conversation is mid-turn`,
      );
      return undefined;
    }
    return [...messages];
  }

  if (messages.length > 0 && !historyIsBetweenTurns(messages)) {
    shoreLog.info(
      `shore: request rebuild for ${character} skipped — the conversation is mid-turn`,
    );
    return undefined;
  }

  shoreLog.info(
    `shore: request rebuild for ${character} — no live user turn, rebuilding from memory`,
  );
  return [anchor(), ...messages];
}

export function idleAnchorMessage(
  texts: Texts,
  newId: () => string = () => `m_${randomUUID()}`,
  now: () => string = () => new Date().toISOString(),
): Message {
  const text = texts.always("idle_resume");
  return {
    msg_id: newId(),
    role: "user",
    content: text,
    images: [],
    content_blocks: [{ type: "text", text }],
    alternatives: [],
    timestamp: now(),
  };
}

export interface RebuildDeps {
  env?: NodeJS.ProcessEnv | undefined;
  mcpRegistry: Pick<McpTools, "toolDefsFiltered">;
  newId?: () => string;
  now?: () => string;
  timeZone?: string;
  thread?: string | undefined;
}

export async function threadRequest(
  character: string,
  thread: string,
  config: LoadedConfig,
  messages: Message[],
  deps: Pick<RebuildDeps, "env" | "mcpRegistry" | "timeZone">,
  activeConversation: boolean,
): Promise<(BuiltRequest & { resolved: ResolvedModel }) | undefined> {
  const dataDir = config.dirs.data;
  const resolved = resolveChatModelForCharacter(
    configView(config),
    character,
    (v, c, n, h) => findEffectiveModel(v, c, n, h),
    await threadChatChoice(dataDir, character, thread),
  );
  if (resolved === undefined) return undefined;
  const built = await buildChatShapeRequestFromDisk(
    character,
    characterDataDir(dataDir, character),
    config,
    resolved,
    messages,
    priorContext(dataDir, character, thread),
    {
      mcpToolDefs: deps.mcpRegistry.toolDefsFiltered(toolGrants(config.app.tools), config.app.mcp),
      thread,
      activeConversation,
      ...(deps.env === undefined ? {} : { env: deps.env }),
      ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
    },
  );
  return { ...built, resolved };
}

export async function rebuildRequestFromDisk(
  character: string,
  dataDir: string,
  config: LoadedConfig,
  deps: RebuildDeps,
): Promise<(BuiltRequest & { thread: string }) | undefined> {
  const started = performance.now();
  const thread = deps.thread ?? (await latestThreadOf(dataDir, character));
  const conversationDir = threadDataDir(dataDir, character, thread);

  let store: MessageStore;
  try {
    store = await MessageStore.load(conversationIn(conversationDir));
  } catch (e) {
    shoreLog.warn(`shore: request rebuild for ${character} could not load messages: ${String(e)}`);
    return undefined;
  }

  const selected = wakeRebuildMessages(character, store.messages(), () =>
    idleAnchorMessage(
      Texts.of(config),
      deps.newId ?? (() => `m_${randomUUID()}`),
      deps.now ?? (() => new Date().toISOString()),
    ),
  );
  if (selected === undefined) return undefined;

  try {
    const built = await threadRequest(character, thread, config, selected, deps, store.messageCount() > 0);
    if (built === undefined) return undefined;
    shoreLog.info(`shore: rebuilt the request for ${character} from disk (thread=${thread}, took=${String(Math.round(performance.now() - started))}ms)`);
    return { ...built, thread };
  } catch (e) {
    shoreLog.warn(`shore: request rebuild for ${character} failed: ${String(e)}`);
    return undefined;
  }
}
