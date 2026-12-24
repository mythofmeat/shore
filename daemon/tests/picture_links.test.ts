import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findLinkedPicture } from "../src/engine/linked_pictures.ts";
import type { Message as StoredMessage } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { ContentBlock, Message } from "../src/protocol/types.ts";
import { displayCopyPath } from "../src/storage/sent_pictures.ts";
import { linkedAvatars, withPictureLinks } from "../src/web/picture_links.ts";
import { sizedImage } from "./support/sized_image.ts";

const png = await sizedImage(8, 8);
const other = await sizedImage(9, 9);
const jpg = await sizedImage(8, 8, (image) => image.jpeg());
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const inline = (bytes: Uint8Array, mediaType = "image/png") => ({ type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data: b64(bytes) } });
const viewing = () => ({ character: "ada", thread: "soup" });
const nowhere = () => ({ character: null, thread: null });
const urlOf = (bytes: Uint8Array, extension = "png", place = "ada/soup"): string => `/api/threads/${place}/pictures/${sha(bytes)}.${extension}`;
const linkTo = (bytes: Uint8Array, extension = "png", mediaType = "image/png", place?: string) => ({ type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data: "", url: urlOf(bytes, extension, place) } });

const message = (extra: Partial<Message> = {}): Message => ({ msg_id: "m_1", role: "assistant", content: "", images: [], content_blocks: [], timestamp: "2026-12-24T00:00:00Z", ...extra });
const stored = (extra: Partial<StoredMessage> = {}): StoredMessage => ({ msg_id: "m_1", role: "assistant", content: "", images: [], content_blocks: [], timestamp: "2026-12-24T00:00:00Z", ...extra });
const history = (messages: Message[], extra: Partial<Extract<ServerMessage, { type: "history" }>> = {}): ServerMessage => ({ type: "history", messages, config: {}, revision: 1, selected_character: "ada", selected_thread: "soup", ...extra });

