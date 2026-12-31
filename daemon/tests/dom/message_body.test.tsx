import { expect, test } from "bun:test";

import type { ContentBlock, ImageRef, ToolResultContent } from "../../src/protocol/types.ts";
import type { ViewValues } from "../../src/browser/preferences.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

const app = useApp();

const PNG = "iVBORw0KGgo=";
const AT = "2026-11-12T10:00:00.000Z";
const settle = async (): Promise<void> => { await acting(async () => { await Bun.sleep(10); }); };

interface BodyOptions { live?: boolean; writing?: string; expanded?: boolean; embeds?: boolean; display?: Partial<ViewValues>; content?: string; images?: ImageRef[] }

async function body(blocks: ContentBlock[], options: BodyOptions = {}) {
  const { MessageBody } = await import("../../src/browser/chat/Message.tsx");
  const { defaultViews } = await import("../../src/browser/preferences.ts");
  const opened: [string, string][] = [];
  const flags = { ...(options.live === undefined ? {} : { live: options.live }), ...(options.writing === undefined ? {} : { writing: options.writing }), ...(options.expanded === undefined ? {} : { expanded: options.expanded }), ...(options.embeds === undefined ? {} : { embeds: options.embeds }) };
  const view = await mount(<MessageBody message={{ content: options.content ?? "", content_blocks: blocks, images: options.images ?? [] }} display={{ ...defaultViews(), ...options.display }} openImage={(source, caption) => opened.push([source, caption])} {...flags} />);
  return { ...view, opened };
}

async function drawn(name: "chevronDown" | "chevronUp" | "chevronRight" | "terminal" | "check" | "alert", size: number): Promise<string> {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const icon = await mount(<Icon name={name} size={size} />);
  const html = icon.host.innerHTML;
  await icon.unmount();
  return html;
}

const has = (root: ParentNode | null | undefined, selector: string): boolean => (root?.querySelector(selector) ?? null) !== null;
const icons = (root: Element | null | undefined) => [...root?.querySelectorAll("svg") ?? []].map((svg) => svg.outerHTML);
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((node) => node.textContent);
const hiddenNames = (root: ParentNode): (string | null)[] | null => has(root, ".attached-files") ? texts(root, ".attached-files .picture-name") : null;
const used = (id: string, name: string, input: unknown): ContentBlock => ({ type: "tool_use", id, name, input });
const result = (id: string, content: ToolResultContent, is_error = false): ContentBlock => ({ type: "tool_result", tool_use_id: id, content, is_error });
const picture = (data = PNG): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const thought = (thinking: string): ContentBlock => ({ type: "thinking", thinking });

test("reasoning is folded into a chip that opens and closes, says it is thinking while the reply streams, and says so when the provider hid it", async () => {
  const view = await body([thought("Weighing it.")]);
  const chip = () => view.host.querySelector<HTMLButtonElement>(".reasoning button.chip");
  expect([chip()?.textContent, chip()?.getAttribute("aria-expanded"), icons(chip()), has(view.host, ".reasoning-text")]).toEqual(["Reasoning", "false", [await drawn("chevronRight", 14)], false]);
  await click(chip());
  expect([chip()?.getAttribute("aria-expanded"), icons(chip()), view.host.querySelector(".reasoning-text")?.textContent]).toEqual(["true", [await drawn("chevronDown", 14)], "Weighing it."]);
  await click(chip());
  expect([chip()?.getAttribute("aria-expanded"), has(view.host, ".reasoning-text")]).toEqual(["false", false]);

  expect((await body([thought("Weighing it.")], { live: true })).host.querySelector(".reasoning button.chip")?.textContent).toBe("Thinking…");
  const hidden = await body([{ type: "redacted_thinking", data: "sealed" }]);
  expect([hidden.host.querySelector(".chip.static")?.textContent, has(hidden.host, "button")]).toEqual(["Reasoning hidden by provider", false]);
});

