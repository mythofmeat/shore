import { afterEach, expect, test } from "bun:test";

import type { ImageRef } from "../../src/protocol/ImageRef.ts";
import type { Message } from "../../src/protocol/Message.ts";
import type { SegmentSummary } from "../../src/protocol/SegmentSummary.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };
const AT = "2026-11-30T10:00:00.000Z";
const PNG = "iVBORw0KGgo=";
const JPEG = "/9j/4AAQ";
let revision = Date.now();

const message = (id: string, images: ImageRef[], content_blocks: Message["content_blocks"] = []): Message => ({ msg_id: id, role: "assistant", content: "", content_blocks, images, timestamp: AT });
const segment = (index: number, label: string | null = null): SegmentSummary => ({ index, first_message_at: AT, last_message_at: AT, compacted_at: AT, turn_count: 2, excluded: false, label, note: null, memory_before: null, memory_after: null });
const CONTEXT = [
  message("m_1", [{ path: "dot.png", data: PNG, caption: "A dot" }]),
  message("m_2", [{ path: "clip.mp4", embed: "clip.mp4", data: null, caption: "A clip" }, { path: "lost.png", embed: "lost.png", data: null, caption: "Lost" }]),
  message("m_3", [{ path: "walk.webm", embed: "walk.webm", data: PNG, caption: "A walk" }], [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPEG } }]),
];

async function history(messages: Message[]): Promise<void> {
  revision += 1;
  await acting(async () => { app.socket().receive({ type: "history", messages, config: {}, revision, selected_character: "ada", selected_thread: "story" }); await Bun.sleep(5); });
}

afterEach(async () => {
  app.state().workspace.closeSegment();
  await history([]);
});

async function gallery() {
  let closed = 0;
  const { GalleryDialog } = await import("../../src/browser/chat/gallery.tsx");
  const view = await mount(<GalleryDialog close={() => { closed += 1; }} />);
  await settle();
  return {
    ...view,
    closed: () => closed,
    title: () => view.host.querySelector("dialog h2")?.textContent,
    thumbs: () => [...view.host.querySelectorAll(".image-thumb")].map((thumb) => {
      const shown = thumb.querySelector("img, video");
      return [thumb.getAttribute("aria-label"), shown?.tagName.toLowerCase(), shown?.getAttribute("src")];
    }),
    note: () => view.host.querySelector("p.form-text")?.textContent ?? null,
    earlier: () => {
      const actions = view.host.querySelector(".form-actions");
      return actions === null ? null : actions.querySelector("[role=status]")?.getAttribute("aria-label") ?? actions.querySelector("button")?.textContent;
    },
    large: () => {
      const video = view.host.querySelector("video.lightbox-image");
      const picture = view.host.querySelector("img.lightbox-image");
      return video === null ? ["picture", picture?.getAttribute("src"), picture?.getAttribute("alt")] : ["video", video.getAttribute("src"), video.getAttribute("poster")];
    },
    footer: () => {
      const link = view.host.querySelector(".dialog-footer a");
      return [button(view.host, "Previous").disabled, button(view.host, "Next").disabled, link?.getAttribute("href"), link?.getAttribute("download")];
    },
  };
}

test("the images dialog shows each picture and video in the current context, and leaves out a picture it has nothing to show for", async () => {
  await history(CONTEXT);
  const view = await gallery();
  expect([view.title(), view.earlier()]).toEqual(["Images in the current context", null]);
  expect(view.thumbs()).toEqual([
    ["Open A dot", "img", `data:image/png;base64,${PNG}`],
    ["Open A clip", "video", "/api/pictures/clip.mp4"],
    ["Open A walk", "img", `data:image/png;base64,${PNG}`],
    ["Open Inline image", "img", `data:image/jpeg;base64,${JPEG}`],
  ]);
  await view.unmount();
  await history([]);
  const none = await gallery();
  expect([none.thumbs(), none.note()]).toEqual([[], "No images in the current context."]);
});

