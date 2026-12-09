import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { embedImageData } from "../src/engine/wire_images.ts";
import type { ImageRef, Message } from "../src/engine/types.ts";
import { cachedImageBytes } from "../src/storage/image_cache.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { toolPhase, type ToolExecution } from "../src/tools/execute.ts";
import { BUILTIN_TOOL_SCHEMAS } from "./support/builtin_tool_schemas.ts";
import { noisePng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";
import { mediaSupportFor } from "../src/llm/media_support.ts";

async function world() {
  const root = testTmp(`tool-images-${crypto.randomUUID()}`);
  const data = join(root, "data");
  const cache = join(root, "cache");
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(data, { recursive: true });
  const ctx: ToolContext = {
    texts: new Texts(), userName: "eve",
    workspaceDir, characterName: "ada", characterDataDir: join(data, "ada"), cacheDir: cache,
    conversationDir: join(data, "ada", "threads", "main"), historyDbPath: join(data, "shore.db"), configDir: root,
  };
  const exec: ToolExecution = {
    ctx, sendDirect: () => {}, schemas: BUILTIN_TOOL_SCHEMAS,
    limits: { max_result_chars: 50_000, timeout_ms: 5000 },
    now: () => "2026-10-22T10:00:00+11:00", newMessageId: () => crypto.randomUUID(),
  };
  const messages: Message[] = [];
  const phase = toolPhase(exec, messages);
  const read = async (file_path: string): Promise<ImageRef[]> => {
    const block = await phase.runTool({ id: crypto.randomUUID(), name: "read", input: { file_path } });
    await phase.recordTurn("user", [block]);
    return messages.at(-1)?.images ?? [];
  };
  return { root, cache, workspaceDir, read, phase, messages, exec };
}

test("a tool's pictures go with the one message that records its result, and a turn that writes to the workspace runs its tools one at a time", async () => {
  const { workspaceDir, phase, messages, exec } = await world();
  await writeFile(join(workspaceDir, "drawing.png"), Buffer.from(await noisePng(8, 8, 6)));
  const input = { file_path: "drawing.png" };
  const result = await phase.runTool({ id: "t1", name: "read", input });
  await phase.recordTurn("assistant", [{ type: "tool_use", id: "t1", name: "read", input }]);
  await phase.recordTurn("user", [result]);
  await phase.recordTurn("user", [result]);
  expect(messages.map((message) => message.images.map((image) => image.path))).toEqual([[], [join(workspaceDir, "drawing.png")], []]);
  expect(messages[1]?.content).toStartWith(`${join(workspaceDir, "drawing.png")}: image/png, 8×8`);

  expect(phase.parallel).toBeUndefined();
  expect(toolPhase({ ...exec, ctx: { ...exec.ctx, trackWorkspaceWrite: async (_name, _input, write) => await write() } }).parallel).toBe(false);
});

function embedded(image: ImageRef): string | undefined {
  const copy = [{ ...image }];
  embedImageData(copy);
  return copy[0]?.data;
}

test("reading a workspace picture again and again keeps no copy of it in the image cache", async () => {
  const { cache, workspaceDir, read } = await world();
  const png = Buffer.from(await noisePng(64, 64, 5));
  const file = join(workspaceDir, "drawing.png");
  await writeFile(file, png);
  await writeFile(join(workspaceDir, "page.md"), "![](drawing.png)\n");

  const shown = [...await read("drawing.png"), ...await read("drawing.png"), ...await read("page.md")];

  expect(shown.map((image) => image.path)).toEqual([file, file, file]);
  expect(cachedImageBytes(cache)).toBe(0);
  expect(embedded(shown[0] as ImageRef)).toBe(png.toString("base64"));
});

test("a workspace picture that changed after it was shown is no longer shown as that picture", async () => {
  const { workspaceDir, read } = await world();
  const file = join(workspaceDir, "drawing.png");
  await writeFile(file, Buffer.from(await noisePng(8, 8, 1)));
  const [shown] = await read("drawing.png");
  if (shown?.sha256 === undefined) throw new Error("the picture was not shown with a hash");

  await writeFile(file, Buffer.from(await noisePng(8, 8, 2)));

  expect(embedded(shown)).toBeUndefined();
});

test("a picture outside the workspace that is overwritten keeps every version it was read as", async () => {
  const { root, read } = await world();
  const sheet = join(root, "tmp", "contact-sheet.png");
  await mkdir(join(root, "tmp"), { recursive: true });
  const first = Buffer.from(await noisePng(8, 8, 3));
  const second = Buffer.from(await noisePng(8, 8, 4));
  await writeFile(sheet, first);
  const [before] = await read(sheet);
  await writeFile(sheet, second);
  const [after] = await read(sheet);
  if (before?.sha256 === undefined || after?.sha256 === undefined) throw new Error("the pictures were not shown with a hash");

  expect([embedded(before), embedded(after)]).toEqual([first.toString("base64"), second.toString("base64")]);
  expect([await readFile(before.path), await readFile(after.path)]).toEqual([first, second]);
});

test("for a model that hears, a sound read goes in the result as sound after what it is, and is neither shown nor kept as a picture", async () => {
  const { workspaceDir, exec } = await world();
  const sent: string[] = [];
  const song = Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0]), Buffer.alloc(26, 7)]);
  await writeFile(join(workspaceDir, "song.mp3"), song);
  const messages: Message[] = [];
  const phase = toolPhase({ ...exec, media: mediaSupportFor("gemini", "gemini-3-flash"), sendDirect: (frame) => sent.push(frame.type) }, messages);
  const block = await phase.runTool({ id: "t1", name: "read", input: { file_path: "song.mp3" } });
  await phase.recordTurn("user", [block]);
  const path = join(workspaceDir, "song.mp3");
  expect(block).toEqual({ type: "tool_result", tool_use_id: "t1", is_error: false, content: [
    { type: "text", text: `${path}: audio/mpeg, 32 bytes\n[${path} attached]` },
    { type: "media", source: { type: "base64", media_type: "audio/mpeg", data: song.toString("base64") } },
  ] });
  expect(sent).toEqual(["tool_call", "tool_result"]);
  expect(messages.at(-1)?.images).toEqual([]);
  const quiet = toolPhase({ ...exec, ctx: { ...exec.ctx, texts: Texts.from({ tool_media_attached: "" }) }, media: mediaSupportFor("gemini", "gemini-3-flash") });
  expect(await quiet.runTool({ id: "t2", name: "read", input: { file_path: "song.mp3" } })).toMatchObject({ content: [{ type: "text", text: `${path}: audio/mpeg, 32 bytes` }, { type: "media" }] });
  expect(await toolPhase(exec).runTool({ id: "t3", name: "read", input: { file_path: "song.mp3" } })).toMatchObject({ is_error: true });
});