test("a tool call is a chip with the tool's name, its first argument and how it went, that opens on what went in and what came out", async () => {
  const view = await body([used("t1", "read_file", { path: "notes.md", limit: 3 }), result("t1", "line one")]);
  const head = () => view.host.querySelector<HTMLButtonElement>(".tool-head");
  expect([has(view.host, ".activity-head"), view.host.querySelector(".tool")?.className, head()?.getAttribute("aria-expanded"), head()?.textContent, has(view.host, ".tool-body")]).toEqual([false, "tool ", "false", "read_filenotes.mdDone", false]);
  expect(icons(head())).toEqual([await drawn("terminal", 14), await drawn("check", 14), await drawn("chevronDown", 14)]);
  await click(head());
  expect([view.host.querySelector(".tool")?.className, head()?.getAttribute("aria-expanded"), icons(head()).at(-1)]).toEqual(["tool open", "true", await drawn("chevronUp", 14)]);
  expect([texts(view.host, ".tool-label"), texts(view.host, ".tool-body pre"), has(view.host, ".tool-body pre.chat-log"), has(view.host, ".tool-body .images")]).toEqual([["Input", "Output"], ["path: notes.md\nlimit: 3", "line one"], false, false]);
  await click(head());
  expect(view.host.querySelector(".tool-body") === null).toBe(true);

  const running = await body([used("t2", "search", { query: "tide" })]);
  expect([running.host.querySelector(".tool-head")?.textContent, running.host.querySelector(".tool-head .spinner")?.getAttribute("aria-label"), has(running.host, ".tool-status")]).toEqual(["searchtide", "Running", false]);
  await click(running.host.querySelector(".tool-head"));
  expect(texts(running.host, ".tool-label")).toEqual(["Input", "Running…"]);

  const failed = await body([used("t3", "write_file", {}), result("t3", "disk full", true)]);
  expect([has(failed.host, ".tool-summary"), has(failed.host, ".tool-head .spinner"), failed.host.querySelector(".tool-status")?.className, failed.host.querySelector(".tool-status")?.textContent, icons(failed.host.querySelector(".tool-status"))]).toEqual([false, false, "tool-status error", "Failed", [await drawn("alert", 14)]]);
  await click(failed.host.querySelector(".tool-head"));
  expect([texts(failed.host, ".tool-label"), texts(failed.host, ".tool-body pre")]).toEqual([["Error"], ["disk full"]]);

  const quiet = await body([used("t4", "touch", { path: "a.md" }), result("t4", "")]);
  await click(quiet.host.querySelector(".tool-head"));
  expect(texts(quiet.host, ".tool-body pre")).toEqual(["path: a.md", "(no output)"]);
});

test("a call is open while it is being written, follows its newest line, and folds up once it runs", async () => {
  const { MessageBody } = await import("../../src/browser/chat/Message.tsx");
  const { defaultViews } = await import("../../src/browser/preferences.ts");
  const element = (command: string, writing?: string) => <MessageBody message={{ content: "", content_blocks: [used("t1", "bash", { command })], images: [] }} display={defaultViews()} openImage={() => {}} live writing={writing} />;
  const view = await mount(element("echo", "t1"));
  const pre = () => view.host.querySelector<HTMLPreElement>(".tool-body pre");
  expect([view.host.querySelector(".tool")?.className, view.host.querySelector(".tool-head .spinner")?.getAttribute("aria-label"), texts(view.host, ".tool-label"), pre()?.textContent]).toEqual(["tool open", "Writing", ["Input", "Writing…"], "command: echo"]);

  const box = pre();
  if (box === null) throw new Error("no command is shown");
  let height = 500;
  Object.defineProperties(box, { scrollHeight: { get: () => height }, clientHeight: { value: 320 } });
  await view.update(element("echo one", "t1"));
  expect(box.scrollTop).toBe(500);
  box.scrollTop = 40;
  box.dispatchEvent(new Event("scroll", { bubbles: true }));
  height = 600;
  await view.update(element("echo one two", "t1"));
  expect([pre() === box, box.scrollTop], "scrolled up to read, so it stays there").toEqual([true, 40]);

  await view.update(element("echo one two"));
  expect([view.host.querySelector(".tool")?.className, view.host.querySelector(".tool-head .spinner")?.getAttribute("aria-label"), has(view.host, ".tool-body")]).toEqual(["tool ", "Running", false]);
});

