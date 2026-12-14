import { expect, spyOn, test } from "bun:test";

import type { Purged } from "../../src/protocol/operations.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(10)); };

interface Held { args: unknown; finish: (data: unknown) => Promise<void>; fail: (why: string) => Promise<void> }

function hold(): Held[] {
  const held: Held[] = [];
  app.answer((request) => {
    if (request["name"] !== "purge") return undefined;
    const rid = request["rid"];
    const deliver = async (frames: unknown[]) => { await acting(async () => { for (const frame of frames) app.socket().receive(frame); await Bun.sleep(10); }); };
    held.push({
      args: request["args"],
      finish: (data) => deliver([{ type: "command_output", rid, name: "purge", data }, { type: "request_finished", rid, outcome: "completed" }]),
      fail: (why) => deliver([{ type: "request_finished", rid, outcome: "failed", error: { code: "internal_error", message: why } }]),
    });
    return undefined;
  });
  return held;
}

async function dialogs() {
  const { PurgeDialogs, askPurge } = await import("../../src/browser/chat/purge.tsx");
  const view = await mount(<PurgeDialogs />);
  return { ...view, ask: async (request: Parameters<typeof askPurge>[0]) => { await acting(() => { askPurge(request); }); } };
}

const dialog = () => document.body.querySelector("dialog");
const title = () => dialog()?.querySelector("h2")?.textContent;
const texts = () => [...dialog()?.querySelectorAll("p.form-text") ?? []].map((each) => each.textContent);
const submit = () => document.body.querySelector<HTMLButtonElement>("dialog button[type=submit]");
const LEFT_BEHIND = "what it posted in other threads, the commits it made that weren't pushed, the model sessions that held it, Claude Code's files for them, the calls captured from then on in its thread, sent pictures nothing else shows, and its lines in the chat log database. Freed space is wiped, and this can't be undone.";

const NOTHING_ELSE: Purged["removed"] = { messages: 1, sessions: 0, transcript_entries: 0, claude_code_files: 0, captures: 0, pictures: 0, commits: 0 };

test("each kind of purge asks first in its own words, can be called off, and says what to purge", async () => {
  const held = hold();
  const view = await dialogs();
  const purgeIt = async () => {
    await click(submit());
    await held.at(-1)?.finish({ threads: [], removed: NOTHING_ELSE, pushed: [], moved: [], readers: [], handovers: [] } satisfies Purged);
  };
  expect(dialog()).toBeNull();
  await view.ask({ kind: "reply", ref: "m1" });
  expect([title(), texts(), submit()?.textContent, submit()?.className, submit()?.disabled]).toEqual([
    "Purge this reply?", [`The reply goes with its tool calls and everything it left behind: ${LEFT_BEHIND}`], "Purge", "button danger", false,
  ]);
  await click(button(document.body, "Cancel"));
  expect(dialog()).toBeNull();
  await view.ask({ kind: "message", ref: "m2" });
  expect([title(), texts()]).toEqual(["Purge your message and the replies to it?", [`Your message goes with the replies to it, up to your next message, and everything they left behind: ${LEFT_BEHIND}`]]);
  await purgeIt();
  await view.ask({ kind: "reply", ref: "m3" });
  await purgeIt();
  await view.ask({ kind: "segment", thread: "old", index: 2 });
  expect([title(), texts()]).toEqual(["Purge segment 2?", [`Every message in it goes, with everything they left behind: ${LEFT_BEHIND} The segment stays in the list, empty, without its handover and excluded from search.`]]);
  await purgeIt();
  expect(held.map((each) => each.args)).toEqual([{ refs: ["m2"] }, { refs: ["m3"] }, { segment: 2, thread: "old" }]);
});

test("a rollback waits for a time, sends it as a moment, and one that fails says why and can be tried again", async () => {
  const held = hold();
  const view = await dialogs();
  await view.ask({ kind: "rollback" });
  expect([title(), texts(), submit()?.textContent, submit()?.disabled]).toEqual([
    "Roll back to a time",
    [`Every reply and wake that began at or after this time goes, in every thread and compacted segment, with your messages among them and everything they left behind: ${LEFT_BEHIND}`],
    "Roll back", true,
  ]);
  await type(dialog()?.querySelector("input[type=datetime-local]"), "2026-12-09T14:30");
  expect(submit()?.disabled).toBe(false);
  await click(submit());
  expect([held.map((each) => each.args), submit()?.textContent, submit()?.disabled]).toEqual([[{ since: new Date("2026-12-09T14:30").toISOString() }], "Working…", true]);
  await held[0]?.fail("the database is locked");
  expect([dialog()?.querySelector("[role=alert]")?.textContent, submit()?.textContent, submit()?.disabled]).toEqual(["the database is locked", "Roll back", false]);
  await click(submit());
  expect([held.length, dialog()?.querySelector("[role=alert]")]).toEqual([2, null]);
});