describe("what a browser is sent in place of pictures", () => {
  const signed: ContentBlock[] = [
    { type: "thinking", thinking: "hm", signature: "s".repeat(50) },
    { type: "redacted_thinking", data: "secret" },
    { type: "tool_use", id: "t_1", name: "read", input: { path: "a.png" }, thought_signature: "sig" },
    { type: "tool_result", tool_use_id: "t_1", content: [{ type: "text", text: "here" }, inline(png)], is_error: false },
    { type: "tool_result", tool_use_id: "t_2", content: "plain" },
    inline(jpg, "image/jpeg"),
    { type: "text", text: "done" },
  ];
  const light: ContentBlock[] = [
    { type: "thinking", thinking: "hm" },
    { type: "redacted_thinking", data: "" },
    { type: "tool_use", id: "t_1", name: "read", input: { path: "a.png" } },
    { type: "tool_result", tool_use_id: "t_1", content: [{ type: "text", text: "here" }, linkTo(png)], is_error: false },
    { type: "tool_result", tool_use_id: "t_2", content: "plain" },
    linkTo(jpg, "jpg", "image/jpeg"),
    { type: "text", text: "done" },
  ];

  test("a conversation has links for its pictures, in every version of a reply, and no signatures", () => {
    const attached = [{ path: "/a.png", name: "a.png", data: b64(png) }, { path: "/gone.png" }, { path: "/x.bin", data: b64(Buffer.from("not a picture")) }];
    const linked = [{ path: "/a.png", name: "a.png", url: urlOf(png) }, { path: "/gone.png" }, { path: "/x.bin", data: b64(Buffer.from("not a picture")) }];
    const alternative = { content: "", timestamp: "", images: attached, content_blocks: signed };
    const sent = withPictureLinks(history([message({ content_blocks: signed, images: attached, alternatives: [alternative] })]), nowhere);
    expect(sent).toEqual(history([message({ content_blocks: light, images: linked, alternatives: [{ ...alternative, images: linked, content_blocks: light }] })]));
  });

  test("a picture of a kind no browser is shown stays as it was", () => {
    const odd = history([message({ content_blocks: [inline(png, "image/tiff")] })]);
    expect(withPictureLinks(odd, nowhere)).toEqual(odd);
  });

  test("links name the character and thread the messages are from, and main when no thread is given", () => {
    const place = (extra: Partial<Extract<ServerMessage, { type: "history" }>>) => withPictureLinks(history([message({ content_blocks: [inline(png)] })], extra), viewing);
    expect(place({ selected_character: "ada b", selected_thread: "a/b" })).toMatchObject({ messages: [{ content_blocks: [linkTo(png, "png", "image/png", "ada%20b/a%2Fb")] }] });
    expect(place({ selected_thread: null })).toMatchObject({ messages: [{ content_blocks: [linkTo(png, "png", "image/png", "ada/main")] }] });
    const unplaced = history([message({ content_blocks: [inline(png)] })], { selected_character: null });
    expect(withPictureLinks(unplaced, viewing)).toBe(unplaced);
  });

  test("the same broadcast is worked out once for every browser", () => {
    const broadcast = history([message({ content_blocks: [inline(png)] })]);
    expect(withPictureLinks(broadcast, viewing)).toBe(withPictureLinks(broadcast, nowhere));
  });

  test("a new message keeps its attached pictures, named by what they hold, and links the rest", () => {
    const arrived: ServerMessage = { type: "new_message", revision: 2, character: "ada", thread: "soup", ...message({ content_blocks: signed, images: [{ path: "/a.png", data: b64(png) }, { path: "/b.png" }], alternatives: [{ content: "", timestamp: "", images: [], content_blocks: signed }] }) };
    expect(withPictureLinks(arrived, nowhere)).toEqual({ ...arrived, content_blocks: light, images: [{ path: "/a.png", data: b64(png), digest: sha(png) }, { path: "/b.png" }], alternatives: [{ content: "", timestamp: "", images: [], content_blocks: light }] });
    const plain: ServerMessage = { type: "new_message", revision: 2, character: "ada", thread: "soup", ...message() };
    expect(withPictureLinks(plain, nowhere)).toEqual(plain);
    const { character: _character, ...unplaced } = arrived;
    expect(withPictureLinks(unplaced, viewing)).toBe(unplaced);
  });

  test("pictures arriving while a reply is written keep their bytes and are named by what they hold", () => {
    const result: ServerMessage = { type: "tool_result", rid: "r_1", tool_id: "t_1", tool_name: "read", output: "", is_error: false, images: [{ path: "/a.png", data: b64(png) }, { path: "/b.png" }] };
    expect(withPictureLinks(result, nowhere)).toEqual({ ...result, images: [{ path: "/a.png", data: b64(png), digest: sha(png) }, { path: "/b.png" }] });
    const { images: _images, ...without } = result;
    expect(withPictureLinks(without, nowhere)).toBe(without);
    const image: ServerMessage = { type: "send_image", rid: "r_1", path: "/a.png", data: b64(png) };
    expect(withPictureLinks(image, nowhere)).toEqual({ ...image, digest: sha(png) });
    const chunk: ServerMessage = { type: "stream_chunk", text: "x", content_type: "text" };
    expect(withPictureLinks(chunk, nowhere)).toBe(chunk);
  });

  test("pages of history, one message and its versions are linked to the thread being viewed", () => {
    const output = (name: string, data: unknown): ServerMessage => ({ type: "command_output", rid: "r_1", name, data });
    const given = message({ content_blocks: [inline(png)] });
    const linked = message({ content_blocks: [linkTo(png)] });
    const versions = (images: unknown) => ({ ref: "m_1", alt_index: 0, position: 1, alt_count: 1, alternatives: [{ index: 0, position: 1, active: true, content: "", timestamp: "", images }] });
    for (const [name, before, after] of [
      ["history_page", { messages: [given], cursor: 0 }, { messages: [linked], cursor: 0 }],
      ["get", given, linked],
      ["list_alternatives", versions([{ path: "/a.png", data: b64(png) }]), versions([{ path: "/a.png", url: urlOf(png) }])],
      ["status", { messages: [given] }, { messages: [given] }],
    ] as const) {
      expect(withPictureLinks(output(name, before), viewing), name).toEqual(output(name, after));
      expect(withPictureLinks(output(name, before), nowhere), `${name}, viewing nothing`).toEqual(output(name, before));
    }
  });

  test("avatars are links wherever characters are listed", () => {
    const characters = [{ name: "ada b", avatar: { mime_type: "image/png", data: b64(png) } }, { name: "bo" }, { name: "cy", avatar: null }];
    const linked = [{ name: "ada b", avatar: { mime_type: "image/png", data: "", url: `/api/avatars/ada%20b/${sha(png)}` } }, { name: "bo" }, { name: "cy", avatar: null }];
    expect(linkedAvatars(characters)).toEqual(linked);
    expect(withPictureLinks({ type: "hello", v: 1, server_name: "shore-daemon", characters }, nowhere)).toMatchObject({ characters: linked });
    expect(withPictureLinks({ type: "command_output", name: "list_characters", data: { characters } }, nowhere)).toMatchObject({ data: { characters: linked } });
  });
});