test("pictures a tool gave back are shown in the open chip, numbered after the tool, and open full size", async () => {
  const two = await body([used("s1", "snap", { url: "https://example.test" }), result("s1", [{ type: "text", text: "two shots" }, picture(), picture("iVBORw0KGgoB")])]);
  await click(two.host.querySelector(".tool-head"));
  expect([...two.host.querySelectorAll(".tool-body .images button")].map((thumb) => thumb.getAttribute("aria-label"))).toEqual(["Open snap image 1", "Open snap image 2"]);
  await click(button(two.host, "Open snap image 2"));
  expect(two.opened).toEqual([[`data:image/png;base64,iVBORw0KGgoB`, "snap image 2"]]);

  const one = await body([used("s2", "snap", {}), result("s2", [picture()])]);
  await click(one.host.querySelector(".tool-head"));
  expect([...one.host.querySelectorAll(".tool-body .images img")].map((image) => [image.getAttribute("src"), image.getAttribute("alt")])).toEqual([[`data:image/png;base64,${PNG}`, "snap image 1"]]);
});

test("pictures the daemon gave a link for load from it, wherever they are in a message", async () => {
  const url = (name: string) => `/api/threads/ada/main/pictures/${name.repeat(64)}.png`;
  const linked = (name: string): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "", url: url(name) } });
  const shown = await body([used("s1", "snap", {}), result("s1", [linked("a")]), linked("b")], { images: [{ path: "/tmp/cat.png", url: url("c") }] });
  await click(shown.host.querySelector(".tool-head"));
  expect([...shown.host.querySelectorAll("img")].map((image) => [image.getAttribute("src"), image.getAttribute("loading")])).toEqual([[url("a"), "lazy"], [url("b"), "lazy"], [url("c"), "lazy"]]);
  const sent = await body([{ type: "text", text: "![[lamp.png]]" }], { embeds: true, images: [{ path: `/sent/${"d".repeat(64)}.png`, embed: "lamp.png", url: url("e") }] });
  expect([...sent.host.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([url("e")]);
});

const LOG = [
  "2026-11-10 Tue 09:05  ada: hello there  m_42",
  "▶ 2026-11-10 Tue 09:06  you: the match  m_43 (thread story)",
  "2026-11-10 Tue 09:07  ada: again  m_42",
  "(1 more)",
].join("\n");

interface Copy { thread: string; segment: number | null; excluded: boolean }

function segments(found: Record<string, Copy[]>) {
  const asked: Record<string, unknown>[] = [];
  let hold = false;
  const held: Record<string, unknown>[] = [];
  app.answer((request) => {
    if (request["name"] !== "segments") return undefined;
    const args = request["args"] as { action: string; index?: number; thread?: string };
    asked.push(args);
    if (args.action === "find") return { character: "ada", found: Object.entries(found).map(([msg_id, copies]) => ({ msg_id, copies })) };
    const copy = Object.values(found).flat().find((each) => each.thread === args.thread && each.segment === args.index);
    if (copy !== undefined) copy.excluded = args.action === "exclude";
    const changed = { character: "ada", thread: args.thread, action: args.action, segment: { index: args.index, first_message_at: AT, last_message_at: AT, compacted_at: AT, turn_count: 1, excluded: copy?.excluded ?? false, label: null, note: null, memory_before: null, memory_after: null, handover: null } };
    if (hold) { held.push({ ...request, changed }); return HOLD; }
    return changed;
  });
  return {
    asked,
    hold: () => { hold = true; },
    release: async () => {
      await acting(async () => {
        for (const request of held.splice(0)) {
          app.socket().receive({ type: "command_output", rid: request["rid"], name: "segments", data: request["changed"] });
          app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" });
        }
        await Bun.sleep(10);
      });
    },
  };
}

async function chatLog(output: string) {
  const view = await body([used("c1", "search_chat_logs", { query: "hello" }), result("c1", output)]);
  await click(view.host.querySelector(".tool-head"));
  await settle();
  return { ...view, log: () => view.host.querySelector(".tool-body pre.chat-log") };
}

const copies = (root: ParentNode) => [...root.querySelectorAll(".message-copy")].map((copy) => [copy.className, copy.textContent]);
const actions = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>(".message-copy-action")].map((action) => [action.getAttribute("aria-label"), action.disabled]);

