import { describe, expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const summary = (index: number, extra: Record<string, unknown> = {}) => ({
  index, first_message_at: "2026-11-01T00:00:00Z", last_message_at: "2026-11-02T00:00:00Z", compacted_at: "2026-11-03T00:00:00Z", turn_count: 12, excluded: false,
  label: null, note: null, memory_before: null, memory_after: null, ...extra,
});
const settle = async () => { await acting(() => Bun.sleep(5)); };
const thread = (id: string, label?: string) => ({ id, created_at: "2026-11-01T00:00:00Z", compaction: true, home: id === "main", current: false, ...(label === undefined ? {} : { label }) });
const THREADS = [thread("main", "Home"), thread("story")];
const listing = (name: string, segments: unknown[]) => ({ character: "ada", thread: name, count: segments.length, segments });
const askedFor = (since: number) => app.sent(since).filter((request) => request["name"] === "segments").map((request) => request["args"]);
const segmentRows = (host: HTMLElement) => [...host.querySelectorAll(".segment")].map((segment) => [segment.querySelector(".setting-label")?.textContent, segment.querySelector(".setting-description")?.textContent]);
const page = async () => (await import("../../src/browser/settings/Segments.tsx")).SegmentsPage;

describe("the segments page", () => {
  test("needs a character and a connection, then lists the open thread's segments, newest first, with their labels, notes and dates", async () => {
    const SegmentsPage = await page();
    const { formatTime } = await import("../../src/browser/settings/shared.tsx");
    const snapshot = { ...app.state().workspace.getSnapshot(), threads: THREADS };
    const before = app.socket().sent.length;
    const none = await mount(<SegmentsPage state={{ ...snapshot, character: null }} />);
    await mount(<SegmentsPage state={{ ...snapshot, character: "ada", status: "reconnecting" }} />);
    await settle();
    expect(none.host.textContent).toContain("Choose a character");
    expect(askedFor(before)).toEqual([]);
    app.answer((request) => request["name"] !== "segments" ? undefined : (request["args"] as { thread: string }).thread === "main" ? listing("main", []) : listing("story", [
      summary(1, { label: "The start", note: "keep", excluded: true }),
      summary(2, { last_message_at: "2026-11-05T00:00:00Z" }),
      summary(3, { last_message_at: null, compacted_at: "2026-11-04T00:00:00Z" }),
      summary(4, { last_message_at: "2026-11-05T00:00:00Z" }),
    ]));
    const view = await mount(<SegmentsPage state={{ ...snapshot, character: "ada", thread: "story" }} />);
    await settle();
    expect(askedFor(before), "every thread is asked once").toEqual([{ thread: "main" }, { thread: "story" }]);
    expect(view.host.querySelector("h2")?.textContent).toBe("Segments in ada");
    expect(view.host.querySelector(".settings-description")?.textContent).toBe("When a thread is compacted, its older turns become a segment. The character can search segments for past conversations, unless you exclude one from search.");
    const picker = view.host.querySelector<HTMLSelectElement>("select[aria-label=Thread]");
    expect([picker?.value, [...(picker?.options ?? [])].map((option) => [option.value, option.textContent])]).toEqual(["story", [["", "All threads"], ["story", "story"]]]);
    expect(segmentRows(view.host).map(([label]) => label)).toEqual(["Segment 4", "Segment 2", "Segment 3", "The startexcluded"]);
    const first = view.host.querySelectorAll(".segment")[3];
    expect([first?.className, first?.querySelectorAll(".setting-description")[0]?.textContent, first?.querySelectorAll(".setting-description")[1]?.textContent]).toEqual([
      "segment excluded", `12 turns · ${formatTime("2026-11-01T00:00:00Z")} – ${formatTime("2026-11-02T00:00:00Z")} · compacted ${formatTime("2026-11-03T00:00:00Z")}`, "Note: keep",
    ]);
    expect(view.host.querySelectorAll(".segment")[0]?.querySelectorAll(".setting-description")).toHaveLength(1);
    const asked = app.socket().sent.length;
    const unnamed = await mount(<SegmentsPage state={{ ...snapshot, character: "ada", thread: null, threads: [thread("main", "Home")] }} />);
    await settle();
    expect([askedFor(asked), unnamed.host.querySelector<HTMLSelectElement>("select[aria-label=Thread]")?.value], "the main thread is the open one when none is named").toEqual([[{ thread: "main" }], "main"]);
  });

  test("the thread picker offers only threads with segments and the open one, with archived threads in a group of their own at the end", async () => {
    const SegmentsPage = await page();
    const threads = [thread("main", "Home"), thread("story"), thread("quiet"), { ...thread("old", "Old story"), archived: "2026-11-04T00:00:00Z" }, { ...thread("gone"), archived: "2026-11-05T00:00:00Z" }];
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      const name = (request["args"] as { thread: string }).thread;
      return listing(name, name === "story" || name === "old" ? [summary(1)] : []);
    });
    const view = await mount(<SegmentsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "quiet", threads }} />);
    await settle();
    const picker = view.host.querySelector<HTMLSelectElement>("select[aria-label=Thread]");
    expect([...(picker?.children ?? [])].map((child) => child instanceof HTMLOptGroupElement ? [child.label, [...child.children].map((option) => (option as HTMLOptionElement).value)] : (child as HTMLOptionElement).value)).toEqual(["", "story", "quiet", ["Archived", ["old"]]]);
    expect(view.host.querySelector(".settings-empty")?.textContent).toBe("No segments yet. They appear when a thread is compacted.");
    await type(picker, "old");
    await settle();
    expect(segmentRows(view.host).map(([label]) => label)).toEqual(["Segment 1"]);
  });

  test("all threads lists every thread's segments together, newest first, each saying which thread it is from, and acts on each in its own thread", async () => {
    const SegmentsPage = await page();
    const opened: unknown[][] = [];
    const openSegment = spyOn(app.state().workspace, "openSegment").mockImplementation(async (index) => { await Promise.resolve(); opened.push(["segment", index]); });
    const openThread = spyOn(app.state().workspace, "openThread").mockImplementation(async (name) => { await Promise.resolve(); opened.push(["thread", name]); });
    app.restores.push(() => { openSegment.mockRestore(); openThread.mockRestore(); });
    const changes: unknown[] = [];
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      const args = request["args"] as { action?: string; thread: string };
      if (args.action !== undefined) { changes.push(args); return { character: "ada", thread: args.thread, action: args.action, segment: summary(1) }; }
      return args.thread === "main" ? listing("main", [summary(1)]) : listing("story", [summary(1, { last_message_at: "2026-11-03T00:00:00Z" }), summary(2, { last_message_at: "2026-11-01T00:00:00Z" })]);
    });
    const before = app.socket().sent.length;
    const view = await mount(<SegmentsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: THREADS }} />);
    await settle();
    await type(view.host.querySelector("select[aria-label=Thread]"), "");
    await settle();
    expect(askedFor(before), "choosing all threads asks nothing more").toEqual([{ thread: "main" }, { thread: "story" }]);
    expect(segmentRows(view.host).map(([label, about]) => [label, about?.split(" · ")[0]])).toEqual([["Segment 1", "story"], ["Segment 1", "Home"], ["Segment 2", "story"]]);
    const home = view.host.querySelectorAll<HTMLElement>(".segment")[1];
    const own = view.host.querySelectorAll<HTMLElement>(".segment")[0];
    await click(button(home ?? view.host, "Exclude from search"));
    await settle();
    expect(changes).toEqual([{ action: "exclude", index: 1, thread: "main" }]);
    await click(button(own ?? view.host, "Open in chat"));
    await settle();
    await click(button(view.host.querySelectorAll<HTMLElement>(".segment")[1] ?? view.host, "Open in chat"));
    await settle();
    expect(opened, "a segment in another thread opens that thread first").toEqual([["segment", 1], ["thread", "main"], ["segment", 1]]);
    await type(view.host.querySelector("select[aria-label=Thread]"), "story");
    await settle();
    expect(segmentRows(view.host).map(([, about]) => about?.startsWith("12 turns"))).toEqual([true, true]);
  });

  test("Purge… asks to purge that segment in its own thread, and the list is fetched again once anything is purged, while the page is open", async () => {
    const SegmentsPage = await page();
    const { PURGE_EVENT, PURGED_EVENT } = await import("../../src/browser/chat/purge.tsx");
    const wanted: unknown[] = [];
    const heard = (event: Event) => { wanted.push((event as CustomEvent).detail); };
    addEventListener(PURGE_EVENT, heard);
    app.restores.push(() => { removeEventListener(PURGE_EVENT, heard); });
    app.answer((request) => request["name"] === "segments" ? listing("story", [summary(3)]) : undefined);
    const before = app.socket().sent.length;
    const view = await mount(<SegmentsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: [thread("story")] }} />);
    await settle();
    await click(button(view.host, "Purge…"));
    expect(wanted).toEqual([{ kind: "segment", thread: "story", index: 3 }]);
    await acting(() => { dispatchEvent(new Event(PURGED_EVENT)); });
    await settle();
    expect(askedFor(before)).toEqual([{ thread: "story" }, { thread: "story" }]);
    const removed = spyOn(globalThis, "removeEventListener");
    app.restores.push(() => { removed.mockRestore(); });
    await view.unmount();
    expect(removed.mock.calls.filter(([name]) => name === PURGED_EVENT)).toHaveLength(1);
  });

  test("says when there are no segments yet, or why a thread's could not be listed until another thread is shown, and ignores answers asked for a list of threads since changed", async () => {
    const SegmentsPage = await page();
    const snapshot = { ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: THREADS };
    app.answer((request) => request["name"] === "segments" ? listing("story", []) : undefined);
    const empty = await mount(<SegmentsPage state={snapshot} />);
    await settle();
    expect(empty.host.querySelector(".settings-empty")?.textContent).toBe("No segments yet. They appear when a thread is compacted.");
    app.answer((request) => request["name"] === "segments" ? { character: "ada", thread: "story", action: "exclude", segment: summary(1) } : undefined);
    const odd = await mount(<SegmentsPage state={snapshot} />);
    await settle();
    expect(odd.host.querySelector(".settings-empty")?.textContent, "an answer that is not a listing lists nothing").toBe("No segments yet. They appear when a thread is compacted.");
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      if ((request["args"] as { thread: string }).thread === "story") throw new Error("no index");
      return listing("main", [summary(7)]);
    });
    const failing = await mount(<SegmentsPage state={snapshot} />);
    await settle();
    expect(failing.host.querySelector("[role=alert]")?.textContent).toBe("no index");
    await type(failing.host.querySelector("select[aria-label=Thread]"), "");
    expect(failing.host.querySelector("[role=alert]")?.textContent, "all threads says why one of them could not be listed").toBe("no index");
    await type(failing.host.querySelector("select[aria-label=Thread]"), "main");
    await settle();
    expect([failing.host.querySelector("[role=alert]"), segmentRows(failing.host).map(([label]) => label)]).toEqual([null, ["Segment 7"]]);

    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      return (request["args"] as { thread: string }).thread === "story" ? HOLD : listing("main", [summary(8)]);
    });
    const late = await mount(<SegmentsPage state={snapshot} />);
    await settle();
    const held = app.socket().sent.filter((request) => request["name"] === "segments").at(-1);
    expect(held?.["args"]).toEqual({ thread: "story" });
    app.answer((request) => request["name"] === "segments" ? listing("any", (request["args"] as { thread: string }).thread === "main" ? [summary(8)] : []) : undefined);
    await late.update(<SegmentsPage state={{ ...snapshot, threads: [...THREADS, thread("fresh")] }} />);
    await settle();
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "segments", data: listing("story", [summary(9)]) });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    await type(late.host.querySelector("select[aria-label=Thread]"), "");
    await settle();
    expect(segmentRows(late.host).map(([label]) => label)).toEqual(["Segment 8"]);
  });

  test("shows a segment's memory and messages once, by who said them", async () => {
    const SegmentsPage = await page();
    const snapshot = { ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: [thread("story")] };
    let shows = 0;
    const message = (id: string, role: string, content: string) => ({ msg_id: id, role, content, images: [], content_blocks: [], timestamp: "2026-11-01T00:00:00Z" });
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      const args = request["args"] as { action?: string };
      if (args.action === "show") { shows += 1; return shows === 1 ? HOLD : { character: "ada", thread: "story", segment: summary(1), messages: [message("m_1", "user", "hi"), message("m_2", "assistant", "hello"), message("m_3", "system", "noted")] }; }
      return listing("story", [summary(1, { memory_after: "**remembered**" })]);
    });
    const view = await mount(<SegmentsPage state={snapshot} />);
    await settle();
    const toggle = button(view.host, "View");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    await settle();
    expect(view.host.querySelector(".segment-body [aria-label='Loading messages']")).not.toBeNull();
    const held = app.socket().sent.filter((request) => request["name"] === "segments").at(-1);
    expect(held?.["args"]).toEqual({ action: "show", index: 1, thread: "story" });
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "segments", data: { character: "ada", thread: "story", segment: summary(1), messages: [message("m_1", "user", "hi"), message("m_2", "assistant", "hello"), message("m_3", "system", "noted")] } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    expect([toggle.textContent, toggle.getAttribute("aria-expanded"), view.host.querySelector(".prose-readout strong")?.textContent]).toEqual(["Hide", "true", "remembered"]);
    expect([...view.host.querySelectorAll(".segment-message")].map((item) => [item.querySelector(".setting-label")?.textContent, item.textContent?.replace(item.querySelector(".setting-label")?.textContent ?? "", "")])).toEqual([["You", "hi"], ["ada", "hello"], ["System", "noted"]]);
    await click(toggle);
    expect(view.host.querySelector(".segment-body")).toBeNull();
    await click(toggle);
    await settle();
    expect(shows, "shown once").toBe(1);
  });

  test("excludes a segment from search or includes it again, labels and notes it, and opens it in the chat", async () => {
    const SegmentsPage = await page();
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    const opened = spyOn(app.state().workspace, "openSegment").mockResolvedValue();
    app.restores.push(() => { shown.mockRestore(); opened.mockRestore(); });
    const changes: unknown[] = [];
    let lists = 0;
    let excluded = false;
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      const args = request["args"] as { action?: string };
      if (args.action === undefined) { lists += 1; return listing("story", [summary(4, { excluded, label: changes.some((change) => (change as { action: string }).action === "label") ? "Named" : null })]); }
      changes.push(args);
      if (args.action === "exclude") excluded = true;
      if (args.action === "include") excluded = false;
      return { character: "ada", thread: "story", action: args.action, segment: summary(4) };
    });
    const view = await mount(<SegmentsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: [thread("story")] }} />);
    await settle();
    await click(button(view.host, "Exclude from search"));
    await settle();
    await click(button(view.host, "Include in search"));
    await settle();
    await click(button(view.host, "Add label"));
    await type(view.host.querySelector("input[aria-label=Label]"), "Named");
    const form = view.host.querySelector("input[aria-label=Label]")?.closest("form");
    let submitted = true;
    await acting(() => { submitted = form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) ?? true; });
    await settle();
    expect([submitted, view.host.querySelector("input[aria-label=Label]")], "saving stays on the page and closes the editor").toEqual([false, null]);
    await click(button(view.host, "Edit label"));
    await type(view.host.querySelector("input[aria-label=Label]"), "Renamed");
    await click(button(view.host, "Cancel"));
    expect(view.host.querySelector("input[aria-label=Label]"), "cancelling closes the editor").toBeNull();
    await click(button(view.host, "Edit label"));
    expect(view.host.querySelector<HTMLInputElement>("input[aria-label=Label]")?.value, "and reopening starts from the saved label").toBe("Named");
    await click(button(view.host, "Cancel"));
    await click(button(view.host, "Add note"));
    await type(view.host.querySelector("input[aria-label=Note]"), "why");
    await acting(() => { view.host.querySelector("input[aria-label=Note]")?.closest("form")?.requestSubmit(); });
    await settle();
    expect(changes).toEqual([{ action: "exclude", index: 4, thread: "story" }, { action: "include", index: 4, thread: "story" }, { action: "label", index: 4, thread: "story", value: "Named" }, { action: "note", index: 4, thread: "story", value: "why" }]);
    expect(shown.mock.calls).toEqual([["Segment 4 excluded from search"], ["Segment 4 included in search"]]);
    expect(lists, "the list is read again after each change").toBe(5);
    location.hash = "#settings/segments";
    await click(button(view.host, "Open in chat"));
    await settle();
    expect([opened.mock.calls, location.hash]).toEqual([[[4]], ""]);
  });

  function labelling(labels: Map<number, string | null>, answer: () => unknown) {
    const asked: unknown[] = [];
    let lists = 0;
    app.answer((request) => {
      if (request["name"] !== "segments") return undefined;
      const args = request["args"] as { action?: string };
      if (args.action === undefined) { lists += 1; return listing("story", [...labels].map(([index, label]) => summary(index, { label }))); }
      asked.push(args);
      return answer();
    });
    return { asked, lists: () => lists };
  }
  const mountStory = async () => {
    const SegmentsPage = await page();
    const view = await mount(<SegmentsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: [thread("story")] }} />);
    await settle();
    return view.host;
  };
  const dialog = () => document.querySelector<HTMLDialogElement>("dialog");

  test("a segment without a label is labelled by the chat model at once, and its button says so while the model works", async () => {
    const labels = new Map<number, string | null>([[1, null]]);
    const calls = labelling(labels, () => HOLD);
    const host = await mountStory();
    await click(button(host, "Auto-label"));
    await settle();
    expect([calls.asked, button(host, "Labelling…").disabled, dialog()]).toEqual([[{ action: "label", index: 1, thread: "story", auto: true, replace: false }], true, null]);
    const held = app.socket().sent.filter((request) => request["name"] === "segments").at(-1);
    labels.set(1, "The harbour");
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "segments", data: { character: "ada", thread: "story", action: "label", segment: summary(1, { label: "The harbour" }), skipped: false } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    expect([calls.lists(), segmentRows(host).map(([label]) => label), button(host, "Auto-label").disabled]).toEqual([2, ["The harbour"], false]);
  });

  test("a label call that fails says why and leaves the segment as it was", async () => {
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    app.restores.push(() => { shown.mockRestore(); });
    const calls = labelling(new Map([[1, null]]), () => { throw new Error("could not label segment 1: the model is down"); });
    const host = await mountStory();
    await click(button(host, "Auto-label"));
    await settle();
    expect([shown.mock.calls, calls.lists(), segmentRows(host).map(([label]) => label)]).toEqual([[["could not label segment 1: the model is down", "error"]], 1, ["Segment 1"]]);
  });

  test("a segment that has a label asks before the model replaces it, and a refusal stays in the question", async () => {
    const labels = new Map<number, string | null>([[2, "Old name"]]);
    let refuse = true;
    const calls = labelling(labels, () => {
      if (refuse) throw new Error("this daemon has no model to ask for a label");
      labels.set(2, "New name");
      return { character: "ada", thread: "story", action: "label", segment: summary(2, { label: "New name" }), skipped: false };
    });
    const host = await mountStory();
    await click(button(host, "Auto-label"));
    expect([dialog()?.querySelector("h2")?.textContent, dialog()?.querySelector(".form-text")?.textContent, calls.asked]).toEqual(["Replace this label?", "The chat model will read the segment and write a new label in place of “Old name”.", []]);
    await click(button(dialog() ?? host, "Cancel"));
    expect([dialog(), calls.asked]).toEqual([null, []]);
    await click(button(host, "Auto-label"));
    await click(button(dialog() ?? host, "Replace"));
    await settle();
    expect([dialog()?.querySelector("[role=alert]")?.textContent, calls.lists()]).toEqual(["this daemon has no model to ask for a label", 1]);
    refuse = false;
    await click(button(dialog() ?? host, "Replace"));
    await settle();
    expect([dialog(), calls.asked, segmentRows(host).map(([label]) => label)]).toEqual([null, [{ action: "label", index: 2, thread: "story", auto: true, replace: true }, { action: "label", index: 2, thread: "story", auto: true, replace: true }], ["New name"]]);
  });
});

