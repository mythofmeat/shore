import { expect, spyOn, test } from "bun:test";
import { existsSync, utimesSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { defaultImagesConfig, type ImagesConfig } from "../src/config/app.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import { base64ImageDimensions } from "../src/llm/image_dimensions.ts";
import { DEFAULT_IMAGE_CACHE_BYTES, setImageCacheLimit, toolImageCacheDir } from "../src/storage/image_cache.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { Texts } from "../src/texts/texts.ts";
import { withResultCeiling, type ToolContext } from "../src/tools/dispatch.ts";
import { runToolUse, type ToolExecution } from "../src/tools/execute.ts";
import { carryToolMedia, type ToolMediaItem } from "../src/tools/media.ts";
import { noisePng, transparentPng, withTextChunk } from "./support/test_images.ts";
import { SQUARE_WEBM_16X16_ONE_SECOND } from "./support/tiny_videos.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import * as video from "../src/tools/video.ts";
import { testTmp } from "./support/tmp.ts";
import { base64Bytes } from "../src/util/base64.ts";

const PNG = transparentPng(1, 1).toString("base64");

const picture = (label: string, extra: Partial<ToolMediaItem> = {}): ToolMediaItem => ({ mime_type: "image/png", data: PNG, label, ...extra });

async function world(media: ToolMediaItem[], options: { cache?: boolean | string; maxBytes?: number; rid?: string; value?: string; images?: ImagesConfig; root?: string; imageCeiling?: number } = {}) {
  const root = options.root ?? testTmp(`tool-media-${crypto.randomUUID()}`);
  await mkdir(root, { recursive: true });
  const frames: ServerMessage[] = [];
  const cacheDir = options.cache === true ? join(root, "cache") : options.cache;
  const ctx: ToolContext = {
    texts: new Texts(), userName: "eve", characterName: "ada", workspaceDir: join(root, "workspace"), characterDataDir: root, conversationDir: root,
    historyDbPath: join(root, "h.db"), configDir: root, ...(cacheDir === undefined || cacheDir === false ? {} : { cacheDir }),
    ...(options.images === undefined ? {} : { images: options.images }),
    mcpCall: () => Promise.resolve(carryToolMedia({ value: options.value ?? "looked", media, extra: [] })),
  };
  const exec: ToolExecution = {
    ctx, sendDirect: (frame) => frames.push(frame),
    limits: { timeout_ms: 0, max_result_chars: 0, ...(options.maxBytes === undefined ? {} : { max_inline_image_bytes: options.maxBytes }) },
    now: () => "2026-11-24T00:00:00Z", newMessageId: () => "m_1",
    ...(options.rid === undefined ? {} : { rid: options.rid }),
  };
  const look = () => runToolUse({ id: "t1", name: "mcp__camera__look", input: {} }, exec);
  const run = options.imageCeiling === undefined ? await look() : await withResultCeiling(9_000, look, "bytes", { imageBytes: options.imageCeiling });
  const content = (run.block as Extract<ContentBlock, { type: "tool_result" }>).content;
  const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  const shape = blocks.map((block) => block.type === "text" ? block.text : block.type);
  const edges = blocks.flatMap((block) => block.type === "image" ? [base64ImageDimensions(block.source.data)?.width] : []);
  const sent = blocks.flatMap((block) => block.type === "image" ? [[block.source.media_type, base64Bytes(block.source.data)] as const] : []);
  return { run, frames, shape, edges, sent, images: frames.flatMap((frame) => frame.type === "tool_result" ? frame.images ?? [] : []) };
}

async function preparedBytes(): Promise<number> {
  const { images } = await world([picture("probe")]);
  return Buffer.from(images[0]?.data ?? "", "base64").byteLength;
}

test("a picture with nowhere to keep a copy is still sent, and says its copy couldn't be saved", async () => {
  const { run, frames, shape, images } = await world([picture("the lamp")], { rid: "r1" });
  expect(shape).toEqual(["looked\n[the lamp: a separate media copy could not be saved]\n[the lamp attached]", "image"]);
  expect(frames.filter((frame) => frame.type === "send_image")).toEqual([]);
  expect(images.map((image) => image.path)).toEqual(["tool-image:t1:0"]);
  expect(frames.find((frame) => frame.type === "tool_result")).toMatchObject({ type: "tool_result", rid: "r1", is_error: false });
  expect(run.pictures).toEqual([]);
});

test("a picture kept in the cache is sent to the user's screen, and its result says where its file is", async () => {
  const { run, frames, shape } = await world([picture("the lamp")], { cache: true, rid: "r1" });
  const sent = frames.find((frame) => frame.type === "send_image");
  expect(sent).toMatchObject({ type: "send_image", rid: "r1", caption: "the lamp", data: PNG });
  const path = (sent as { path: string }).path;
  expect(shape).toEqual([`looked\n[the lamp attached; its file is ${path}]`, "image"]);
  expect(run.pictures.map(({ path: kept, caption, sha256 }) => [kept, caption, /^[0-9a-f]{64}$/.test(sha256 ?? "")])).toEqual([[path, "the lamp", true]]);
  expect((await world([picture("the lamp")], { cache: true })).frames.find((frame) => frame.type === "send_image")).not.toHaveProperty("rid");
});

test("at most twenty pictures go to the model in one result, and the rest are named", async () => {
  const many = Array.from({ length: 21 }, (_, n) => picture(`shot ${String(n + 1)}`));
  const { shape, images } = await world(many, { cache: true });
  expect(shape.filter((part) => part === "image")).toHaveLength(20);
  expect(shape[0]).toStartWith("looked\n[shot 21 not sent to the model: at most 20 images and 5242880 bytes of prepared image data are sent per tool result]\n[shot 1 attached");
  expect(images).toHaveLength(21);
});

test("pictures go to the model until their prepared bytes reach the limit, the limit itself included, and the rest are named", async () => {
  const bytes = await preparedBytes();
  const exact = await world([picture("one"), picture("two")], { maxBytes: bytes * 2, cache: true });
  expect(exact.shape.filter((part) => part === "image")).toHaveLength(2);
  const over = await world([picture("one"), picture("two"), picture("three")], { maxBytes: bytes * 2 - 1, cache: true });
  expect(over.shape.filter((part) => part === "image")).toHaveLength(1);
  expect(over.shape[0]).toStartWith(`looked\n[two, three not sent to the model: at most 20 images and ${String(bytes * 2 - 1)} bytes of prepared image data are sent per tool result]\n[one attached`);
  const full = await world([picture("one"), picture("odd", { mime_type: "image/x-unknown" })], { maxBytes: bytes, cache: true });
  expect(full.run.isError).toBe(false);
  expect(full.shape[0]).toStartWith(`looked\n[odd not sent to the model: at most 20 images and ${String(bytes)} bytes of prepared image data are sent per tool result]\n[one attached`);
});

test("pictures switched off for a tool are all named as not sent, and say so", async () => {
  const { shape } = await world([picture("one"), picture("two")], { maxBytes: 0, cache: true });
  expect(shape).toEqual(["looked\n[one, two not sent to the model: inline images are disabled for this tool]"]);
});

test("a picture that can't be prepared makes the result an error and says why, and one placed in the text goes where it was", async () => {
  const broken = await world([picture("a drawing", { mime_type: "image/x-unknown" })], { cache: true });
  expect(broken.run.isError).toBe(true);
  expect(broken.shape).toEqual(["looked\n[a drawing not sent to the model: image/x-unknown is not a supported format]"]);
  const placed = await world([picture("the map", { at: 4 })], { value: "see:\nthe map above", cache: true });
  expect(placed.shape.slice(1)).toEqual(["image", "\nthe map above"]);
  expect(placed.shape[0]).toStartWith("see:\n[the map attached; its file is ");
});

test("a picture held back without a copy saved says both, and is still offered to the user's screen, however it was held back", async () => {
  const unsaved = (label: string) => `[${label}: a separate media copy could not be saved]`;
  const off = await world([picture("one")], { maxBytes: 0 });
  expect(off.shape).toEqual([`looked\n${unsaved("one")}\n[one not sent to the model: inline images are disabled for this tool]`]);
  expect(off.images.map((image) => image.caption)).toEqual(["one"]);
  const over = await world([picture("one")], { maxBytes: 1 });
  expect(over.shape).toEqual([`looked\n${unsaved("one")}\n[one not sent to the model: at most 20 images and 1 bytes of prepared image data are sent per tool result]`]);
  expect(over.images.map((image) => image.caption)).toEqual(["one"]);
  const broken = await world([picture("odd", { mime_type: "image/x-unknown" })]);
  expect(broken.shape).toEqual([`looked\n${unsaved("odd")}\n[odd not sent to the model: image/x-unknown is not a supported format]`]);
  expect(broken.images.map((image) => image.caption)).toEqual(["odd"]);
});

test("a picture read made smaller before it reached the model says so, even when nothing more was done to it", async () => {
  const root = testTmp(`tool-media-read-${crypto.randomUUID()}`);
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, "padded.png"), withTextChunk(transparentPng(40, 40), 5 * 1024 * 1024));
  const ctx: ToolContext = { texts: new Texts(), userName: "eve", characterName: "ada", workspaceDir, characterDataDir: root, conversationDir: root, historyDbPath: join(root, "h.db"), configDir: root };
  const exec: ToolExecution = { ctx, sendDirect: () => {}, limits: { timeout_ms: 0, max_result_chars: 0 }, now: () => "2026-11-24T00:00:00Z", newMessageId: () => "m_1" };
  const run = await runToolUse({ id: "t1", name: "read", input: { file_path: "padded.png" } }, exec);
  expect(run.output).toContain(`[${join(workspaceDir, "padded.png")}: reduced from 40×40 PNG`);
});

