import { expect, test } from "bun:test";

import type { SegmentSummary } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { Attachment } from "../../src/browser/request_forms.ts";
import { HOLD, useApp } from "./app.ts";
import { daemonRequests, FakeSocket, FakeUpload, HELLO, replace } from "./daemon.ts";
import { acting, button, click, mount } from "./dom.ts";
import { iconsIn } from "./icons.tsx";
import { required } from "../../src/util/required.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
let revision = Date.now();
const AT = "2026-11-12T10:00:00.000Z";
const message = (id: string, role: Message["role"] = "assistant", extra: Partial<Message> = {}): Message => ({ msg_id: id, role, content: `said ${id}`, content_blocks: [{ type: "text", text: `said ${id}` }], images: [], timestamp: AT, ...extra });
const talk = (count: number): Message[] => Array.from({ length: count }, (_, index) => message(`m_${String(index + 1)}`, index % 2 === 0 ? "user" : "assistant"));
const META = { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 10, ttft_ms: 5 } };
const segment = (index: number, label: string | null = null): SegmentSummary => ({ index, first_message_at: AT, last_message_at: AT, compacted_at: AT, turn_count: 2, excluded: false, label, note: null, memory_before: null, memory_after: null, handover: null });

async function history(messages: Message[]): Promise<void> {
  revision += 1;
  await acting(() => { app.socket().receive({ type: "history", messages, config: {}, revision, selected_character: "ada", selected_thread: "story" }); });
}

const frame = async (sent: Record<string, unknown>) => { await acting(() => { app.socket().receive(sent); }); };

interface Page { messages: Message[]; segment: SegmentSummary; previous?: SegmentSummary | null | "fail"; next?: SegmentSummary | null; more?: boolean }

function pages(byBefore: Record<string, Page>, hold = false): { asked: unknown[]; release: () => void } {
  const asked: unknown[] = [];
  let waiting: (() => void) | undefined;
  app.answer((request) => {
    if (request["name"] !== "history_page") return undefined;
    const args = request["args"] as { before?: number };
    asked.push(args);
    const page = byBefore[String(args.before ?? "first")];
    if (page === undefined) return undefined;
    if (page.messages.length === 0 && page.more === undefined && page.previous === "fail") throw new Error("the archive is busy");
    const data = { messages: page.messages, cursor: 0, next_before: 7, has_more_before: page.more ?? false, total_turns: 9, handover: null, segment: page.segment, previous_segment: page.previous === "fail" ? null : page.previous ?? null, next_segment: page.next ?? null };
    if (!hold || args.before === undefined) return data;
    waiting = () => { app.socket().receive({ type: "command_output", rid: request["rid"], name: "history_page", data }); app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" }); };
    return undefined;
  });
  return { asked, release: () => { waiting?.(); } };
}

async function transcript(extra: { readOnly?: boolean } = {}) {
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const view = await mount(<Transcript character="ada" mobile={false} readOnly={extra.readOnly ?? false} />);
  await settle();
  const log = () => view.host.querySelector<HTMLElement>(".transcript");
  return {
    ...view,
    log,
    ids: () => [...view.host.querySelectorAll("article.message[data-msg-id]")].map((row) => row.getAttribute("data-msg-id")),
    last: () => [...view.host.querySelectorAll("article.message.last")].map((row) => row.getAttribute("data-msg-id")),
    regenerate: () => view.host.querySelector<HTMLButtonElement>("article.message.last [aria-label='Another take…']"),
  };
}

function measure(node: HTMLElement | null, size: { height: number; client: number; top: number }) {
  if (node === null) throw new Error("no scroller");
  const scrolled: unknown[] = [];
  Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => size.height });
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => size.client });
  Object.defineProperty(node, "scrollTop", { configurable: true, get: () => size.top, set: (value: number) => { size.top = value; } });
  Object.defineProperty(node, "scrollTo", { configurable: true, value: (options: unknown) => { scrolled.push(options); } });
  return {
    size, scrolled,
    scroll: async (top: number) => { size.top = top; await acting(() => { node.dispatchEvent(new Event("scroll", { bubbles: true })); }); await settle(); },
  };
}

test("an empty thread says so, and anything in it, a reply on its way included, takes the place of that", async () => {
  const empty = await transcript();
  expect([empty.host.querySelector(".empty-title")?.textContent, empty.host.querySelector(".empty-text")?.textContent, empty.log()?.getAttribute("aria-label"), empty.log()?.getAttribute("tabindex")]).toEqual(["ada", "No messages in this thread yet.", "Thread with ada", "-1"]);
  await history([message("m_1", "user")]);
  expect([present(empty.host.querySelector(".empty")), empty.ids()]).toEqual([false, ["m_1"]]);
  await history([]);
  const { conversation } = app.state();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  await settle();
  expect([present(empty.host.querySelector(".empty")), empty.host.querySelectorAll(".typing").length], "the reply being waited for").toEqual([false, 1]);
});

function sending(rid: string, text: string, files: Attachment[] = []): void {
  const { conversation, workspace } = app.state();
  app.restores.push(() => { conversation.hide(rid); });
  conversation.show(rid, text, files, workspace.getSnapshot().messages.at(-1)?.msg_id);
  void conversation.submit("message", { text, stream: true }, { rid, files }).catch(() => undefined);
}

test("a message stands in the thread from the moment it is sent, under the day it was sent, until the saved one takes its place", async () => {
  const view = await transcript();
  const { conversation } = app.state();
  const texts = () => [...view.host.querySelectorAll("article.message.user")].map((row) => [row.querySelector(".prose")?.textContent, row.getAttribute("aria-busy")]);
  await history([message("m_1", "user", { content: "Again", content_blocks: [{ type: "text", text: "Again" }] }), message("m_2")]);
  app.restores.push(() => { conversation.hide("s_1"); });
  await acting(() => { conversation.show("s_1", "Again", [], "m_2"); });
  expect(texts(), "the same words said before are not it").toEqual([["Again", null], ["Again", "true"]]);
  const row = view.host.querySelector("article.message.user[aria-busy]");
  expect([row?.querySelector(".responding") === null, present(row?.querySelector("time")), [...view.host.querySelectorAll(".divider")].at(-1)?.textContent, view.host.querySelectorAll(".typing").length]).toEqual([true, true, "Today", 0]);
  await acting(() => { app.state().display.change("timestamps", "off"); });
  expect(present(view.host.querySelector("article.message.user[aria-busy] time")), "it says no time either once times are turned off").toBe(false);
  await acting(() => { app.state().display.change("timestamps", "on"); });
  await acting(() => { sending("s_1", "Again"); });
  expect([texts().length, view.host.querySelectorAll(".typing").length], "and once it has gone, the reply is waited for under it").toEqual([2, 1]);
  const saved = message("m_3", "user", { content: "Again", content_blocks: [{ type: "text", text: "Again" }], timestamp: new Date().toISOString() });
  await history([message("m_1", "user", { content: "Again", content_blocks: [{ type: "text", text: "Again" }] }), message("m_2"), saved]);
  expect(texts(), "never both").toEqual([["Again", null], ["Again", null]]);
  await frame({ type: "request_accepted", rid: "s_1" });
  expect([texts().length, conversation.outgoing({ character: "ada", thread: "story" })]).toEqual([2, undefined]);
});