describe("the diagnostics page", () => {
  const report = (extra: Record<string, unknown> = {}) => ({
    character: "ada", keepalive_halts: [], turn_count: 56, context_tokens: 7890, active_model: "opus", config_dir: "/cfg", data_dir: "/data", cache_dir: "/cache",
    pending_deferred_edit_count: 1, pending_deferred_edits: ["A.md"], tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4 }, autonomy: null, activity: null, history_index: null,
    sections: ["conversation", "autonomy", "unknown", "folders"], ...extra,
  });
  const requestsList = (requests: unknown[]) => ({ requests, max_records: 50, max_result_bytes: 1024 });
  const request = (id: string, phase: string, extra: Record<string, unknown> = {}) => ({ id, rid: `r_${id}`, operation: "message", label: `Request ${id}`, character: "ada", thread: "story", started_at: Date.UTC(2026, 10, 10), expires_at: 0, phase, result_omitted: false, ...extra });

  function serveHistory(lists: unknown[][], acknowledged: string[]) {
    const fetches = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : input.toString();
      await Promise.resolve();
      if (url.endsWith("/list")) return Response.json(requestsList(lists.shift() ?? []));
      acknowledged.push(url);
      return new Response(null, { status: 204 });
    }) as typeof fetch);
    app.restores.push(() => { fetches.mockRestore(); });
  }

  test("shows the character's status details once each, and refreshes them", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    serveHistory([[], []], []);
    let reads = 0;
    app.answer((asked) => { if (asked["name"] !== "status") return undefined; reads += 1; return report(); });
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada" }} />);
    await settle();
    expect(view.host.querySelector(".settings-description")?.textContent).toBe("What ada is doing, when it next wakes, and how its recent calls to the model went.");
    expect([...view.host.querySelectorAll(".stat")].map((stat) => [stat.querySelector(".stat-label")?.textContent, stat.querySelector(".stat-value")?.textContent])).toEqual([
      ["Turns", "56"], ["Context tokens", (7890).toLocaleString()], ["Model", "opus"],
    ]);
    expect(view.host.querySelector("select[aria-label='Status section']")).toBeNull();
    expect([...view.host.querySelectorAll(".kv-row dt")].map((term) => term.textContent)).toEqual(["Tokens", "When you write", "Search", "Configuration folder", "Data folder", "Cache folder"]);
    await click(view.host.querySelector(":scope > .settings-section-head button"));
    await settle();
    expect(reads).toBe(2);
  });

  test("shows a status without a model or context size, and asks for a character first", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    serveHistory([[], []], []);
    app.answer((asked) => asked["name"] === "status" ? report({ active_model: null, context_tokens: undefined, sections: [] }) : undefined);
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada" }} />);
    await settle();
    expect([...view.host.querySelectorAll(".stat-value")].slice(1).map((value) => value.textContent)).toEqual(["—", "—"]);
    const before = app.socket().sent.length;
    const none = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: null }} />);
    await settle();
    expect([none.host.textContent?.includes("Choose a character"), app.sent(before).some((asked) => asked["name"] === "status"), none.host.querySelector("h2")?.textContent]).toEqual([true, false, "Recent requests"]);
  });

  test("lists recent requests with what to do about each, settling the uncertain ones the list knows", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const acknowledged: string[] = [];
    serveHistory([
      [request("1", "running"), request("2", "uncertain", { character: null, thread: null, result_omitted: true }), request("3", "completed")],
      [request("1", "running")],
      [],
    ], acknowledged);
    app.answer((asked) => asked["name"] === "status" ? HOLD : undefined);
    const state = app.state();
    const selection = { character: "ada", thread: "story", messageRevision: 1, snapshotRevision: 1 };
    state.workspace["acknowledge"]("none");
    const uncertain = [{ kind: "uncertain" as const, rid: "r_2", request: { type: "message" as const, text: "x", stream: true, images: [] }, selection, phase: "running" as const }];
    const snapshot = spyOn(state.workspace, "getSnapshot").mockReturnValue({ ...state.workspace.getSnapshot(), uncertain });
    const acknowledge = spyOn(state.workspace, "acknowledge");
    app.restores.push(() => { snapshot.mockRestore(); acknowledge.mockRestore(); });
    const view = await mount(<DiagnosticsPage state={{ ...state.workspace.getSnapshot(), character: "ada", status: "ready" }} />);
    await settle();
    expect(acknowledge.mock.calls, "an uncertain request the daemon still lists is settled").toEqual([["r_2"]]);
    const rows = [...view.host.querySelectorAll(".archive")];
    expect(rows.map((row) => [row.getAttribute("aria-label"), row.querySelector(".status-text")?.className, row.querySelector("button")?.textContent ?? null])).toEqual([
      ["Request 1 request", "status-text wait", null], ["Request 2 request", "status-text bad", "I checked it"], ["Request 3 request", "status-text ok", "Dismiss"],
    ]);
    expect(rows[1]?.querySelector(".setting-description")?.textContent).toContain("Daemon · ");
    expect(rows[1]?.querySelector(".setting-description")?.textContent).toContain(" · result too large to keep");
    expect(rows[0]?.querySelector(".setting-description")?.textContent?.startsWith("ada / story · ")).toBe(true);
    await click(button(view.host, "Dismiss"));
    await settle();
    expect(acknowledged).toEqual(["/api/requests/3/acknowledge"]);
    expect(acknowledge.mock.calls.at(-1)).toEqual(["r_3"]);
    expect(view.host.querySelectorAll(".archive")).toHaveLength(1);
    const history = [...view.host.querySelectorAll(".settings-section")].find((section) => section.querySelector("h2")?.textContent === "Recent requests");
    await click(button(history ?? view.host, "Refresh"));
    await settle();
    expect(history?.querySelector(".settings-empty")?.textContent).toBe("No recent requests.");
  });

  test("says when the request history cannot be read, and reads nothing while disconnected", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const fetches = spyOn(globalThis, "fetch").mockImplementation((async () => await Promise.resolve(new Response("", { status: 500 }))) as unknown as typeof fetch);
    app.restores.push(() => { fetches.mockRestore(); });
    app.answer((asked) => asked["name"] === "status" ? HOLD : undefined);
    const offline = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: null, status: "reconnecting" }} />);
    await settle();
    expect(fetches).not.toHaveBeenCalled();
    await offline.unmount();
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: null, status: "ready" }} />);
    await settle();
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("Couldn’t load request history. Try again after reconnecting.");
  });
});