test("pictures placed in the text go in order of where they were placed, whatever order they came in", async () => {
  const { shape } = await world([picture("b", { at: 8 }), picture("c", { at: 11 }), picture("a", { at: 4 })], { value: "aaa\nbbb\nccc" });
  const sent = (label: string) => `[${label}: a separate media copy could not be saved]\n[${label} attached]`;
  expect(shape).toEqual([`aaa\n${sent("a")}`, "image", `bbb\n${sent("b")}`, "image", `ccc\n${sent("c")}`, "image"]);
});

test("a picture placed at the very end of the text goes there, and one placed past it goes after everything else said", async () => {
  const odd = picture("odd", { mime_type: "image/x-unknown" });
  const notes = "[odd: a separate media copy could not be saved]\n[odd not sent to the model: image/x-unknown is not a supported format]";
  const sent = "[map: a separate media copy could not be saved]\n[map attached]";
  expect((await world([picture("map", { at: 3 }), odd], { value: "see" })).shape).toEqual([`see\n${sent}`, "image", notes]);
  expect((await world([picture("map", { at: 4 }), odd], { value: "see" })).shape).toEqual([`see\n${notes}\n${sent}`, "image"]);
});

test("a picture is kept in no cache when the cache folder is blank, and a result without pictures sends none to the screen", async () => {
  const { frames, shape } = await world([picture("the lamp")], { cache: "" });
  expect(shape).toEqual(["looked\n[the lamp: a separate media copy could not be saved]\n[the lamp attached]", "image"]);
  expect(frames.filter((frame) => frame.type === "send_image")).toEqual([]);
  const plain = await world([]);
  expect(plain.frames.find((frame) => frame.type === "tool_result")).not.toHaveProperty("images");
  expect((plain.run.block as Extract<ContentBlock, { type: "tool_result" }>).content).toBe("looked");
});