test("a message with files stands in the thread while they upload, as it will look once sent, saying how much has gone", async () => {
  FakeUpload.held = true;
  const shownFiles = new Map<string, Blob>();
  replace(app.restores, URL, "createObjectURL", (blob: Blob) => { const url = `blob:${String(shownFiles.size + 1)}`; shownFiles.set(url, blob); return url; });
  replace(app.restores, URL, "revokeObjectURL", (url: string) => { shownFiles.delete(url); });
  const view = await transcript();
  const files = ["a.png", "notes\\2.txt", "b.webp"].map((filename) => ({ filename, mime_type: filename === "notes\\2.txt" ? "text/plain" : `image/${filename.slice(2)}`, file: new Blob(["x".repeat(20)]) }));
  const { workspace } = app.state();
  const row = () => view.host.querySelector<HTMLElement>("article.message.user[aria-busy]");
  const names = () => [...row()?.querySelectorAll(".attached-files > .picture-name:not(.attached-file)") ?? []].map((name) => name.textContent);
  const looks = () => [row()?.querySelector(".responding")?.textContent, [...row()?.querySelectorAll(".images .image-thumb img") ?? []].map((image) => [image.getAttribute("alt"), shownFiles.get(image.getAttribute("src") ?? "") === files.find(({ filename }) => filename === image.getAttribute("alt"))?.file]), [...row()?.querySelectorAll(".attached-files .attached-file") ?? []].map((file) => file.textContent)];
  await acting(() => { sending("s_1", "Look at **this**", files); });
  await settle();
  const rid = app.socket().sent.at(-1)?.["rid"];
  expect([present(view.host.querySelector(".empty")), present(view.host.querySelector(".typing"))], "neither an empty thread nor waiting for a reply").toEqual([false, false]);
  expect([row()?.getAttribute("aria-label"), row()?.getAttribute("data-role"), row()?.querySelector(".message-name")?.textContent, row()?.querySelector(".prose strong")?.textContent, row()?.querySelector<HTMLElement>(".avatar")?.style.width]).toEqual(["You, uploading", "user", "You", "this", "36px"]);
  expect([looks(), names()]).toEqual([["uploading… 0%", [["a.png", true], ["b.webp", true]], ["notes\\2.txt"]], []]);
  await acting(() => { FakeUpload.started[0]?.sent(15); });
  expect(row()?.querySelector(".responding")?.textContent).toBe("uploading… 25%");

  await history([message("m_1", "user"), message("m_2")]);
  expect([view.last(), [...view.host.querySelectorAll("article.message")].indexOf(row() as HTMLElement)], "it is the newest, so the reply before it can't be taken again").toEqual([[], 2]);
  await showing("images", "off");
  expect([looks(), names(), await iconsIn(required(row()?.querySelector(".attached-files")))], "pictures are named as in any message").toEqual([["uploading… 25%", [], ["notes\\2.txt"]], ["a.png", "b.webp"], ["image 14", "image 14"]]);
  expect(shownFiles.size, "and let go of").toBe(0);
  await acting(() => { workspace.closeSegment(); });

  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const phone = await mount(<Transcript character="ada" mobile readOnly={false} />);
  expect(phone.host.querySelector<HTMLElement>("article.message.user[aria-busy] .avatar")?.style.width).toBe("32px");
  await phone.unmount();
  await frame({ type: "request_accepted", rid });
  expect([present(row()), view.host.querySelectorAll(".typing").length], "then the reply is what is waited for").toEqual([false, 1]);
});

test("a message with only words or only a file shows no empty row for the rest, and an older segment doesn't show one on its way", async () => {
  FakeUpload.held = true;
  pages({ first: { messages: [message("old_1", "user")], segment: segment(1, "Spring") } });
  const view = await transcript();
  const { workspace } = app.state();
  await acting(() => { sending("s_1", "", [{ filename: "a.txt", mime_type: "", file: new Blob(["a"]) }]); });
  await settle();
  const row = () => view.host.querySelector("article.message.user[aria-busy]");
  expect([row()?.querySelectorAll(".images").length, row()?.querySelectorAll(".attached-files").length, row()?.getAttribute("aria-label")]).toEqual([0, 1, "You, uploading"]);
  await acting(() => workspace.openSegment(1));
  await settle();
  expect([view.ids(), present(row())]).toEqual([["old_1"], false]);
  await acting(() => { workspace.closeSegment(); });
  expect(present(row())).toBe(true);
  await frame({ type: "request_finished", rid: app.sent(0).findLast((request) => request["type"] === "message")?.["rid"], outcome: "failed", error: { code: "internal_error", message: "no" } });
  await settle();
  expect(present(row()), "gone with the message").toBe(false);
  await acting(() => { sending("s_2", "", [{ filename: "a.png", mime_type: "image/png", file: new Blob(["a"]) }]); });
  await settle();
  expect([row()?.querySelectorAll(".images").length, row()?.querySelectorAll(".attached-files").length]).toEqual([1, 0]);
});

test("the end stays in view when a message with files joins the thread and as its pictures load, unless the user has scrolled up", async () => {
  FakeUpload.held = true;
  const view = await transcript();
  await history(talk(4));
  const box = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await box.scroll(600);
  box.size.height = 1200;
  await acting(() => { sending("s_1", "Look", [{ filename: "a.png", mime_type: "image/png", file: new Blob(["a"]) }]); });
  await settle();
  expect(box.size.top).toBe(1200);
  const loaded = async (height: number) => { box.size.height = height; await acting(() => { view.host.querySelector(".image-thumb img")?.dispatchEvent(new Event("load")); }); };
  await loaded(1400);
  expect(box.size.top).toBe(1400);
  await box.scroll(300);
  await loaded(1500);
  expect(box.size.top, "reading further up").toBe(300);
});

test("the newest reply is the last one, and the user's newest message is the one an edit-last opens", async () => {
  const view = await transcript();
  await history([message("m_1", "user"), message("m_2"), message("m_3", "user"), message("m_4")]);
  expect([view.ids(), view.last()]).toEqual([["m_1", "m_2", "m_3", "m_4"], ["m_4"]]);
  await acting(() => { dispatchEvent(new Event("shore:edit-last")); });
  expect(view.host.querySelector("article.message.active")?.getAttribute("data-msg-id")).toBe("m_3");
});

function heldTimers() {
  const real = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const held = new Map<number, () => void>();
  let next = -1;
  replace(app.restores, globalThis, "setTimeout", (callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== undefined && delay !== 0) return real(callback, delay, ...rest);
    next -= 1;
    held.set(next, callback);
    return next;
  });
  replace(app.restores, globalThis, "clearTimeout", (id: number) => { if (!held.delete(id)) realClear(id); });
  return {
    held: () => held.size,
    run: async () => { const due = [...held.values()]; held.clear(); await acting(() => { for (const callback of due) callback(); }); },
  };
}

test("a long thread shows its newest rows first and fills in the rest a page at a time", async () => {
  await history(talk(60));
  const timers = heldTimers();
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const view = await mount(<Transcript character="ada" mobile={false} readOnly={false} />);
  const count = () => view.host.querySelectorAll("article.message[data-msg-id]").length;
  expect(count()).toBe(24);
  await history(talk(62));
  expect([count(), timers.held()], "a new message before the next page doesn't bring two pages").toEqual([24, 1]);
  await timers.run();
  expect(count()).toBe(56);
  await timers.run();
  expect([count(), timers.held()]).toEqual([62, 0]);
  await view.unmount();

  await history(talk(30));
  const short = await mount(<Transcript character="ada" mobile={false} readOnly={false} />);
  expect(short.host.querySelectorAll("article.message[data-msg-id]").length).toBe(24);
  await timers.run();
  await history(talk(61));
  expect([short.host.querySelectorAll("article.message[data-msg-id]").length, timers.held()], "a thread shown whole keeps every row as it grows").toEqual([61, 0]);
});

