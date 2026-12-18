import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { Message } from "../../src/protocol/types.ts";
import { catalogue, connect, LISTING, type FakeSocket } from "./daemon.ts";
import { useDom } from "./dom.ts";

const lasting: (() => void)[] = [];
let socket: FakeSocket;
let answer: (request: Record<string, unknown>) => unknown = catalogue;

useDom("http://shore.test:7340/workspace/ada/story", {
  start: async () => {
    Object.assign(globalThis, { SHORE_WEB_CONTRACT: "c1", SHORE_WEB_PROTOCOL: 2 });
    const state = await import("../../src/browser/app/state.ts");
    socket = await connect(state.workspace.connection, lasting, (request) => answer(request));
  },
  stop: async () => {
    const state = await import("../../src/browser/app/state.ts");
    state.workspace.connection.stop();
    for (const restore of lasting.splice(0).reverse()) restore();
    for (const key of ["SHORE_WEB_CONTRACT", "SHORE_WEB_PROTOCOL"]) Reflect.deleteProperty(globalThis, key);
  },
});

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  answer = catalogue;
  localStorage.clear();
});

async function load() {
  const [state, actions, { toasts }] = await Promise.all([import("../../src/browser/app/state.ts"), import("../../src/browser/chat/actions.ts"), import("../../src/browser/ui/toast.tsx")]);
  const shown = spyOn(toasts, "show");
  restores.push(() => { shown.mockRestore(); });
  return { state, actions, toasts: () => shown.mock.calls.map(([text, tone]) => [text, tone ?? "info"]) };
}

const message = (alt: number, count: number): Message => ({ msg_id: "m_1", role: "assistant", content: "x", images: [], content_blocks: [], timestamp: "2026-11-10T00:00:00Z", alt_index: alt, alt_count: count });
const sentSince = (before: number) => socket.sent.slice(before);
const choice = { ref: "m_1", alt_index: 1, position: 2, alt_count: 2, content: "y" };

describe("swiping between a reply's versions", () => {
  test("moves to the version asked for and says what happened to the workspace", async () => {
    const { actions, toasts } = await load();
    answer = (request) => request["name"] === "alt" ? { ...choice, workspace: { restored: ["notes.md"], skipped: [] } } : catalogue(request);
    const before = socket.sent.length;
    await actions.swipe(message(0, 2), "next", true);
    expect(sentSince(before)).toMatchObject([{ type: "command", name: "alt", args: { ref: "m_1", direction: "next" } }]);
    expect(toasts()).toEqual([["Restored 1 workspace file", "info"]]);
    answer = (request) => request["name"] === "alt" ? choice : catalogue(request);
    await actions.swipe(message(1, 2), "prev", false);
    expect(sentSince(before).at(-1)).toMatchObject({ name: "alt", args: { direction: "prev" } });
    expect(toasts()).toHaveLength(1);
  });

  test("goes nowhere before the first version or past the last of an older reply", async () => {
    const { actions } = await load();
    const before = socket.sent.length;
    await actions.swipe(message(0, 2), "prev", true);
    await actions.swipe(message(1, 2), "next", false);
    expect(sentSince(before)).toEqual([]);
  });

  test("past the last version of the newest reply asks for a new one, streamed unless streaming is off", async () => {
    const { actions, state } = await load();
    for (const [stored, stream] of [[null, true], ["false", false]] as const) {
      if (stored !== null) localStorage.setItem(state.STREAM_KEY, stored);
      const before = socket.sent.length;
      const swiping = actions.swipe(message(1, 2), "next", true);
      await Bun.sleep(1);
      const regen = sentSince(before).find((request) => request["type"] === "regen");
      expect(regen).toMatchObject({ type: "regen", stream });
      socket.receive({ type: "request_finished", rid: regen?.["rid"], outcome: "completed" });
      await swiping;
    }
  });

  test("a note about the workspace shows only when there is one", async () => {
    const { actions, toasts } = await load();
    actions.showWorkspaceNote(undefined);
    actions.showWorkspaceNote({ restored: [], skipped: [] });
    expect(toasts()).toEqual([]);
    actions.showWorkspaceNote({ restored: [], skipped: [], kept: "later_turns" });
    expect(toasts()).toEqual([["Workspace files kept (referenced by later turns)", "info"]]);
  });
});

