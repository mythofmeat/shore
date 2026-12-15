import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import type { Message } from "../src/engine/types.ts";
import { FullThreadError, refuseWhenFull, roomLeft, threadRoom, type ThreadRoomParams } from "../src/handler/thread_room.ts";
import type { TurnBody } from "../src/handler/turn.ts";
import { imageTierForModel } from "../src/llm/image_tokens.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { outcomeOf } from "./support/outcome.ts";
import { writePromptSnapshotFile } from "./support/storage.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-12-14T10:00:00.000Z";

const said = (id: string, role: Message["role"], text: string): Message => ({ msg_id: id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: NOW });
const tokens = (count: number): string => "x".repeat(Math.floor(count * 3.2));
const body = (text: string, images = 0, inline = 0): TurnBody => ({
  text, images: Array.from({ length: images }, (_, i) => `/lamp-${String(i)}.png`), image_data: Array.from({ length: inline }, () => ({})),
}) as unknown as TurnBody;

const TALK = [said("u1", "user", "light the lamp"), said("a1", "assistant", "lit"), said("u2", "user", "and the door"), said("a2", "assistant", "shut")];

async function thread(messages: readonly Message[], maxContextTokens = 20_000): Promise<ThreadRoomParams> {
  const root = await mkdtemp(testTmp("shore-thread-room-"));
  const data = join(root, "data");
  mkdirSync(join(root, "config", "characters", "ada", "workspace"), { recursive: true });
  mkdirSync(join(data, "ada", "threads", "main"), { recursive: true });
  const resolved: ResolvedModel = {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: "SHORE_THREAD_ROOM_KEY", maxContextTokens, maxOutputTokens: 1000,
  };
  const models = emptyCatalog();
  models.chat.set("chat.fixture", resolved);
  const config: LoadedConfig = {
    app: promptedAppConfig(), models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data, cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  return { character: "ada", dataDir: data, config, resolved, thread: "main", messages };
}

test("a thread has enough room until its messages reach nine tenths of what they may take, a little from there, and none past all of it", () => {
  const left = (messageTokens: number, messages = TALK) => roomLeft({ messageTokens, messageBudget: 1000 }, messages);
  expect([left(0), left(899), left(900), left(1000), left(1001)]).toEqual(["enough", "enough", "little", "little", "none"]);
  expect(left(5000, []), "nothing to compact, so nothing to ask for").toBe("enough");
  expect(left(5000, TALK.slice(0, 2)), "its only turn can be compacted").toBe("none");
});

test("a message is refused once it wouldn't fit, pictures counted at their most, and so is another reply to a thread already past its room", async () => {
  const at = await thread(TALK);
  const { messageTokens, messageBudget } = await threadRoom(at);
  const spare = messageBudget - messageTokens;
  const refused = (added: TurnBody, regen = false, on = at) => outcomeOf(refuseWhenFull(on, added, regen));
  expect(await refused(body(tokens(spare - 2)))).not.toThrow();
  expect(await refused(body(tokens(spare + 4)))).toThrow("This thread is full; message not sent. Compact the thread to generate a handover and archive older turns.");
  const picture = imageTierForModel("claude-fixture").maxTokens;
  const fits = Math.floor((spare - 2) / picture);
  expect(fits).toBeGreaterThan(1);
  expect(await refused(body("", fits - 1, 1))).not.toThrow();
  expect(await refused(body("", fits, 1))).toThrow(FullThreadError);
  expect(await refused(body("", 1, fits))).toThrow(FullThreadError);
  expect(await refused(body(tokens(spare + 4)), true), "asking for another reply adds nothing").not.toThrow();

  const over = { ...at, messages: [...TALK.slice(0, 2), said("u2", "user", tokens(messageBudget))] };
  expect(await refused(body(""), true, over)).toThrow("This thread is full; reply not regenerated. Compact the thread to generate a handover and archive older turns.");

  const filled = (length: number) => ({ ...at, messages: [...TALK.slice(0, 2), said("u2", "user", "x".repeat(length))] });
  let length = 0;
  for (let step = 1 << 16; step > 0; step >>= 1) if ((await threadRoom(filled(length + step))).messageTokens <= messageBudget) length += step;
  expect((await threadRoom(filled(length))).messageTokens).toBe(messageBudget);
  expect(await refused(body(""), false, filled(length)), "room is what may be used, all of it").not.toThrow();
  expect(await refused(body(""), true, filled(length))).not.toThrow();
  expect(await refused(body(""), false, filled(length + 4))).toThrow(FullThreadError);
});

test("a thread with nothing to compact is never refused: an empty one, and another reply to the only turn", async () => {
  const empty = await thread([]);
  expect(await outcomeOf(refuseWhenFull(empty, body(tokens(90_000)), false))).not.toThrow();
  const single = await thread([said("u1", "user", tokens(90_000))]);
  expect(await outcomeOf(refuseWhenFull(single, body(""), true))).not.toThrow();
  expect(await outcomeOf(refuseWhenFull(single, body(""), false))).toThrow(FullThreadError);
});

test("a thread's handover takes its room from the messages", async () => {
  const at = await thread(TALK);
  const before = await threadRoom(at);
  const history = HistoryStore.open(join(at.dataDir, HISTORY_DB_FILE));
  try {
    history.putSegment("ada", 0, { file: "0001.jsonl", compacted_at: NOW, handover: tokens(2000) }, [said("old", "user", "light it")]);
  } finally {
    history.close();
  }
  const after = await threadRoom(at);
  expect(after.messageTokens).toBe(before.messageTokens);
  expect(before.messageBudget - after.messageBudget).toBeGreaterThan(1700);
});

test("when a thread already has an active prompt snapshot, room measurement uses the snapshot and any supplied prior context", async () => {
  const at = await thread(TALK);
  initializeDatabase(at.dataDir);
  const characterDir = join(at.dataDir, "ada");
  writePromptSnapshotFile(characterDir, ".snapshot", "1", "main");
  writePromptSnapshotFile(characterDir, "SOUL.md", "You are Ada.", "main");
  writeFileSync(join(at.config.dirs.config, "characters", "ada", "workspace", "SOUL.md"), tokens(5000));
  const fromSnapshot = await threadRoom({ ...at, prior: { archived: false } });
  const withHandover = await threadRoom({ ...at, prior: { archived: true, handover: tokens(2000) } });
  expect(fromSnapshot.messageBudget - withHandover.messageBudget).toBeGreaterThan(1700);
  expect(fromSnapshot.messageBudget).toBeGreaterThan(15_000);
});