test("a regenerate waiting to start hides the replies it will replace, and a stream that replaces some hides those", async () => {
  const view = await transcript();
  await history([message("m_1", "user"), message("m_2"), message("m_3", "user"), message("m_4")]);
  const { conversation } = app.state();
  await acting(() => { void conversation.submit("regen", {}).catch(() => undefined); });
  await settle();
  expect(view.ids()).toEqual(["m_1", "m_2", "m_3"]);
  await frame({ type: "stream_start", rid: "r_regen", regen: true, replaces: ["m_2"] });
  expect(view.ids(), "the stream names what it replaces").toEqual(["m_1", "m_3"]);
});

test("an instruction after the reply is out of view while the reply is written again, and stands below the new one", async () => {
  const view = await transcript();
  const [asked, old, instruction] = [message("m_1", "user"), message("m_2"), message("s_3", "system", { content: "Speak softly." })];
  const seen = () => [view.ids(), view.host.querySelectorAll(".message.streaming").length, view.host.querySelector(".system-note")?.textContent ?? null];
  await history([asked, old, instruction]);
  expect([seen(), view.last()]).toEqual([[["m_1", "m_2"], 0, "Speak softly."], ["m_2"]]);
  await frame({ type: "stream_start", rid: "r_1", regen: true, replaces: ["m_2", "s_3"] });
  await frame({ type: "stream_chunk", rid: "r_1", text: "better", content_type: "text" });
  expect(seen()).toEqual([["m_1"], 1, null]);
  await history([asked, message("m_4", "assistant", { content_blocks: [{ type: "text", text: "better" }] }), instruction]);
  expect([seen(), view.last()], "saved, before its stream ends").toEqual([[["m_1", "m_4"], 0, "Speak softly."], ["m_4"]]);
});

test("a reply saved while its stream still runs is shown once, as the stream", async () => {
  const view = await transcript();
  await history([message("m_1", "user")]);
  await frame({ type: "stream_start", rid: "r_1", regen: false });
  await frame({ type: "stream_chunk", rid: "r_1", text: "part", content_type: "text" });
  expect([view.ids(), view.host.querySelectorAll(".message.streaming").length]).toEqual([["m_1"], 1]);
  await frame({ type: "tool_call", rid: "r_1", tool_id: "t", tool_name: "read", input: {} });
  await frame({ type: "new_message", revision: (revision += 1), character: "ada", thread: "story", ...message("m_2", "assistant", { content_blocks: [{ type: "text", text: "part" }, { type: "tool_use", id: "t", name: "read", input: {} }] }) });
  expect([view.ids(), view.host.querySelectorAll(".message.streaming").length], "the saved part shows inside the stream").toEqual([["m_1"], 1]);
});

test("the last reply can't be taken again while a reply is still finishing, here or from another tab", async () => {
  const view = await transcript();
  await history([message("m_1", "user"), message("m_2")]);
  expect(view.regenerate()?.disabled).toBe(false);
  await frame({ type: "stream_start", rid: "r_elsewhere", regen: false });
  await frame({ type: "stream_chunk", rid: "r_elsewhere", text: "more", content_type: "text" });
  await frame({ type: "new_message", revision: (revision += 1), character: "ada", thread: "story", ...message("m_3") });
  expect([view.last(), view.regenerate()?.disabled], "a stream from another tab is still open").toEqual([["m_3"], true]);
  await frame({ type: "stream_end", metadata: META, rid: "r_elsewhere", content: "more", is_final: true, msg_id: "m_3" });
  expect(view.regenerate()?.disabled, "it ended").toBe(false);

  const { conversation } = app.state();
  let rid = "";
  const since = app.socket().sent.length;
  await acting(() => { void conversation.submit("message", { text: "again" }).catch(() => undefined); });
  await settle();
  const asked = app.sent(since).find((request) => request["type"] === "message")?.["rid"];
  rid = typeof asked === "string" ? asked : "";
  await frame({ type: "stream_start", rid, regen: false });
  await frame({ type: "stream_end", metadata: META, rid, content: "done", is_final: true, msg_id: "m_4" });
  await frame({ type: "new_message", revision: (revision += 1), character: "ada", thread: "story", ...message("m_4") });
  expect([view.last(), view.regenerate()?.disabled], "this tab's request hasn't finished").toEqual([["m_4"], true]);
});

test("the thread follows new messages until the user scrolls up, and Latest brings it back", async () => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  expect(present(view.host.querySelector(".jump")), "it starts at the newest message").toBe(false);
  const node = measure(view.log(), { height: 1000, client: 400, top: 0 });
  await history([message("m_1", "user"), message("m_2")]);
  expect(node.size.top).toBe(1000);
  await node.scroll(521);
  expect(present(view.host.querySelector(".jump")), "within 80 pixels of the bottom").toBe(false);
  await node.scroll(520);
  expect(view.host.querySelector(".jump")?.textContent).toBe("Latest");
  node.size.height = 1400;
  await history([message("m_1", "user"), message("m_2"), message("m_3", "user")]);
  expect(node.size.top, "it stays where the user scrolled").toBe(520);
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const chevron = await mount(<Icon name="chevronDown" size={16} />);
  expect(view.host.querySelector(".jump svg")?.outerHTML).toBe(chevron.host.innerHTML);
  await chevron.unmount();
  await click(view.host.querySelector(".jump"));
  expect([node.scrolled, present(view.host.querySelector(".jump"))]).toEqual([[{ top: 1400, behavior: "smooth" }], false]);
  node.size.height = 1800;
  await history([message("m_1", "user"), message("m_2"), message("m_3", "user"), message("m_4")]);
  expect(node.size.top).toBe(1800);
});

test("a small scroll up during a reply is enough to stop following it, and a message sent from there shows", async () => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await frame({ type: "stream_start", rid: "r_1", regen: false });
  await frame({ type: "stream_chunk", rid: "r_1", text: "One. ", content_type: "text" });
  expect(node.size.top).toBe(1000);
  node.size.top = 600;
  await node.scroll(600);
  await node.scroll(576);
  node.size.height = 1040;
  await frame({ type: "stream_chunk", rid: "r_1", text: "Two. ", content_type: "text" });
  await settle(20);
  expect([node.size.top, present(view.host.querySelector(".jump"))], "24 pixels up it stays, and still does as the reply grows").toEqual([576, false]);
  node.size.height = 1200;
  await frame({ type: "stream_chunk", rid: "r_1", text: "Three.", content_type: "text" });
  await settle(20);
  expect([node.size.top, view.host.querySelector(".jump")?.textContent]).toEqual([576, "Latest"]);
  await frame({ type: "stream_end", metadata: META, rid: "r_1", content: "One. Two. Three.", is_final: true, msg_id: "m_2" });
  await history([message("m_1", "user"), message("m_2")]);
  expect(node.size.top).toBe(576);
  await acting(() => { void app.state().conversation.submit("message", { text: "And then?" }).catch(() => undefined); });
  await settle();
  expect([node.size.top, present(view.host.querySelector(".jump"))]).toEqual([1200, false]);
});

const rowsHigh = (view: { host: HTMLElement }, top: number) => ({ get height() { return view.host.querySelectorAll("article.message[data-msg-id]").length * 40; }, client: 400, top });

test("rows filling in above leave the reader where they were, however near the end that is, and follow the end otherwise", async () => {
  await history(talk(60));
  const timers = heldTimers();
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const view = await mount(<Transcript character="ada" mobile={false} readOnly={false} />);
  const node = measure(view.host.querySelector<HTMLElement>(".transcript"), rowsHigh(view, 560));
  await node.scroll(560);
  await node.scroll(530);
  await timers.run();
  expect([node.size.height, node.size.top]).toEqual([2240, 1810]);
  await node.scroll(1810);
  await history(talk(61));
  expect(node.size.top, "the page moving it is not the reader scrolling down").toBe(1810);
  await view.unmount();

  await history(talk(60));
  const end = await mount(<Transcript character="ada" mobile={false} readOnly={false} />);
  const at = measure(end.host.querySelector<HTMLElement>(".transcript"), rowsHigh(end, 560));
  await at.scroll(560);
  await timers.run();
  expect(at.size.top).toBe(2240);
});