describe("thread actions", () => {
  const story = { id: "story", label: "The story", created_at: "2026-11-01T00:00:00Z", current: true, unread: 2 };
  const side = { id: "side", created_at: "2026-11-01T00:00:00Z", current: false, unread: 3, waiting: true };
  const threads = [story, side];

  test("marking a thread done clears its count and takes it off the waiting ones at once, and relists with the reason when it fails", async () => {
    const { actions, state, toasts } = await load();
    state.workspace.noteThreads(threads);
    answer = (request) => request["name"] === "mark_thread_read" ? { character: "ada", thread: "side", unread: 0 } : catalogue(request);
    const before = socket.sent.length;
    const marking = actions.markDone({ id: "side" });
    expect(state.workspace.getSnapshot().threads.map((thread) => [thread.unread, thread.waiting === true])).toEqual([[2, false], [0, false]]);
    expect(await marking).toBe(true);
    expect(sentSince(before)).toMatchObject([{ name: "mark_thread_read", args: { name: "side", done: true } }]);
    expect(toasts()).toEqual([]);
    answer = (request) => { if (request["name"] === "mark_thread_read") throw new Error("read failed"); return catalogue(request); };
    const failed = socket.sent.length;
    expect(await actions.markDone({ id: "side" })).toBe(false);
    expect(sentSince(failed).map((request) => request["name"])).toEqual(["mark_thread_read", "list_threads"]);
    expect(toasts()).toEqual([["read failed", "error"]]);
  });

  test("marking a thread as waiting says so, or says why it couldn't", async () => {
    const { actions, toasts } = await load();
    answer = (request) => request["name"] === "mark_thread_later" ? { character: "ada", thread: "side", unread: 0, waiting: true } : catalogue(request);
    const before = socket.sent.length;
    await actions.markWaiting({ id: "side" });
    expect(sentSince(before)).toMatchObject([{ name: "mark_thread_later", args: { name: "side" } }]);
    expect(toasts()).toEqual([["Marked as waiting for you", "info"]]);
    answer = (request) => { if (request["name"] === "mark_thread_later") throw new Error("later failed"); return catalogue(request); };
    await actions.markWaiting({ id: "side" });
    expect(toasts().slice(1)).toEqual([["later failed", "error"]]);
  });

  test("hiding a thread shows the daemon's listing and says where the thread went, showing it again says nothing, and a failure relists with the reason", async () => {
    const { actions, state, toasts } = await load();
    const hidden = { ...LISTING, threads: [{ ...side, hidden: "2026-11-27T10:00:00Z" }, story] };
    answer = (request) => request["name"] === "thread_hide" ? (request["args"] as { hidden: boolean }).hidden ? hidden : { ...LISTING, threads } : catalogue(request);
    const before = socket.sent.length;
    const kept = () => state.workspace.getSnapshot().threads.map((thread) => [thread.id, thread.hidden !== undefined]);
    await actions.hideThread(side, true);
    expect([kept(), toasts()]).toEqual([[["side", true], ["story", false]], [["Moved “side” to Hidden", "info"]]]);
    await actions.hideThread(side, false);
    expect([kept(), toasts().length]).toEqual([[["story", false], ["side", false]], 1]);
    expect(sentSince(before).map((request) => request["args"])).toEqual([{ name: "side", hidden: true }, { name: "side", hidden: false }]);
    answer = (request) => { if (request["name"] === "thread_hide") throw new Error("hide failed"); return catalogue(request); };
    const failed = socket.sent.length;
    await actions.hideThread(side, true);
    expect([sentSince(failed).map((request) => request["name"]), toasts().slice(1)]).toEqual([["thread_hide", "list_threads"], [["hide failed", "error"]]]);
  });

  test("pinning a thread shows the daemon's listing, or relists with the reason", async () => {
    const { actions, state, toasts } = await load();
    const pinned = { ...LISTING, threads: [{ ...side, pinned: "2026-11-27T10:00:00Z" }, story] };
    answer = (request) => request["name"] === "thread_pin" ? pinned : catalogue(request);
    const before = socket.sent.length;
    expect(await actions.pinThread({ id: "side" }, true)).toBe(true);
    expect(sentSince(before)).toMatchObject([{ name: "thread_pin", args: { name: "side", pinned: true } }]);
    expect([state.workspace.getSnapshot().threads.find((thread) => thread.id === "side")?.pinned, toasts()]).toEqual(["2026-11-27T10:00:00Z", []]);
    answer = (request) => { if (request["name"] === "thread_pin") throw new Error("pin failed"); return catalogue(request); };
    const failed = socket.sent.length;
    expect(await actions.pinThread(side, false)).toBe(false);
    expect(sentSince(failed).map((request) => [request["name"], request["args"]])).toEqual([["thread_pin", { name: "side", pinned: false }], ["list_threads", {}]]);
    expect(toasts().at(-1)).toEqual(["pin failed", "error"]);
  });

  test("moving a thread into a project or out of one shows the daemon's listing", async () => {
    const { actions, state } = await load();
    const moved = { ...LISTING, threads: [{ ...side, project: "stories" }, story] };
    answer = (request) => request["name"] === "thread_project" ? moved : catalogue(request);
    const before = socket.sent.length;
    await actions.moveThread({ id: "side" }, "stories");
    expect(sentSince(before)).toMatchObject([{ name: "thread_project", args: { name: "side", project: "stories" } }]);
    expect(state.workspace.getSnapshot().threads.find((thread) => thread.id === "side")?.project).toBe("stories");
    answer = (request) => request["name"] === "thread_project" ? { ...LISTING, threads } : catalogue(request);
    const after = socket.sent.length;
    await actions.moveThread({ id: "side" }, null);
    expect(sentSince(after)).toMatchObject([{ name: "thread_project", args: { name: "side", project: null } }]);
    expect(state.workspace.getSnapshot().threads.find((thread) => thread.id === "side")).not.toHaveProperty("project");
  });

  test("unarchiving a thread shows the daemon's listing, or relists with the reason", async () => {
    const { actions, state, toasts } = await load();
    state.workspace.applyThreadListing({ ...LISTING, threads: [{ ...side, archived: "2026-11-27T10:00:00Z" }, story] });
    answer = (request) => request["name"] === "unarchive_thread" ? { ...LISTING, threads } : catalogue(request);
    await actions.unarchiveThread(side);
    expect(state.workspace.getSnapshot().threads.find((thread) => thread.id === "side")).not.toHaveProperty("archived");
    answer = (request) => { if (request["name"] === "unarchive_thread") throw new Error("unarchive failed"); return catalogue(request); };
    const failed = socket.sent.length;
    await actions.unarchiveThread(side);
    expect(sentSince(failed).map((request) => [request["name"], request["args"]])).toEqual([["unarchive_thread", { name: "side" }], ["list_threads", {}]]);
    expect(toasts()).toEqual([["unarchive failed", "error"]]);
  });

  test("unarchiving a thread says so when it brings an archived project back with it", async () => {
    const { actions, state, toasts } = await load();
    const projects = [{ id: "stories", name: "Stories", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [], archived: "2026-11-27T10:00:00Z" }, { id: "tales", name: "Tales", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] }];
    state.workspace.noteProjects(projects);
    restores.push(() => { state.workspace.noteProjects([]); });
    answer = (request) => request["name"] === "unarchive_thread" ? { ...LISTING, threads } : catalogue(request);
    const gone = { ...side, archived: "2026-11-27T10:00:00Z" };
    for (const project of ["tales", "nowhere", undefined]) await actions.unarchiveThread({ ...gone, ...(project === undefined ? {} : { project }) });
    expect(toasts()).toEqual([]);
    await actions.unarchiveThread({ ...gone, label: "The lamp", project: "stories" });
    expect(toasts()).toEqual([["Unarchived “The lamp” and its project, Stories", "info"]]);
  });

  test("unarchiving the open thread follows it when it gets its old name back, and leaves it be when it keeps its dated name or isn't open", async () => {
    const { actions, state } = await load();
    const opened: string[] = [];
    const open = spyOn(state.workspace, "openThread").mockImplementation(async (name) => { await Promise.resolve(); opened.push(name); });
    restores.push(() => { open.mockRestore(); });
    const aside = { ...side, id: "side.2026-11-27", label: "side", archived: "2026-11-27T10:00:00Z", archived_name: "side" };
    const kept = { ...side, id: "side.2026-11-27", label: "side" };
    const viewing = spyOn(state.workspace, "getSnapshot").mockReturnValue({ ...state.workspace.getSnapshot(), thread: "side.2026-11-27" });
    answer = (request) => request["name"] === "unarchive_thread" ? { ...LISTING, threads: [kept, story] } : catalogue(request);
    await actions.unarchiveThread(aside);
    expect(opened, "it kept its dated name").toEqual([]);
    answer = (request) => request["name"] === "unarchive_thread" ? { ...LISTING, threads: [side, story] } : catalogue(request);
    await actions.unarchiveThread(aside);
    expect(opened, "it got its old name back").toEqual(["side"]);
    viewing.mockRestore();
    await actions.unarchiveThread(aside);
    expect(opened, "another thread is open").toEqual(["side"]);
  });
});