test("an image opens large with a way to download it, Previous and Next step through the rest, and Close goes back to all of them before closing the dialog", async () => {
  await history(CONTEXT);
  const view = await gallery();
  await click(button(view.host, "Open A dot"));
  expect([view.title(), view.large(), view.footer()]).toEqual(["A dot", ["picture", `data:image/png;base64,${PNG}`, "A dot"], [true, false, `data:image/png;base64,${PNG}`, "A dot.png"]]);
  await click(button(view.host, "Next"));
  expect([view.title(), view.large(), view.footer()]).toEqual(["A clip", ["video", "/api/pictures/clip.mp4", null], [false, false, "/api/pictures/clip.mp4", "A clip.mp4"]]);
  await click(button(view.host, "Next"));
  expect([view.title(), view.large()]).toEqual(["A walk", ["video", "/api/pictures/walk.webm", `data:image/png;base64,${PNG}`]]);
  await click(button(view.host, "Next"));
  expect([view.title(), view.footer()[1]]).toEqual(["Inline image", true]);
  await click(button(view.host, "Previous"));
  await click(button(view.host, "Previous"));
  expect(view.title()).toBe("A clip");
  await click(button(view.host, "All images"));
  expect([view.title(), view.thumbs().length]).toEqual(["Images in the current context", 4]);
  await click(button(view.host, "Open A walk"));
  await click(button(view.host, "Close"));
  expect([view.title(), view.closed()]).toEqual(["Images in the current context", 0]);
  await click(button(view.host, "Close"));
  expect(view.closed()).toBe(1);
});

test("in an archived segment the dialog shows only the segment's images, and loads earlier ones a page at a time", async () => {
  await history(CONTEXT);
  const pages: Record<string, { messages: Message[]; more: boolean }> = {
    first: { messages: [message("s_3", [{ path: "late.png", data: PNG, caption: "Late" }])], more: true },
    7: { messages: [message("s_2", [{ path: "middle.png", data: PNG, caption: "Middle" }])], more: true },
    6: { messages: [message("s_1", [{ path: "early.png", data: PNG, caption: "Early" }])], more: false },
  };
  let holding = false;
  let release = () => {};
  app.answer((request) => {
    if (request["name"] !== "history_page") return undefined;
    const before = (request["args"] as { before?: number }).before;
    const page = pages[String(before ?? "first")];
    if (page === undefined) return undefined;
    const data = { messages: page.messages, cursor: 0, next_before: (before ?? 8) - 1, has_more_before: page.more, total_turns: 9, segment: segment(3, "The lamp"), previous_segment: null, next_segment: null };
    if (!holding) return data;
    release = () => { app.socket().receive({ type: "command_output", rid: request["rid"], name: "history_page", data }); app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" }); };
    return HOLD;
  });
  await acting(async () => { await app.state().workspace.openSegment(3); });
  const view = await gallery();
  expect([view.title(), view.thumbs().map(([label]) => label), view.earlier()]).toEqual(["Images in Segment 3 · The lamp", ["Open Late"], "Load images from earlier in this segment"]);
  holding = true;
  await click(button(view.host, "Load images from earlier in this segment"));
  expect(view.earlier()).toBe("Loading earlier messages");
  holding = false;
  await acting(async () => { release(); await Bun.sleep(5); });
  expect([view.thumbs().map(([label]) => label), view.earlier()]).toEqual([["Open Middle", "Open Late"], "Load images from earlier in this segment"]);
  await click(button(view.host, "Load images from earlier in this segment"));
  await settle();
  expect([view.thumbs().map(([label]) => label), view.earlier()]).toEqual([["Open Early", "Open Middle", "Open Late"], null]);
  await view.unmount();

  pages["first"] = { messages: [message("s_9", [])], more: false };
  await acting(async () => { await app.state().workspace.openSegment(4); });
  const bare = await gallery();
  expect([bare.title(), bare.note()]).toEqual(["Images in Segment 3 · The lamp", "No images in the loaded part of this segment."]);
});