test("what was purged is listed with what was left and the later turns that read it, the threads and other pages are told, and a reader opens its thread", async () => {
  const held = hold();
  const { PURGED_EVENT } = await import("../../src/browser/chat/purge.tsx");
  const { pushUndo } = await import("../../src/commands/purge_undo.ts");
  const { timeLabel } = await import("../../src/browser/chat/transcript.ts");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  const opened: string[] = [];
  const openThread = spyOn(app.state().workspace, "openThread").mockImplementation(async (name) => { await Promise.resolve(); opened.push(name); });
  app.restores.push(() => { shown.mockRestore(); openThread.mockRestore(); });
  let told = 0;
  const heard = () => { told += 1; };
  addEventListener(PURGED_EVENT, heard);
  app.restores.push(() => { removeEventListener(PURGED_EVENT, heard); });
  const view = await dialogs();
  await view.ask({ kind: "reply", ref: "m1" });
  await click(submit());
  const pushed = { repo: "/home/ada/notes", ref: "refs/remotes/origin/main", from: "a".repeat(40), to: "b".repeat(40) };
  const at = "2026-12-09T12:30:00.000Z";
  const since = app.socket().sent.length;
  await held[0]?.finish({
    threads: [
      { thread: "story", deleted: ["m1", "m2"], segment: null, workspace: { restored: ["notes.md"], skipped: [] } },
      { thread: "old", deleted: ["o1"], segment: 0 },
      { thread: "side", deleted: [], segment: null },
    ],
    removed: { messages: 4, sessions: 2, transcript_entries: 0, claude_code_files: 3, captures: 1, pictures: 2, commits: 1 },
    pushed: [pushed],
    moved: [{ repo: "/home/ada/notes", ref: "refs/heads/dev", from: "c".repeat(40), to: "d".repeat(40) }],
    readers: [
      { thread: "side", msg_id: "s1", at, tool: "bash", matched: "time" },
      { thread: "side", msg_id: "s2", at, tool: "read", matched: "id" },
      { thread: "lamp", msg_id: "l1", at, tool: "bash", matched: "text" },
    ],
    handovers: [{ thread: "story", segment: 2 }, { thread: "lamp", segment: 0 }],
  } satisfies Purged);
  await settle();
  const section = (name: string) => dialog()?.querySelector(`section[aria-label="${name}"]`);
  const items = (root: Element | null | undefined) => [...root?.querySelectorAll("li") ?? []].map((each) => each.textContent);
  expect([title(), items(dialog()?.querySelector(".purge-result > ul")), texts()[0]]).toEqual([
    "Purged", ["2 messages from “story”", "1 message from segment 0 of “old”", "1 message it posted in other threads"],
    "Also removed 2 model sessions, 3 Claude Code files, 1 captured call, 2 sent pictures, 1 commit.",
  ]);
  expect([section("Pushed commits")?.querySelector("h3")?.textContent, items(section("Pushed commits")), section("Pushed commits")?.querySelector("code")?.textContent]).toEqual([
    "Pushed, so left in place", [`/home/ada/notes · origin/main · aaaaaaaaaaaa..bbbbbbbbbbbb${String(pushUndo(pushed))}`], pushUndo(pushed),
  ]);
  expect([section("Changed branches")?.querySelector("h3")?.textContent, items(section("Changed branches")), section("Changed branches")?.querySelector("code")]).toEqual([
    "Changed since, so left in place", ["/home/ada/notes · dev · cccccccccccc..dddddddddddd"], null,
  ]);
  expect(items(section("Later turns that read it"))).toEqual([
    `“side” · ${timeLabel(at)} · bash, looked at the purged time`,
    `“side” · ${timeLabel(at)} · read, names a purged message`,
    `“lamp” · ${timeLabel(at)} · bash, quotes purged words`,
  ]);
  expect([section("Handovers written since")?.querySelector("h3")?.textContent, items(section("Handovers written since"))]).toEqual(["Handovers written since", ["“story” · segment 2", "“lamp” · segment 0"]]);
  expect([told, shown.mock.calls.map(([text]) => text), app.sent(since).filter((request) => request["name"] === "list_threads")]).toEqual([1, ["Restored 1 workspace file"], [expect.objectContaining({ name: "list_threads" })]]);
  await click(button(section("Later turns that read it") ?? document.body, "“lamp”"));
  await settle();
  expect([dialog(), opened]).toEqual([null, ["lamp"]]);
});

test("a purge that took only what was asked lists just that, Done closes it, and asking again starts over", async () => {
  const held = hold();
  const view = await dialogs();
  await view.ask({ kind: "reply", ref: "m1" });
  await click(submit());
  await held[0]?.finish({ threads: [{ thread: "story", deleted: ["m1"], segment: null }], removed: NOTHING_ELSE, pushed: [], moved: [], readers: [], handovers: [] } satisfies Purged);
  expect([title(), dialog()?.querySelector(".purge-result")?.textContent]).toEqual(["Purged", "1 message from “story”"]);
  await view.ask({ kind: "message", ref: "m2" });
  expect(title()).toBe("Purge your message and the replies to it?");
  await click(submit());
  await held[1]?.finish({ threads: [{ thread: "story", deleted: ["m2"], segment: null }], removed: NOTHING_ELSE, pushed: [], moved: [], readers: [], handovers: [] } satisfies Purged);
  await click(button(document.body, "Done"));
  expect(dialog()).toBeNull();
  const { PURGE_EVENT } = await import("../../src/browser/chat/purge.tsx");
  const removed = spyOn(globalThis, "removeEventListener");
  app.restores.push(() => { removed.mockRestore(); });
  await view.unmount();
  expect(removed.mock.calls.filter(([name]) => name === PURGE_EVENT)).toHaveLength(1);
});