test("a chat log a tool found says which segment each message is in, and a segment can be left out of search and put back from there", async () => {
  const daemon = segments({ m_42: [{ thread: "story", segment: 3, excluded: false }, { thread: "side", segment: null, excluded: false }], m_43: [{ thread: "story", segment: 4, excluded: true }] });
  const view = await chatLog(LOG);
  expect(daemon.asked).toEqual([{ action: "find", msg_ids: ["m_42", "m_43"] }]);
  const [first, second, third, fourth] = LOG.split("\n");
  expect(view.log()?.textContent).toBe(`${String(first)}story segment 3Excludeside, not compacted\n${String(second)}story segment 4, excludedInclude\n${String(third)}story segment 3Excludeside, not compacted\n${String(fourth)}`);
  expect(copies(view.host).slice(0, 3)).toEqual([["message-copy", "story segment 3Exclude"], ["message-copy", "side, not compacted"], ["message-copy excluded", "story segment 4, excludedInclude"]]);
  expect(actions(view.host)).toEqual([["Exclude story segment 3 from search", false], ["Include story segment 4 in search", false], ["Exclude story segment 3 from search", false]]);

  daemon.hold();
  await click(button(view.host, "Exclude story segment 3 from search"));
  expect(daemon.asked.at(-1)).toEqual({ action: "exclude", index: 3, thread: "story" });
  expect(actions(view.host).map(([, disabled]) => disabled)).toEqual([true, true, true]);
  await daemon.release();
  expect(daemon.asked.at(-1)).toEqual({ action: "find", msg_ids: ["m_42", "m_43"] });
  expect([copies(view.host)[0], actions(view.host)[0]]).toEqual([["message-copy excluded", "story segment 3, excludedInclude"], ["Include story segment 3 in search", false]]);

  await click(button(view.host, "Include story segment 4 in search"));
  await daemon.release();
  expect(daemon.asked.at(-2)).toEqual({ action: "include", index: 4, thread: "story" });
  expect(copies(view.host)[2]).toEqual(["message-copy", "story segment 4Exclude"]);
});

test("a chat log with one message asks for that one, a chat log with none asks for nothing, and only a chat log that came back whole is read as one", async () => {
  const daemon = segments({ m_7: [{ thread: "story", segment: 1, excluded: false }] });
  const one = await chatLog("2026-11-10 Tue 09:05  ada: alone  m_7");
  expect([daemon.asked, copies(one.host)]).toEqual([[{ action: "find", msg_ids: ["m_7"] }], [["message-copy", "story segment 1Exclude"]]]);

  const none = await chatLog("No messages matched.\nTry other words.");
  expect([none.log()?.textContent, daemon.asked.length]).toEqual(["No messages matched.\nTry other words.", 1]);

  const failed = await body([used("c2", "read_chat_logs", {}), result("c2", "2026-11-10 Tue 09:05  ada: alone  m_7", true)]);
  await click(failed.host.querySelector(".tool-head"));
  const empty = await body([used("c3", "chat_logs", {}), result("c3", "")]);
  await click(empty.host.querySelector(".tool-head"));
  expect([has(failed.host, ".chat-log"), texts(failed.host, ".tool-body pre"), has(empty.host, ".chat-log"), texts(empty.host, ".tool-body pre")]).toEqual([false, ["2026-11-10 Tue 09:05  ada: alone  m_7"], false, ["(no output)"]]);
});

const BUSY = [thought("First, a look."), used("a1", "read_file", { path: "a.md" }), result("a1", "A"), used("a2", "grep", { pattern: "x" }), result("a2", "boom", true), { type: "text" as const, text: "Done." }];