test("a page of earlier messages goes in above what is being read, also when a reply is written while it loads", async () => {
  const served = pages({ first: { messages: [message("g_3", "user")], segment: segment(10), more: true }, 7: { messages: [message("g_1", "user")], segment: segment(10) } }, true);
  await history([message("m_1", "user")]);
  const view = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(10); });
  await settle();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await node.scroll(600);
  await node.scroll(119);
  expect(served.asked.length).toBe(2);
  await frame({ type: "stream_start", rid: "r_1", regen: false });
  await frame({ type: "stream_chunk", rid: "r_1", text: "One.", content_type: "text" });
  await settle(20);
  node.size.height = 1500;
  await acting(() => { served.release(); });
  await settle();
  expect([view.ids(), node.size.top]).toEqual([["g_1", "g_3"], 619]);
});

test("a reply ending doesn't bring back someone who scrolled up while it was written", async () => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  const since = app.socket().sent.length;
  await acting(() => { void app.state().conversation.submit("message", { text: "Why?" }).catch(() => undefined); });
  await settle();
  const rid = app.sent(since).find((request) => request["type"] === "message")?.["rid"];
  node.size.top = 600;
  await node.scroll(600);
  await node.scroll(300);
  await frame({ type: "request_finished", rid, outcome: "completed" });
  await settle();
  expect(node.size.top).toBe(300);
});

test("the end stays in view as the room for the thread changes, until the reader scrolls up, and the page stops watching for it once gone", async () => {
  const watchers: { tell: () => void; watched: Element[]; stopped: boolean }[] = [];
  replace(app.restores, globalThis, "ResizeObserver", class {
    readonly #mine: (typeof watchers)[number];
    constructor(tell: () => void) { this.#mine = { tell, watched: [], stopped: false }; watchers.push(this.#mine); }
    observe(target: Element): void { this.#mine.watched.push(target); }
    disconnect(): void { this.#mine.stopped = true; }
  });
  await history([message("m_1", "user")]);
  const view = await transcript();
  const log = view.log();
  const mine = watchers.find(({ watched }) => watched[0] === log);
  const node = measure(log, { height: 1000, client: 400, top: 600 });
  await node.scroll(600);
  node.size.client = 200;
  await acting(() => { mine?.tell(); });
  expect(node.size.top).toBe(1000);
  await node.scroll(800);
  await node.scroll(500);
  await acting(() => { mine?.tell(); });
  expect([node.size.top, mine?.stopped]).toEqual([500, false]);
  await view.unmount();
  expect(mine?.stopped).toBe(true);
});

test("opening something tall at the end lets go of the end, so what was opened stays in view", async () => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await node.scroll(600);
  node.size.height = 1079;
  await click(view.log());
  await settle(30);
  expect(present(view.host.querySelector(".jump"))).toBe(false);
  node.size.height = 1080;
  await click(view.log());
  await settle(30);
  expect(view.host.querySelector(".jump")?.textContent).toBe("Latest");
  node.size.height = 1300;
  await history([message("m_1", "user"), message("m_2")]);
  expect(node.size.top).toBe(600);
});

test.each([["and doesn't say which message it became", {}], ["and says which message it became", { msg_id: "m_2" }]])("a reply that ends as the next one starts %s keeps its row", async (_name, saved) => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  await frame({ type: "stream_start", rid: "r_1", regen: false });
  await frame({ type: "stream_chunk", rid: "r_1", text: "One.", content_type: "text" });
  await settle(20);
  const row = view.host.querySelector("article.message.assistant");
  revision += 1;
  await acting(() => {
    const socket = app.socket();
    socket.receive({ type: "stream_end", metadata: META, rid: "r_1", content: "One.", is_final: true, ...saved });
    socket.receive({ type: "history", messages: [message("m_1", "user"), message("m_2", "assistant", { content: "One.", content_blocks: [{ type: "text", text: "One." }] })], config: {}, revision, selected_character: "ada", selected_thread: "story" });
    socket.receive({ type: "request_finished", rid: "r_1", outcome: "completed" });
    socket.receive({ type: "stream_start", rid: "r_2", regen: false });
  });
  await settle(20);
  const rows = [...view.host.querySelectorAll("article.message.assistant")];
  expect([rows.length, rows[0]?.getAttribute("data-msg-id"), rows[0] === row]).toEqual([2, "m_2", true]);
});

test("a reply keeps its row from the first dots to the saved message, with what was opened in it", async () => {
  await history([message("m_1", "user")]);
  const view = await transcript();
  const since = app.socket().sent.length;
  await acting(() => { void app.state().conversation.submit("message", { text: "Why?" }).catch(() => undefined); });
  await settle();
  const rid = String(app.sent(since).find((request) => request["type"] === "message")?.["rid"]);
  const row = () => [...view.host.querySelectorAll("article.message.assistant")].at(-1);
  const first = row();
  expect([present(first?.querySelector(".typing")), first?.getAttribute("aria-busy"), present(first?.querySelector(".reply-footer"))]).toEqual([true, "true", true]);
  await frame({ type: "stream_start", rid, regen: false });
  await frame({ type: "stream_chunk", rid, text: "Weighing it.", content_type: "thinking" });
  await settle(20);
  const chip = () => row()?.querySelector(".reasoning button");
  expect([row() === first, chip()?.getAttribute("aria-expanded"), row()?.classList.contains("last")], "reasoning is open while it is being written").toEqual([true, "true", false]);
  await frame({ type: "stream_chunk", rid, text: "Because.", content_type: "text" });
  await settle(20);
  expect(chip()?.getAttribute("aria-expanded"), "and folds once the answer starts").toBe("false");
  await click(chip());
  const words = row()?.querySelector(".message-body > .prose p");
  await acting(() => { app.state().display.change("metadata", "on"); });
  app.restores.push(() => { app.state().display.change("metadata", "off"); });
  await frame({ type: "stream_end", metadata: META, rid, content: "Because.", is_final: true, msg_id: "m_2" });
  await history([message("m_1", "user"), message("m_2", "assistant", { content: "Because.", content_blocks: [{ type: "thinking", thinking: "Weighing it." }, { type: "text", text: "Because." }] })]);
  await frame({ type: "request_finished", rid, outcome: "completed" });
  await settle(20);
  expect([row() === first, row()?.getAttribute("data-msg-id"), row()?.classList.contains("streaming"), chip()?.getAttribute("aria-expanded")]).toEqual([true, "m_2", false, "true"]);
  expect(row()?.querySelector(".message-body > .prose p") === words, "so text selected in it stays selected").toBe(true);
  expect(row()?.querySelector(".message-metadata")?.textContent, "the numbers it came with are still there for whoever shows them").toBe("opus · in: 1 · out: 2 · cache: 0 read / 0 write · 10 ms · first token: 5 ms");
});

test("an archived segment is shown read-only under a banner, with the way to the segments before and after it", async () => {
  const lamp: Record<string, Page> = { first: { messages: [message("s_1", "user"), message("s_2")], segment: segment(3, "The lamp"), previous: segment(2), next: null } };
  pages(lamp);
  const view = await transcript();
  await history([message("m_1", "user")]);
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  await frame({ type: "stream_chunk", rid: "r_live", text: "live", content_type: "text" });
  await acting(async () => { await app.state().workspace.openSegment(3); });
  await settle();
  expect([view.host.querySelector(".segment-banner-name")?.textContent, view.log()?.getAttribute("aria-label"), view.ids(), view.host.querySelectorAll(".message.streaming").length]).toEqual(["Viewing Segment 3 · The lamp", "Segment 3 · The lamp with ada", ["s_1", "s_2"], 0]);
  expect([present(view.host.querySelector("article [aria-label='Edit']")), view.last()], "nothing in an archive can be changed").toEqual([false, []]);
  expect([...view.host.querySelectorAll(".segment-link-name")].map((link) => link.textContent)).toEqual(["Previous: Segment 2", "Next: current context"]);
  const follow = async (served: ReturnType<typeof pages>) => {
    await click(view.host.querySelector(".segment-link button"));
    await settle();
    return [served.asked, view.host.querySelector(".segment-banner-name")?.textContent, view.ids()];
  };
  expect(await follow(pages({ first: { messages: [message("r_1", "user")], segment: segment(2), previous: null, next: segment(3, "The lamp") } })), "to the one before").toEqual([[{ segment: 2, turns: 32 }], "Viewing Segment 2", ["r_1"]]);
  expect(await follow(pages(lamp)), "and on to the one after").toEqual([[{ segment: 3, turns: 32 }], "Viewing Segment 3 · The lamp", ["s_1", "s_2"]]);
  await click(button(view.host, "Back to current"));
  expect([present(view.host.querySelector(".segment-banner")), view.ids()]).toEqual([false, ["m_1"]]);
});

test("the first segment starts the thread, and a segment with earlier pages loads them from a button or by scrolling to the top", async () => {
  pages({ first: { messages: [message("s_1", "user")], segment: segment(0), previous: null, next: segment(1) } });
  const start = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(0); });
  await settle();
  expect([start.host.querySelector(".divider[role=separator]")?.textContent, [...start.host.querySelectorAll(".segment-link-name")].map((link) => link.textContent)]).toEqual(["Start of thread", ["Next: Segment 1"]]);
  await start.unmount();
  app.state().workspace.closeSegment();

  const served = pages({ first: { messages: [message("s_3", "user"), message("s_4")], segment: segment(2), more: true }, 7: { messages: [message("s_1", "user"), message("s_2")], segment: segment(2) } }, true);
  const view = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(2); });
  await settle();
  const node = measure(view.log(), { height: 1000, client: 400, top: 300 });
  await node.scroll(120);
  expect(served.asked, "not near enough the top").toEqual([{ segment: 2, turns: 32 }]);
  await node.scroll(119);
  expect([served.asked.at(-1), view.host.querySelector(".load-earlier [role=status]")?.getAttribute("aria-label")]).toEqual([{ segment: 2, before: 7, turns: 32 }, "Loading earlier messages"]);
  await node.scroll(10);
  expect(served.asked, "already loading").toHaveLength(2);
  node.size.height = 1600;
  await acting(() => { served.release(); });
  await settle();
  expect([view.ids(), node.size.top]).toEqual([["s_1", "s_2", "s_3", "s_4"], 719]);
  expect(present(view.host.querySelector(".load-earlier"))).toBe(false);
  await view.unmount();
  app.state().workspace.closeSegment();

  const more = pages({ first: { messages: [message("t_3", "user")], segment: segment(4), more: true }, 7: { messages: [message("t_2", "user")], segment: segment(4), more: true } });
  const again = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(4); });
  await settle();
  measure(again.log(), { height: 1000, client: 400, top: 500 });
  await click(button(again.host, "Load earlier messages"));
  await settle();
  expect([more.asked.length, again.ids(), button(again.host, "Load earlier messages").disabled], "there is more to load, so the button is back").toEqual([2, ["t_2", "t_3"], false]);
});

