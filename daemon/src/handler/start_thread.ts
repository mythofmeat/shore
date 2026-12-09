import type { CharacterRegistry } from "../characters.ts";
import { threadDataDir } from "../config/dirs.ts";
import { withConversation } from "../engine/lifecycle.ts";
import type { Message } from "../engine/types.ts";
import type { ServerMessage } from "../protocol/server.ts";
import { sentPicturesDir } from "../storage/sent_pictures.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { ToolIoError } from "../tools/errors.ts";
import type { StartThreadRequest } from "../tools/start_thread.ts";
import { emitNewMessageEvent } from "./persistence.ts";
import { pictureProblems, sendPictures, type PictureSender } from "./pictures.ts";
import { Texts } from "../texts/texts.ts";
import type { ThreadRecord } from "../engine/threads.ts";
import { required } from "../util/required.ts";

export interface ThreadStarter {
  registry: CharacterRegistry;
  dataDir: string;
  emitEvent?: ((message: ServerMessage) => void) | undefined;
}

export async function startCharacterThread(starter: ThreadStarter, character: string, request: StartThreadRequest): Promise<ThreadRecord> {
  const { registry, emitEvent } = starter;
  const config = registry.effectiveConfig(character);
  const pictures: PictureSender = { workspace: characterWorkspace(config, character), dir: sentPicturesDir(starter.dataDir, character) };
  if (request.opening !== undefined) {
    const problems = await pictureProblems([request.opening], pictures.workspace);
    if (problems.length > 0) {
      throw new ToolIoError(Texts.of(config).always("start_refused", { pictures: problems.map((problem) => `- ${problem}`).join("\n") }));
    }
  }
  const created = await registry.createThread(character, request.name, {
    label: request.label,
    compaction: true,
    created_by: "character",
    ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
    ...(request.pins === undefined ? {} : { pins: request.pins }),
    ...(request.tags === undefined ? {} : { tags: request.tags }),
  });
  if (request.opening !== undefined) {
    const opening = request.opening;
    const engine = await registry.getOrCreate(character, request.name);
    const message: Message = {
      msg_id: `m_${crypto.randomUUID()}`,
      role: "assistant",
      content: opening,
      images: await sendPictures([opening], pictures),
      content_blocks: [{ type: "text", text: opening }],
      alternatives: [],
      timestamp: new Date().toISOString(),
    };
    await withConversation(threadDataDir(starter.dataDir, character, request.name), "update", async () => {
      await engine.appendMessage(message);
    });
    if (emitEvent !== undefined) {
      emitNewMessageEvent(emitEvent, character, "assistant_reply", engine.currentRevision(), message, request.name);
    }
  }
  emitEvent?.({ type: "threads_changed", character, thread: request.name });
  return required(created.threads.find((thread) => thread.id === request.name));
}