test("a picture newly kept in the cache makes room by removing pictures not used for an hour once the cache is over its limit", async () => {
  const root = testTmp(`tool-media-${crypto.randomUUID()}`);
  const old = join(toolImageCacheDir(join(root, "cache"), "ada"), "old.png");
  await mkdir(join(old, ".."), { recursive: true });
  await writeFile(old, transparentPng(2, 2));
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(old, twoHoursAgo, twoHoursAgo);
  setImageCacheLimit(1);
  try {
    const { frames } = await world([picture("the lamp")], { cache: true, root });
    const kept = (frames.find((frame) => frame.type === "send_image") as { path: string }).path;
    expect([existsSync(old), existsSync(kept)]).toEqual([false, true]);
  } finally {
    setImageCacheLimit(DEFAULT_IMAGE_CACHE_BYTES);
  }
});

test("an outside tool's picture is made as small as the mcp picture settings say, unless it was asked for at its original size", async () => {
  const images = { ...defaultImagesConfig(), mcp: { ...defaultImagesConfig().mcp, max_edge: 8 } };
  const data = (await noisePng(32, 32)).toString("base64");
  expect((await world([picture("big", { data })], { images })).edges).toEqual([8]);
  expect((await world([picture("big", { data, original: true })], { images })).edges).toEqual([32]);
});
test("under an image ceiling, a picture larger than it goes first as a preview within it, as a JPEG unless the settings chose a format, then as itself, with a note between them; one within it goes once", async () => {
  const data = (await noisePng(200, 200)).toString("base64");
  const big = picture("big", { data });
  expect((await world([big])).sent).toEqual([["image/png", base64Bytes(data)]]);
  const capped = await world([big], { imageCeiling: 9_000 });
  expect(capped.sent.map(([type]) => type)).toEqual(["image/jpeg", "image/png"]);
  expect(capped.sent[0]?.[1]).toBeLessThanOrEqual(9_000);
  expect(capped.sent[1]).toEqual(["image/png", base64Bytes(data)]);
  expect(capped.shape.slice(0, 2)).toEqual(["looked\n[big: a separate media copy could not be saved]\n[big attached]", "image"]);
  expect(capped.shape[2]).toMatch(/^\[big is sent twice: first as a small preview, \d+×\d+ JPEG, then as the picture itself, 200×200 PNG\. Each picture in this result is saved to a file, and the files are named in the same order as the pictures: open the picture itself with read_file to see it in detail\.\]$/);
  expect(capped.shape.slice(3)).toEqual(["image"]);
  const png = { ...defaultImagesConfig(), mcp: { ...defaultImagesConfig().mcp, format: "png" as const } };
  const kept = await world([big], { imageCeiling: 9_000, images: png });
  expect(kept.sent.map(([type]) => type)).toEqual(["image/png", "image/png"]);
  expect(kept.sent[0]?.[1]).toBeLessThanOrEqual(9_000);
  expect((await world([big], { imageCeiling: base64Bytes(data) })).sent).toEqual([["image/png", base64Bytes(data)]]);
  expect((await world([big], { imageCeiling: base64Bytes(data) - 1 })).sent).toHaveLength(2);
  expect((await world([picture("small")], { imageCeiling: 9_000 })).shape).toEqual(["looked\n[small: a separate media copy could not be saved]\n[small attached]", "image"]);
});