test("Load earlier asks for the page before the oldest message shown", async () => {
  const served = pages({ first: { messages: [message("s_3", "user")], segment: segment(5), more: true }, 7: { messages: [message("s_1", "user")], segment: segment(5) } });
  const view = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(5); });
  await settle();
  measure(view.log(), { height: 1000, client: 400, top: 500 });
  await click(button(view.host, "Load earlier messages"));
  await settle();
  expect([served.asked.at(-1), view.ids()]).toEqual([{ segment: 5, before: 7, turns: 32 }, ["s_1", "s_3"]]);
});

test("a segment that fits on its first page loads earlier pages from the top at once, without waiting for more rows", async () => {
  const timers = heldTimers();
  const served = pages({ first: { messages: Array.from({ length: 23 }, (_, index) => message(`f_${String(index)}`, index % 2 === 0 ? "user" : "assistant")), segment: segment(9), more: true } });
  await acting(async () => { await app.state().workspace.openSegment(9); });
  const view = await transcript();
  const node = measure(view.log(), { height: 1000, client: 400, top: 500 });
  await node.scroll(10);
  expect([view.ids().length, served.asked.at(-1), timers.held()]).toEqual([23, { segment: 9, before: 7, turns: 32 }, 0]);
});

test("once an earlier page is in place, later changes don't jump back to where loading began", async () => {
  const timers = heldTimers();
  pages({ first: { messages: [message("g_3", "user")], segment: segment(10), more: true }, 7: { messages: [message("g_1", "user")], segment: segment(10) } });
  await history([message("m_1", "user")]);
  const view = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(10); });
  await settle();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await node.scroll(600);
  await node.scroll(119);
  await settle();
  expect([view.ids(), node.size.top, timers.held()], "the clean-up is still to come").toEqual([["g_1", "g_3"], 119, 1]);
  await node.scroll(400);
  node.size.height = 1500;
  await click(button(view.host, "Back to current"));
  expect([view.ids(), node.size.top]).toEqual([["m_1"], 400]);
});

test("the live thread never loads a segment's earlier pages, however far up it scrolls", async () => {
  const served = pages({});
  await history(talk(4));
  const view = await transcript();
  const node = measure(view.log(), { height: 1000, client: 400, top: 500 });
  await node.scroll(0);
  expect(served.asked).toEqual([]);
});

test("a picture opens full size and closes again", async () => {
  const { display } = app.state();
  const shown = display.getSnapshot().values.images;
  display.change("images", "on");
  app.restores.push(() => { display.change("images", shown); });
  await history([message("m_1", "assistant", { content: "look", content_blocks: [{ type: "text", text: "look" }], images: [{ path: "/p.png", data: "iVBORw0KGgo=", caption: "a lamp" }] })]);
  const view = await transcript();
  await click(view.host.querySelector(".images button, .image-thumb, button.thumb"));
  expect(present(document.body.querySelector("dialog"))).toBe(true);
  expect(document.body.querySelector("dialog a[download]")?.getAttribute("download"), "a download is named for the kind of picture it is").toBe("a lamp.png");
});

test("while a thread is opening the transcript says it is busy", async () => {
  const view = await transcript();
  const wrap = () => view.host.querySelector(".transcript-wrap");
  expect([wrap()?.getAttribute("data-opening"), wrap()?.getAttribute("aria-busy")]).toEqual(["false", "false"]);
  await acting(() => { void app.state().workspace.openThread("side").catch(() => undefined); });
  await settle();
  expect([wrap()?.getAttribute("data-opening"), wrap()?.getAttribute("aria-busy")]).toEqual(["true", "true"]);
});

test("the replies shown are the ones whose marks are asked for", async () => {
  await history([message("k_1", "user"), message("k_2"), message("k_3", "user"), message("k_4")]);
  const since = app.socket().sent.length;
  await transcript();
  await settle(20);
  expect(app.sent(since).filter((request) => request["name"] === "marks").map((request) => request["args"])).toEqual([{ refs: ["k_2", "k_4"] }]);
});