test("steps taken one after another are folded together under what was done, how many failed, and whether it is still working", async () => {
  const view = await body(BUSY);
  const head = () => view.host.querySelector<HTMLButtonElement>(".activity-head");
  expect([view.host.querySelector(".activity")?.className, head()?.getAttribute("aria-expanded"), view.host.querySelector(".activity-label")?.textContent, view.host.querySelector(".activity-detail")?.textContent, view.host.querySelector(".activity-head .tool-status")?.textContent, has(head(), ".spinner"), has(view.host, ".activity-steps")]).toEqual(["activity ", "false", "Reasoned and used 2 tools", "read_file, grep", "1 failed", false, false]);
  expect(icons(head())).toEqual([await drawn("chevronRight", 14), await drawn("alert", 14)]);
  await click(head());
  expect([view.host.querySelector(".activity")?.className, head()?.getAttribute("aria-expanded"), icons(head())[0], [...view.host.querySelector(".activity-steps")?.children ?? []].map((step) => step.className)]).toEqual(["activity open", "true", await drawn("chevronDown", 14), ["reasoning", "tool ", "tool "]]);
  await click(head());
  expect(view.host.querySelector(".activity-steps") === null).toBe(true);

  const alone = await body([thought("One.")]);
  expect([alone.host.querySelector(".activity")?.classList.contains("single"), view.host.querySelector(".activity")?.classList.contains("single"), has(alone.host, ".activity-head")]).toEqual([true, false, false]);
  const pondering = await body([thought("One."), thought("Two.")], { expanded: true });
  expect([pondering.host.querySelector(".activity-label")?.textContent, has(pondering.host, ".activity-detail"), has(pondering.host, ".activity-head .tool-status"), has(pondering.host, ".activity-head .spinner"), texts(pondering.host, ".activity-steps .chip")]).toEqual(["Reasoning", false, false, false, ["Reasoning", "Reasoning"]]);
  const working = await body([thought("One."), thought("Two.")], { live: true, expanded: true });
  expect([working.host.querySelector(".activity-label")?.textContent, working.host.querySelector(".activity-head .spinner")?.getAttribute("aria-label"), texts(working.host, ".activity-steps .chip")]).toEqual(["Thinking…", "Working", ["Reasoning", "Thinking…"]]);
});

test("only the newest part of a reply on its way is drawn as streaming, and a saved reply's words are plain", async () => {
  const parts = [{ type: "text" as const, text: "One." }, thought("Hmm."), { type: "text" as const, text: "Two." }];
  const streaming = await body(parts, { live: true });
  expect([[...streaming.host.querySelectorAll(":scope > .prose")].map((prose) => [prose.className, prose.textContent]), texts(streaming.host, ".chip")]).toEqual([[["prose", "One."], ["prose streaming-text", "Two."]], ["Reasoning"]]);
  const saved = await body(parts);
  expect([...saved.host.querySelectorAll(":scope > .prose")].map((prose) => prose.className)).toEqual(["prose", "prose"]);
  const plain = await body([], { content: "Just words." });
  expect([...plain.host.querySelectorAll(":scope > .prose")].map((prose) => [prose.className, prose.textContent])).toEqual([["prose", "Just words."]]);
});

test("reasoning and tool calls each go when they are turned off, a picture leaves its name, and the words stay", async () => {
  const parts = [thought("Hmm."), { type: "text" as const, text: "Words." }, used("v1", "look", { at: "here" }), result("v1", "seen"), picture()];
  const shown = async (display: Partial<ViewValues>) => {
    const view = await body(parts, { display });
    return [view.host.querySelector(".reasoning") !== null, view.host.querySelector(".tool") !== null, [...view.host.querySelectorAll(".images .image-thumb")].map((thumb) => thumb.getAttribute("aria-label")), hiddenNames(view.host), texts(view.host, ":scope > .prose")];
  };
  expect(await shown({})).toEqual([true, true, ["Open Image"], null, ["Words."]]);
  expect(await shown({ thinking: "off" })).toEqual([false, true, ["Open Image"], null, ["Words."]]);
  expect(await shown({ tools: "off" })).toEqual([true, false, ["Open Image"], null, ["Words."]]);
  expect(await shown({ images: "off" })).toEqual([true, true, [], ["Image"], ["Words."]]);
});

test("a picture a tool returned is shown in the opened call, or named there when pictures are off", async () => {
  const parts = [used("v1", "look", { at: "here" }), { ...result("v1", "seen"), content: [{ type: "text" as const, text: "seen" }, picture(), picture()] }];
  const opened = async (display: Partial<ViewValues>) => {
    const view = await body(parts, { display });
    await click(view.host.querySelector(".tool-head"));
    const card = view.host.querySelector<HTMLElement>(".tool-body") ?? view.host;
    return [[...card.querySelectorAll(".image-thumb")].map((thumb) => thumb.getAttribute("aria-label")), hiddenNames(card)];
  };
  expect(await opened({})).toEqual([["Open look image 1", "Open look image 2"], null]);
  expect(await opened({ images: "off" })).toEqual([[], ["look image 1", "look image 2"]]);
});

