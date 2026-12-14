import { expect, test } from "bun:test";

import type { SegmentSummary } from "../../src/protocol/operations.ts";
import type { SegmentView } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const AT = "2026-11-12T10:00:00.000Z";
const began = (index: number, first: string | null): SegmentSummary => ({ index, first_message_at: first, last_message_at: AT, compacted_at: AT, turn_count: 2, excluded: false, label: null, note: null, memory_before: null, memory_after: null, handover: null });
const shown = (hasEarlier: boolean): SegmentView => ({ segment: began(3, AT), previous: null, next: null, messages: [], handover: null, before: 7, hasEarlier, seenLive: null });

async function looking(segments: () => unknown) {
  const focus = await import("../../src/browser/chat/focus.ts");
  app.restores.push(focus.focusDone, () => { app.state().workspace.closeSegment(); });
  const heard: object[] = [];
  const stop = focus.subscribeLooks(() => { heard.push(focus.looks()); });
  app.restores.push(stop);
  app.answer((request) => {
    switch (request["name"]) {
      case "switch_thread": return { character: "ada", thread: "story", changed: false, selected_thread: "story" };
      case "segments": return segments();
      case "history_page": return { messages: [], cursor: 0, next_before: 7, has_more_before: false, total_turns: 9, handover: null, segment: began((request["args"] as { segment: number }).segment, AT), previous_segment: null, next_segment: null };
      default: return undefined;
    }
  });
  const since = app.socket().sent.length;
  return {
    focus,
    heard,
    stop,
    asked: (name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]),
    waiting: () => focus.pendingFocus("story") !== undefined,
    open: async (target: Parameters<typeof focus.openMessage>[0]) => { await acting(() => { focus.openMessage(target); }); await settle(); },
  };
}

test("looking further in a part with no earlier pages gives up on the link, and each look that ends tells whoever waits, until they stop listening", async () => {
  const look = await looking(() => undefined);
  const target = { thread: "story", msgId: "k_1" };
  await look.open(target);
  const before = look.focus.looks();
  expect(look.waiting()).toBe(true);
  await acting(() => { look.focus.lookFurther(target, shown(false)); });
  await settle();
  expect([look.waiting(), look.heard.length, look.heard[0] !== before, look.heard[0] === look.focus.looks(), look.asked("segments"), look.asked("history_page")]).toEqual([false, 1, true, true, [], []]);
  look.stop();
  await look.open(target);
  await acting(() => { look.focus.lookFurther(target, shown(false)); });
  await settle();
  expect([look.waiting(), look.heard.length]).toEqual([false, 1]);
});

test("looking further for a run or an asking opens the latest part that began by then, asks once even when asked twice at once, gives up when none began by then, and looks again once that look is over", async () => {
  const look = await looking(() => ({ character: "ada", thread: "story", count: 5, segments: [began(2, "2026-11-05T10:00:00.000Z"), began(3, AT), began(1, "2026-11-01T10:00:00.000Z"), began(4, "2026-11-20T10:00:00.000Z"), began(6, null)] }));
  const segmentShown = () => app.state().workspace.getSnapshot().segmentView?.segment.index;
  const run = { thread: "story", wakeAt: AT };
  await look.open(run);
  await acting(() => { look.focus.lookFurther(run, null); look.focus.lookFurther(run, null); });
  await settle();
  expect([look.asked("segments"), look.asked("history_page"), segmentShown(), look.waiting(), look.heard.length]).toEqual([[{ thread: "story" }], [{ segment: 3, turns: 32 }], 3, true, 1]);
  await acting(() => { app.state().workspace.closeSegment(); });
  const asking = { thread: "story", askedAt: "2026-11-06T10:00:00.000Z" };
  await look.open(asking);
  await acting(() => { look.focus.lookFurther(asking, null); });
  await settle();
  expect([look.asked("history_page").at(-1), segmentShown(), look.heard.length]).toEqual([{ segment: 2, turns: 32 }, 2, 2]);
  await acting(() => { app.state().workspace.closeSegment(); });
  const early = { thread: "story", askedAt: "2026-10-01T10:00:00.000Z" };
  await look.open(early);
  await acting(() => { look.focus.lookFurther(early, null); });
  await settle();
  expect([look.asked("segments").length, look.asked("history_page").length, segmentShown(), look.waiting(), look.heard.length]).toEqual([3, 2, undefined, false, 3]);
});

test("looking further for a message opens the part of its own thread that holds it and keeps waiting for it there, and a failed lookup gives up", async () => {
  let found: unknown = { character: "ada", found: [{ msg_id: "k_1", copies: [{ thread: "side", segment: 1, excluded: false }, { thread: "story", segment: null, excluded: false }, { thread: "story", segment: 5, excluded: false }] }] };
  const look = await looking(() => { if (found instanceof Error) throw found; return found; });
  const target = { thread: "story", msgId: "k_1" };
  await look.open(target);
  await acting(() => { look.focus.lookFurther(target, null); });
  await settle();
  expect([look.asked("segments"), look.asked("history_page"), app.state().workspace.getSnapshot().segmentView?.segment.index, look.waiting()]).toEqual([[{ action: "find", msg_ids: ["k_1"] }], [{ segment: 5, turns: 32 }], 5, true]);
  found = new Error("the history is busy");
  await acting(() => { look.focus.lookFurther(target, null); });
  await settle();
  expect([look.asked("segments").length, look.waiting(), app.state().workspace.getSnapshot().error]).toEqual([2, false, "the history is busy"]);
  await acting(() => { app.state().workspace.dismissError(); });
});