test("while another thread opens, the replies still shown aren't asked about there, and the new thread's are once it has opened", async () => {
  await history([message("k_1", "user"), message("k_2")]);
  const since = app.socket().sent.length;
  const asked = () => app.sent(since).filter((request) => request["name"] === "marks").map((request) => request["args"]);
  await acting(() => { void app.state().workspace.openThread("side").catch(() => undefined); });
  await transcript();
  await settle(20);
  expect(asked()).toEqual([]);
  const switching = app.sent(since).find((request) => request["name"] === "switch_thread");
  await frame({ type: "command_output", rid: switching?.["rid"], name: "switch_thread", data: { character: "ada", thread: "side", changed: true, selected_thread: "side" } });
  await frame({ type: "history", messages: [message("s_1", "user"), message("s_2")], config: {}, revision: revision += 1, selected_character: "ada", selected_thread: "side" });
  await frame({ type: "request_finished", rid: switching?.["rid"], outcome: "completed" });
  await settle(20);
  expect(asked()).toEqual([{ refs: ["s_2"] }]);
});

test("a link to a message opens its thread and, once it has opened, brings that message into view and lights it for a moment", async () => {
  const scrolled: unknown[][] = [];
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value(this: HTMLElement, options?: ScrollIntoViewOptions) { scrolled.push([this.dataset["msgId"], options]); } });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", had); });
  const later: (() => void)[] = [];
  const real = globalThis.setTimeout;
  replace(app.restores, globalThis, "setTimeout", (callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== 2400) return real(callback, delay, ...rest);
    later.push(callback);
    return 0;
  });
  await history([message("k_1", "user"), message("k_2"), message("k_3", "user"), message("k_4")]);
  const view = await transcript();
  const since = app.socket().sent.length;
  const { openMessage } = await import("../../src/browser/chat/focus.ts");
  await acting(() => { openMessage({ thread: "story", msgId: "k_2" }); });
  await settle();
  expect(scrolled).toEqual([]);
  const switching = app.sent(since).find((request) => request["name"] === "switch_thread");
  expect(switching?.["args"]).toEqual({ name: "story", resync: true });
  await frame({ type: "command_output", rid: switching?.["rid"], name: "switch_thread", data: { character: "ada", thread: "story", changed: false, selected_thread: "story" } });
  await frame({ type: "request_finished", rid: switching?.["rid"], outcome: "completed" });
  await settle();
  const lit = () => [...view.host.querySelectorAll(".focused")].map((each) => each.getAttribute("data-msg-id"));
  expect([scrolled, lit()]).toEqual([[["k_2", { block: "center" }]], ["k_2"]]);
  const jump = () => view.host.querySelector(".jump")?.textContent ?? null;
  const size = measure(view.log(), { height: 2000, client: 500, top: 600 });
  expect(jump(), "the newest is out of view, so a way back to it shows").toBe("Latest");
  await history([message("k_1", "user"), message("k_2"), message("k_3", "user"), message("k_4"), message("k_5", "user")]);
  expect([scrolled, size.size.top], "it is brought into view once, and what comes after doesn't pull the view away from it").toEqual([[["k_2", { block: "center" }]], 600]);
  await acting(() => { for (const each of later.splice(0)) each(); });
  expect(lit()).toEqual([]);

  app.answer((request) => request["name"] === "segments" ? { character: "ada", found: [{ msg_id: "gone", copies: [{ thread: "side", segment: 2, excluded: false }] }] } : undefined);
  await acting(() => { openMessage({ thread: "story", msgId: "gone" }); });
  const again = app.sent(since).filter((request) => request["name"] === "switch_thread").at(-1);
  await frame({ type: "command_output", rid: again?.["rid"], name: "switch_thread", data: { character: "ada", thread: "story", changed: false, selected_thread: "story" } });
  await frame({ type: "request_finished", rid: again?.["rid"], outcome: "completed" });
  await settle();
  const { pendingFocus } = await import("../../src/browser/chat/focus.ts");
  expect([pendingFocus("story"), scrolled.length, lit(), app.state().workspace.getSnapshot().segmentView], "a message in no earlier part of this thread is given up on, not waited for").toEqual([undefined, 1, [], null]);
});

async function linked(target: Parameters<typeof import("../../src/browser/chat/focus.ts").openMessage>[0]) {
  const scrolled: string[] = [];
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value(this: HTMLElement) { scrolled.push(this.dataset["msgId"] ?? ""); } });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", had); });
  const { focusDone, openMessage, pendingFocus } = await import("../../src/browser/chat/focus.ts");
  app.restores.push(focusDone);
  await history([message("k_8", "user"), message("k_9")]);
  const view = await transcript();
  const since = app.socket().sent.length;
  await acting(() => { openMessage(target); });
  const switching = app.sent(since).find((request) => request["name"] === "switch_thread");
  await frame({ type: "command_output", rid: switching?.["rid"], name: "switch_thread", data: { character: "ada", thread: "story", changed: false, selected_thread: "story" } });
  await frame({ type: "request_finished", rid: switching?.["rid"], outcome: "completed" });
  await settle(20);
  return {
    view,
    scrolled,
    asked: (name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]),
    pending: () => pendingFocus("story"),
    segment: () => app.state().workspace.getSnapshot().segmentView?.segment.index,
  };
}

test("a link to a message in a compacted part of its thread opens that part and loads earlier pages of it until the message is there", async () => {
  pages({ first: { messages: [message("k_5", "user"), message("k_6")], segment: segment(4), more: true }, 7: { messages: [message("k_2"), message("k_3", "user")], segment: segment(4) } });
  const answer = app.answer;
  answer((request) => {
    if (request["name"] === "segments") return { character: "ada", found: [{ msg_id: "k_2", copies: [{ thread: "side", segment: 1, excluded: false }, { thread: "story", segment: null, excluded: false }, { thread: "story", segment: 4, excluded: false }] }] };
    if (request["name"] !== "history_page") return undefined;
    const args = request["args"] as { before?: number };
    return { messages: args.before === undefined ? [message("k_5", "user"), message("k_6")] : [message("k_2"), message("k_3", "user")], cursor: 0, next_before: 7, has_more_before: args.before === undefined, total_turns: 9, handover: null, segment: segment(4), previous_segment: null, next_segment: null };
  });
  const link = await linked({ thread: "story", msgId: "k_2" });
  await settle(20);
  expect(link.asked("segments")).toEqual([{ action: "find", msg_ids: ["k_2"] }]);
  expect(link.asked("history_page")).toEqual([{ segment: 4, turns: 32 }, { segment: 4, before: 7, turns: 32 }]);
  expect([link.segment(), link.scrolled, link.pending()]).toEqual([4, ["k_2"], undefined]);
});

test("a link looks again once its look is over, when the page that look loaded was drawn while it ran and lacked the message", async () => {
  let held: Record<string, unknown> | undefined;
  const earlier = { messages: [message("k_2"), message("k_3", "user")], cursor: 0, next_before: 0, has_more_before: false, total_turns: 9, handover: null, segment: segment(4), previous_segment: null, next_segment: null };
  app.answer((request) => {
    if (request["name"] === "segments") return { character: "ada", found: [{ msg_id: "k_2", copies: [{ thread: "story", segment: 4, excluded: false }] }] };
    if (request["name"] !== "history_page") return undefined;
    if ((request["args"] as { before?: number }).before !== undefined) return earlier;
    held = request;
    return HOLD;
  });
  const link = await linked({ thread: "story", msgId: "k_2" });
  await settle(20);
  expect([link.asked("history_page"), link.pending() !== undefined]).toEqual([[{ segment: 4, turns: 32 }], true]);
  const { flushSync } = await import("react-dom");
  const workspace = app.state().workspace;
  const drawNow = workspace.subscribe(() => { if (workspace.getSnapshot().segmentView?.messages.some((each) => each.msg_id === "k_5") === true) flushSync(() => {}); });
  app.restores.push(drawNow);
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "history_page", data: { ...earlier, messages: [message("k_5", "user"), message("k_6")], next_before: 7, has_more_before: true } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await Bun.sleep(20);
  });
  drawNow();
  await settle(20);
  expect([link.asked("history_page"), link.scrolled, link.pending()]).toEqual([[{ segment: 4, turns: 32 }, { segment: 4, before: 7, turns: 32 }], ["k_2"], undefined]);
});