test("pictures that came with a message are shown after it by caption or file name, open full size, and leave their names when pictures are off", async () => {
  const images: ImageRef[] = [{ path: "/p.png", data: PNG, caption: "a lamp" }, { path: "pics\\cat.png", data: PNG }, { path: "/broken.png", data: "not base64!" }, { path: "/cache/ab12.png", name: "garden.png", data: PNG }];
  const view = await body([{ type: "text", text: "Look." }], { images });
  expect([...view.host.querySelectorAll(":scope > .images .image-thumb")].map((thumb) => thumb.getAttribute("aria-label"))).toEqual(["Open a lamp", "Open cat.png", "Open garden.png"]);
  await click(button(view.host, "Open cat.png"));
  expect(view.opened).toEqual([[`data:image/png;base64,${PNG}`, "cat.png"]]);
  const off = await body([], { images, display: { images: "off" } });
  expect([has(off.host, ".images"), hiddenNames(off.host)]).toEqual([false, ["a lamp", "cat.png", "garden.png"]]);
});

test("files that came with a message are named after it, pictures turned off or not, and never drawn as pictures", async () => {
  const images: ImageRef[] = [{ path: "/cache/ab12.pdf", name: "plan.pdf", file: true, data: PNG }, { path: "/cache/cd34", file: true }, { path: "/p.png", data: PNG, caption: "a lamp" }];
  const named = (view: Awaited<ReturnType<typeof body>>) => [...view.host.querySelectorAll(":scope > .attached-files .attached-file")].map((file) => [file.getAttribute("title"), file.textContent, file.querySelector("svg")?.getAttribute("width")]);
  const view = await body([{ type: "text", text: "Read these." }], { images });
  expect(named(view)).toEqual([["plan.pdf", "plan.pdf", "14"], ["cd34", "cd34", "14"]]);
  expect([...view.host.querySelectorAll(".image-thumb")].map((thumb) => thumb.getAttribute("aria-label"))).toEqual(["Open a lamp"]);
  expect(named(await body([], { images, display: { images: "off" } }))).toHaveLength(2);
  expect((await body([], { images: images.slice(2) })).host.querySelector(".attached-files") === null).toBe(true);
});

const SENT: ImageRef[] = [
  { path: "/data/media/ada/sent/abc.png", embed: "![[cat.png]]", name: "cat.png", data: PNG },
  { path: "/data/media/ada/sent/def.png", embed: "![[dog.png]]", name: "dog.png", data: PNG },
];

test("pictures a reply sent are drawn where its words put them, the rest after it, and by name alone when pictures are off", async () => {
  const words = [{ type: "text" as const, text: "Look: ![[cat.png]]" }];
  const placed = await body(words, { images: SENT, embeds: true });
  expect([...placed.host.querySelectorAll("button.picture")].map((shown) => [shown.closest(".prose") !== null, shown.getAttribute("aria-label")])).toEqual([[true, "Open cat.png"], [false, "Open dog.png"]]);
  expect(placed.host.querySelector(".image-thumb") === null).toBe(true);
  await click(button(placed.host, "Open cat.png"));
  expect(placed.opened).toEqual([["/api/pictures/abc.png", "cat.png"]]);

  const clip: ImageRef = { path: "/data/media/ada/sent/fed.mp4", embed: "![[clip.mp4]]", caption: "a clip", data: PNG };
  const song: ImageRef = { path: "/data/media/ada/sent/ace.mp3", embed: "![[song.mp3]]", name: "song.mp3" };
  const named = await body(words, { images: [...SENT, clip, song], embeds: true, display: { images: "off" } });
  expect([has(named.host, "button.picture"), has(named.host, "audio"), texts(named.host, ".prose .picture-name"), hiddenNames(named.host)]).toEqual([false, false, ["cat.png"], ["dog.png", "a clip", "song.mp3"]]);
  expect(await iconsIn(named.host)).toEqual(["image 14", "image 14", "video 14", "audio 14"]);

  const asked = await body(words, { images: SENT });
  expect([has(asked.host, "button.picture"), texts(asked.host, ":scope > .prose"), [...asked.host.querySelectorAll(".image-thumb")].map((thumb) => thumb.getAttribute("aria-label"))]).toEqual([false, ["Look: ![[cat.png]]"], ["Open cat.png", "Open dog.png"]]);
});