test("a preview counts toward the bytes of pictures one result sends", async () => {
  const data = (await noisePng(200, 200)).toString("base64");
  const big = picture("big", { data });
  const both = base64Bytes(data) + ((await world([big], { imageCeiling: 9_000 })).sent[0]?.[1] ?? 0);
  expect((await world([big], { imageCeiling: 9_000, maxBytes: both })).sent).toHaveLength(2);
  expect((await world([big], { imageCeiling: 9_000, maxBytes: both - 1 })).sent).toEqual([]);
});

test("under an image ceiling, a picture read goes as a preview and as itself, cut from the picture read sends, and says what both are", async () => {
  const root = testTmp(`tool-media-read-${crypto.randomUUID()}`);
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, "noise.png"), await noisePng(200, 200));
  const images = { ...defaultImagesConfig(), read: { ...defaultImagesConfig().read, format: "webp" as const } };
  const ctx: ToolContext = { texts: new Texts(), userName: "eve", characterName: "ada", workspaceDir, characterDataDir: root, conversationDir: root, historyDbPath: join(root, "h.db"), configDir: root, images };
  const exec: ToolExecution = { ctx, sendDirect: () => {}, limits: { timeout_ms: 0, max_result_chars: 0 }, now: () => "2026-11-24T00:00:00Z", newMessageId: () => "m_1" };
  const run = await withResultCeiling(9_000, () => runToolUse({ id: "t1", name: "read", input: { file_path: "noise.png" } }, exec), "bytes", { imageBytes: 9_000 });
  const content = (run.block as Extract<ContentBlock, { type: "tool_result" }>).content as ContentBlock[];
  expect(content.map((block) => block.type === "image" ? block.source.media_type : block.type)).toEqual(["text", "image/webp", "text", "image/webp"]);
  expect(run.output).toContain(`[${join(workspaceDir, "noise.png")} is sent twice: first as a small preview, `);
  expect(run.output).toContain(", then as the picture itself, 200×200 WebP.");
});