test("a link to a run or an asking looks in the latest earlier part that began by then, and gives up once that part has no more pages or the lookup fails", async () => {
  const began = (index: number, first: string | null): SegmentSummary => ({ ...segment(index), first_message_at: first });
  let listed: unknown = { character: "ada", thread: "story", count: 4, segments: [began(1, "2026-11-01T10:00:00.000Z"), began(3, "2026-11-10T10:00:00.000Z"), began(2, "2026-11-05T10:00:00.000Z"), began(5, null), began(4, "2026-11-20T10:00:00.000Z")] };
  app.answer((request) => {
    if (request["name"] === "segments") { if (listed instanceof Error) throw listed; return listed; }
    if (request["name"] !== "history_page") return undefined;
    return { messages: [message("w_1", "user")], cursor: 0, next_before: 7, has_more_before: false, total_turns: 9, handover: null, segment: segment((request["args"] as { segment: number }).segment), previous_segment: null, next_segment: null };
  });
  const run = await linked({ thread: "story", wakeAt: "2026-11-10T10:00:00.000Z" });
  await settle(20);
  expect([run.asked("segments"), run.asked("history_page"), run.segment(), run.scrolled, run.pending()]).toEqual([[{ thread: "story" }], [{ segment: 3, turns: 32 }], 3, [], undefined]);
  await run.view.unmount();
  app.state().workspace.closeSegment();

  const early = await linked({ thread: "story", askedAt: "2026-10-01T10:00:00.000Z" });
  await settle(20);
  expect([early.asked("history_page"), early.segment(), early.pending()]).toEqual([[], undefined, undefined]);
  await early.view.unmount();

  listed = new Error("the history is busy");
  const failed = await linked({ thread: "story", askedAt: "2026-11-12T10:00:00.000Z" });
  await settle(20);
  expect([failed.asked("history_page"), failed.pending()]).toEqual([[], undefined]);
});

test("a link finds its message by id, a run by when it woke, and an asking by the user's last message by then, and nothing that isn't there", async () => {
  const { focusedId } = await import("../../src/browser/chat/focus.ts");
  const at = (minute: number) => new Date(Date.parse(AT) + minute * 60_000).toISOString();
  const said = [
    message("u_1", "user", { timestamp: at(0) }), message("a_1", "assistant", { timestamp: at(1) }),
    message("o_1", "user", { timestamp: at(2), origin: "autonomous", wake: { at: at(2), thread: "story" } }), message("s_1", "assistant", { timestamp: at(2), origin: "autonomous", wake: { at: at(2), thread: "story" } }),
    message("u_2", "user", { timestamp: at(5) }),
  ];
  expect([
    focusedId({ thread: "story", msgId: "a_1" }, said), focusedId({ thread: "story", msgId: "gone" }, said),
    focusedId({ thread: "story", wakeAt: at(2) }, said), focusedId({ thread: "story", wakeAt: at(3) }, said),
    focusedId({ thread: "story", askedAt: at(4) }, said), focusedId({ thread: "story", askedAt: at(5) }, said), focusedId({ thread: "story", askedAt: at(-1) }, said),
  ]).toEqual(["a_1", undefined, "o_1", undefined, "u_1", "u_2", undefined]);
});

test("each reply carries the avatar of the character it is from", async () => {
  app.answer((request) => request["name"] === "list_characters" ? { characters: [{ name: "bo" }, { name: "ada", avatar: { mime_type: "image/png", data: "QUJD" } }] } : undefined);
  await acting(async () => { await app.state().workspace.refreshNavigation(); });
  await history([message("m_1", "user"), message("m_2")]);
  const view = await transcript();
  expect(view.host.querySelector("article.message.assistant img.avatar")?.getAttribute("src")).toBe("data:image/png;base64,QUJD");
});