describe("finding the picture behind a link", () => {
  test("looks in the open conversation, then the pictures kept from compacted ones", async () => {
    const root = await mkdtemp(join(tmpdir(), "shore-links-"));
    const blobs = join(root, "blobs");
    await mkdir(blobs);
    const attached = join(root, "attached.png");
    const replaced = join(root, "replaced.png");
    const [first, second, third, fourth] = await Promise.all([10, 11, 12, 13].map((size) => sizedImage(size, size))) as [Buffer, Buffer, Buffer, Buffer];
    await writeFile(attached, first);
    await writeFile(replaced, second);
    await writeFile(join(blobs, `${sha(third)}.png`), third);
    await writeFile(join(root, "shore.db"), "not a picture");
    const messages = [
      stored({ content_blocks: [{ type: "text", text: "x" }, { type: "tool_result", tool_use_id: "t_1", content: "plain" }, { type: "tool_result", tool_use_id: "t_2", content: [{ type: "text", text: "y" }] }] }),
      stored({ images: [{ path: "" }, { path: join(root, "gone.png") }, { path: replaced, sha256: sha(fourth) }, { path: attached }] }),
      stored({ content_blocks: [{ type: "tool_result", tool_use_id: "t_3", content: [inline(png)] }], alternatives: [{ content: "", timestamp: "", images: [], content_blocks: [inline(other)] }] }),
    ];
    const find = (bytes: Uint8Array, extension = "png") => findLinkedPicture(messages, blobs, `${sha(bytes)}.${extension}`);
    for (const bytes of [png, other, first, third]) expect(find(bytes)?.equals(bytes)).toBe(true);
    expect(find(png)?.equals(png), "a second look").toBe(true);
    expect(find(second), "a file replaced since it was attached").toBeUndefined();
    expect(find(fourth)).toBeUndefined();
    expect(findLinkedPicture(messages, blobs, "../shore.db")).toBeUndefined();
    expect(findLinkedPicture([stored({ images: [{ path: attached, file: true }] })], blobs, `${sha(first)}.png`), "an attached file is not a picture").toBeUndefined();
  });

  test("a sent picture is the copy it is shown as, and a video has none", async () => {
    const root = await mkdtemp(join(tmpdir(), "shore-links-"));
    const sent = join(root, "sent");
    await mkdir(join(sent, "display"), { recursive: true });
    const picture = join(sent, `${"a".repeat(64)}.png`);
    const video = join(sent, `${"b".repeat(64)}.mp4`);
    await writeFile(picture, png);
    await writeFile(displayCopyPath(picture), other);
    await writeFile(video, jpg);
    const messages = [stored({ images: [{ path: video }, { path: picture }] })];
    expect(findLinkedPicture(messages, root, `${sha(other)}.webp`)?.equals(other)).toBe(true);
    expect(findLinkedPicture(messages, root, `${sha(png)}.png`)).toBeUndefined();
    expect(findLinkedPicture(messages, root, `${sha(jpg)}.jpg`)).toBeUndefined();
  });
});