async function readUnder(files: Record<string, Buffer>, input: Record<string, unknown>, options: { media?: boolean; maxBytes?: number; texts?: Texts; blockFolder?: boolean } = {}) {
  const root = testTmp(`tool-media-file-${crypto.randomUUID()}`);
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(workspaceDir, name), bytes);
  if (options.blockFolder === true) await writeFile(join(root, "brain"), "not a folder");
  const folder = join(root, "brain", "shore");
  const ctx: ToolContext = { texts: options.texts ?? new Texts(), userName: "eve", characterName: "ada", workspaceDir, characterDataDir: root, conversationDir: root, historyDbPath: join(root, "h.db"), configDir: root };
  const exec: ToolExecution = { ctx, sendDirect: () => {}, limits: { timeout_ms: 0, max_result_chars: 0 }, now: () => "2026-12-08T00:00:00Z", newMessageId: () => "m_1" };
  const go = () => runToolUse({ id: "t1", name: "read", input }, exec);
  const run = options.media === false ? await go() : await withResultCeiling(9_000, go, "bytes", { imageBytes: 9_000, media: { folder, maxBytes: options.maxBytes ?? 1_000 } });
  return { run, folder, workspaceDir };
}

const SONG = Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0]), Buffer.alloc(58, 7)]);

test("where the model opens files itself, a sound file read is saved in that folder under its contents' hash, and the result names the copy to hear with read_file", async () => {
  const { run, folder, workspaceDir } = await readUnder({ "song.mp3": SONG }, { file_path: "song.mp3" });
  const copy = join(folder, sha256Hex(SONG).slice(0, 16), "song.mp3");
  expect(Buffer.from(await Bun.file(copy).bytes()).equals(SONG)).toBe(true);
  expect(run.output).toBe(`${join(workspaceDir, "song.mp3")}: audio/mpeg, 64 bytes\n[${join(workspaceDir, "song.mp3")} is saved as ${copy}: open that file with read_file to hear it]`);
  expect(run.isError).toBe(false);
  expect(run.block).toEqual({ type: "tool_result", tool_use_id: "t1", content: run.output, is_error: false });
});

test("the folder's size limit reaches read, and without such a folder a sound file is refused as sound", async () => {
  expect((await readUnder({ "song.mp3": SONG }, { file_path: "song.mp3" }, { maxBytes: 63 })).run.output).toMatch(/song\.mp3: audio\/mpeg, 64 bytes, over the 63 bytes read_file can open; /);
  const { run } = await readUnder({ "song.mp3": SONG }, { file_path: "song.mp3" }, { media: false });
  expect(run.output).toMatch(/song\.mp3: audio\/mpeg, 64 bytes; sound files are not supported, because this model can't hear them through Shore$/);
  expect(run.isError).toBe(true);
});

test("a video read there comes as its first frame, with a note naming the copy to watch whole", async () => {
  const clip = Buffer.from(SQUARE_WEBM_16X16_ONE_SECOND, "base64");
  const frame = spyOn(video, "firstVideoFrame").mockResolvedValue(transparentPng(16, 16));
  try {
    const { run, folder, workspaceDir } = await readUnder({ "clip.webm": clip }, { file_path: "clip.webm" });
    const copy = join(folder, sha256Hex(clip).slice(0, 16), "clip.webm");
    const content = (run.block as Extract<ContentBlock, { type: "tool_result" }>).content as ContentBlock[];
    expect(content.map((block) => block.type)).toEqual(["text", "image"]);
    expect(run.output).toContain(`[${join(workspaceDir, "clip.webm")} is saved as ${copy}: open that file with read_file to watch it whole]`);
    expect(Buffer.from(await Bun.file(copy).bytes()).equals(clip)).toBe(true);
  } finally {
    frame.mockRestore();
  }
});

test("a copy that can't be saved is said not to have been sent and makes the result an error, and a note left out by the texts is left out", async () => {
  const blocked = await readUnder({ "song.mp3": SONG }, { file_path: "song.mp3" }, { blockFolder: true });
  expect(blocked.run.output).toStartWith(`${join(blocked.workspaceDir, "song.mp3")}: audio/mpeg, 64 bytes\n[${join(blocked.workspaceDir, "song.mp3")} not sent to the model: ENOTDIR`);
  expect(blocked.run.isError).toBe(true);
  const quiet = await readUnder({ "song.mp3": SONG }, { file_path: "song.mp3" }, { texts: Texts.from({ tool_media_file: null }) });
  expect(quiet.run.output).toBe(`${join(quiet.workspaceDir, "song.mp3")}: audio/mpeg, 64 bytes`);
  expect(existsSync(join(quiet.folder, sha256Hex(SONG).slice(0, 16), "song.mp3"))).toBe(true);
});