test("a reply waited for in the live thread isn't shown in an archived segment", async () => {
  pages({ first: { messages: [message("s_1", "user")], segment: segment(6) } });
  const view = await transcript();
  await acting(() => { void app.state().conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  await settle();
  expect(view.host.querySelectorAll(".typing").length).toBe(1);
  await acting(async () => { await app.state().workspace.openSegment(6); });
  await settle();
  expect(view.host.querySelectorAll(".typing").length).toBe(0);
});

test("after an earlier page fails to load, going back to the thread doesn't jump to where loading began", async () => {
  app.restores.push(() => { app.state().workspace.dismissError(); });
  pages({ first: { messages: [message("s_2", "user")], segment: segment(7), more: true }, 7: { messages: [], segment: segment(7), previous: "fail" } });
  await history([message("m_1", "user"), message("m_2")]);
  const view = await transcript();
  await acting(async () => { await app.state().workspace.openSegment(7); });
  await settle();
  const node = measure(view.log(), { height: 1000, client: 400, top: 600 });
  await node.scroll(600);
  await node.scroll(119);
  await settle(20);
  expect(app.state().workspace.getSnapshot().error).toContain("the archive is busy");
  node.size.height = 1500;
  await click(button(view.host, "Back to current"));
  expect([view.ids(), node.size.top]).toEqual([["m_1", "m_2"], 119]);
});

const PNG = "iVBORw0KGgo=";

async function drawn(name: "archive", size: number): Promise<string> {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const icon = await mount(<Icon name={name} size={size} />);
  const html = icon.host.innerHTML;
  await icon.unmount();
  return html;
}

async function showing(key: "images", value: string): Promise<void> {
  const { display } = app.state();
  const was = display.getSnapshot().values[key];
  await acting(() => { display.change(key, value); });
  app.restores.push(() => { display.change(key, was); });
}

async function twoCharacters(): Promise<void> {
  app.answer((request) => request["name"] === "list_characters" ? { characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Qk8=" } }, { name: "ada", avatar: { mime_type: "image/png", data: "QUJD" } }] } : undefined);
  await acting(async () => { await app.state().workspace.refreshNavigation(); });
}

test("a reply on its way shows the pictures sent for it, by caption or file name, and not those of other requests, unless pictures are off", async () => {
  await showing("images", "on");
  const view = await transcript();
  await history([message("m_1", "user")]);
  await frame({ type: "stream_start", rid: "r_1", regen: false });
  await frame({ type: "stream_chunk", rid: "r_1", text: "Here.", content_type: "text" });
  const thumbs = () => {
    const shown = view.host.querySelector(".message.streaming .message-body > .images");
    return shown === null ? null : [...shown.querySelectorAll(".image-thumb")].map((thumb) => thumb.getAttribute("aria-label"));
  };
  expect(thumbs()).toBeNull();
  await frame({ type: "send_image", rid: "r_1", path: "/shots/cat.png", data: PNG });
  expect(thumbs()).toEqual(["Open cat.png"]);
  await frame({ type: "send_image", rid: "r_1", path: "/shots/dog.png", caption: "a dog", data: PNG });
  await frame({ type: "send_image", rid: "r_1", path: "/shots/bad.png", data: "not base64!" });
  await frame({ type: "send_image", rid: "r_2", path: "/shots/elsewhere.png", data: PNG });
  expect(thumbs()).toEqual(["Open cat.png", "Open a dog"]);
  await showing("images", "off");
  expect([thumbs(), [...view.host.querySelectorAll(".message.streaming .attached-files .picture-name")].map((name) => name.textContent)]).toEqual([null, ["cat.png", "a dog"]]);
});

test("a reply on its way carries its character's avatar at the size for the screen, says it is responding and then finishing, and says when only its latest part is shown", async () => {
  await twoCharacters();
  await history([message("m_1", "user")]);
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const phone = await mount(<Transcript character="ada" mobile readOnly={false} />);
  const view = await transcript();
  const { conversation } = app.state();
  const since = app.socket().sent.length;
  await acting(() => { void conversation.submit("message", { text: "again" }).catch(() => undefined); });
  await settle();
  const rid = String(app.sent(since).find((request) => request["type"] === "message")?.["rid"]);
  await frame({ type: "stream_start", rid, regen: false });
  await frame({ type: "stream_chunk", rid, text: "Partly.", content_type: "text" });
  const live = (host: HTMLElement) => host.querySelector(".message.streaming");
  const avatar = (host: HTMLElement) => live(host)?.querySelector<HTMLElement>("img.avatar");
  expect([avatar(view.host)?.getAttribute("src"), avatar(view.host)?.style.width, avatar(phone.host)?.style.width]).toEqual(["data:image/png;base64,QUJD", "36px", "32px"]);
  expect([live(view.host)?.querySelector(".responding")?.textContent, live(view.host)?.querySelector(".message-body .prose")?.className, present(live(view.host)?.querySelector(".notice-inline"))]).toEqual(["responding…", "prose streaming-text", false]);
  await frame({ type: "stream_end", metadata: META, rid, content: "Partly done.", is_final: true });
  expect([live(view.host)?.querySelector(".responding")?.textContent, live(view.host)?.querySelector(".message-body .prose")?.className]).toEqual(["finishing…", "prose"]);

  await frame({ type: "stream_start", rid: "r_long", regen: false });
  await frame({ type: "tool_call", rid: "r_long", tool_id: "t_big", tool_name: "write", input: { text: "x".repeat(512 * 1024) } });
  expect([...view.host.querySelectorAll(".message.streaming .notice-inline")].map((notice) => notice.textContent)).toEqual(["Showing only the most recent portion of a long response."]);
});

test("an empty thread shows its own character's avatar", async () => {
  await twoCharacters();
  const view = await transcript();
  const avatar = view.host.querySelector<HTMLElement>(".empty img.avatar");
  expect([avatar?.getAttribute("src"), avatar?.style.width]).toEqual(["data:image/png;base64,QUJD", "56px"]);
});

test("a thread whose earlier turns were archived starts with the way to them, which opens the segment and says so while it does", async () => {
  const served = pages({ first: { messages: [message("s_1", "user")], segment: segment(2, "The lamp") } }, false);
  const view = await transcript();
  await history([message("m_1", "user")]);
  expect(view.host.querySelector(".segment-edge") === null).toBe(true);
  revision += 1;
  await acting(() => { app.socket().receive({ type: "history", messages: [message("m_1", "user")], config: {}, revision, selected_character: "ada", selected_thread: "story", previous_segment: segment(2, "The lamp") }); });
  const edge = () => view.host.querySelector(".segment-edge");
  const open = () => edge()?.querySelector<HTMLButtonElement>("button");
  expect([edge()?.querySelector(".segment-link-name")?.textContent, edge()?.querySelector(".divider")?.textContent, open()?.textContent, open()?.disabled]).toEqual(["Previous: Segment 2 · The lamp", "Context starts here", "View", false]);
  let release = () => {};
  app.answer((request) => {
    if (request["name"] !== "history_page") return undefined;
    served.asked.push(request["args"]);
    const rid = request["rid"];
    release = () => { app.socket().receive({ type: "request_finished", rid, outcome: "failed", error: { code: "internal_error", message: "the archive is busy" } }); };
    return HOLD;
  });
  app.restores.push(() => { app.state().workspace.dismissError(); });
  await click(open());
  expect([served.asked, open()?.textContent, open()?.disabled]).toEqual([[{ segment: 2, turns: 32 }], "Opening…", true]);
  await acting(() => { release(); });
  await settle();
  expect([open()?.textContent, open()?.disabled, present(view.host.querySelector(".segment-banner"))]).toEqual(["View", false, false]);
});

test("a segment being read says when the live thread has moved on, by a new message or a reply under way", async () => {
  pages({ first: { messages: [message("s_1", "user")], segment: segment(3) } });
  const view = await transcript();
  await history([message("m_1", "user"), message("m_2")]);
  await acting(async () => { await app.state().workspace.openSegment(3); });
  await settle();
  const tag = () => view.host.querySelector(".segment-banner .tag")?.textContent ?? null;
  expect([tag(), view.host.querySelector(".segment-banner svg")?.outerHTML]).toEqual([null, await drawn("archive", 16)]);
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  expect(tag()).toBe("new messages");
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "", is_final: true, msg_id: "m_9" });
  expect(tag()).toBeNull();
  await frame({ type: "new_message", revision: (revision += 1), character: "ada", thread: "story", ...message("m_3") });
  expect(tag()).toBe("new messages");
});

test("a request in flight when the connection dropped is listed once the daemon says it is still running, until dismissed, and waiting for the daemon shows a spinner", async () => {
  const { conversation, workspace } = app.state();
  await acting(() => { void conversation.submit("message", { text: "lost" }).catch(() => undefined); });
  await settle();
  const rid = FakeSocket.opened.at(-1)?.sent.findLast((request) => request["type"] === "message")?.["rid"];
  if (typeof rid !== "string") throw new Error("the message was not sent");
  const served = pages({ first: { messages: [message("s_3", "user")], segment: segment(8), more: true } });
  const view = await transcript();
  await history([]);
  await acting(async () => { await workspace.openSegment(8); });
  await settle();
  measure(view.log(), { height: 1000, client: 400, top: 500 });
  await acting(() => { app.socket().fire("close", { code: 1006, reason: "" }); });
  await settle();
  await click(button(view.host, "Load earlier messages"));
  await settle();
  expect([served.asked.length, present(view.host.querySelector(".load-earlier [role=status]")), workspace.getSnapshot().error], "no earlier page is asked for while the daemon is away").toEqual([1, false, ""]);
  await click(button(view.host, "Back to current"));
  expect(view.host.querySelector(".empty [role=status]")?.getAttribute("aria-label")).toBe("Loading conversation");
  await acting(async () => { await Bun.sleep(1100); });
  const socket = FakeSocket.opened.at(-1);
  await acting(() => { socket?.fire("open"); socket?.receive(HELLO); });
  await settle(20);
  expect(view.host.querySelector(".notice-card") === null, "nothing is claimed in flight before the daemon is asked").toBe(true);
  daemonRequests.push({ id: "lost", rid, operation: "message", label: "Send message", character: "ada", thread: "story", started_at: Date.now(), expires_at: Date.now() + 60_000, phase: "running", result_omitted: false });
  await acting(() => { socket?.receive({ type: "history", messages: [], config: {}, revision: 1, selected_character: "ada", selected_thread: "story" }); });
  await settle(20);
  daemonRequests.splice(0);
  const notice = view.host.querySelector(".notice-card");
  expect(notice?.querySelector(":scope > span")?.textContent).toBe("Connection dropped while a request was in flight. Shore is still processing it.");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const alert = await mount(<Icon name="alert" size={16} />);
  expect(notice?.querySelector("svg")?.outerHTML).toBe(alert.host.innerHTML);
  const listed = view.host.querySelectorAll(".notice-card").length;
  await click(button(view.host, "Details"));
  expect(location.hash).toBe("#settings/diagnostics");
  await click(button(view.host, "Dismiss"));
  expect([listed > 0, view.host.querySelectorAll(".notice-card").length]).toEqual([true, listed - 1]);
});
