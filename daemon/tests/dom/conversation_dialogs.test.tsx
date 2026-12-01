import { expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await Bun.sleep(10); };

test("compacting the context closes the dialog, then says how many turns were archived once the thread is back in step", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  app.answer((asked) => {
    if (asked["name"] === "compact") return { status: "rotated", character: "ada", compacted_turns: 3, retained_turns: 1, dry_run: false, memory_files_written: [] };
    if (asked["name"] === "switch_thread") return { character: "ada", thread: "story", changed: false };
    return undefined;
  });
  let closed = 0;
  const view = await mount(<ConversationDialogs dialog="compact" state={app.state().workspace.getSnapshot()} close={() => { closed += 1; }} />);
  await type(view.host.querySelector("input.input"), "1");
  const before = app.socket().sent.length;
  await click(button(view.host, "Compact"));
  expect(closed).toBe(1);
  await settle();
  const asked = app.sent(before).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]]);
  expect(asked).toEqual([["compact", { keep_turns: 1 }], ["list_threads", {}], ["switch_thread", { name: "story", resync: true }]]);
  expect(shown.mock.calls.map(([text]) => text)).toEqual(["Compacted 3 turns and kept the last 1."]);
});

test("a compaction that finishes after the user has moved on names the thread it compacted", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  app.answer((asked) => asked["name"] === "compact" ? { status: "rotated", character: "ada", compacted_turns: 2, retained_turns: 0, dry_run: false, memory_files_written: [] } : undefined);
  const live = app.state().workspace.getSnapshot();
  const elsewhere = {
    ...live, thread: "side",
    threads: [...live.threads, { id: "lamp", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", compaction: true, home: false, current: false }, { id: "side", label: "Side", created_at: "2026-11-03T00:00:00Z", compaction: true, home: false, current: false }],
  };
  const view = await mount(<ConversationDialogs dialog="compact" state={elsewhere} close={() => {}} />);
  await click(button(view.host, "Compact"));
  await settle();
  expect(shown.mock.calls.map(([text]) => text)).toEqual(["“Side”: Compacted 2 turns and kept the last 0."]);
});

test("adding a system message waits for some text, then sends it trimmed and closes", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  app.answer((asked) => asked["name"] === "inject_system" ? { injected: true } : undefined);
  let closed = 0;
  const view = await mount(<ConversationDialogs dialog="system" state={app.state().workspace.getSnapshot()} close={() => { closed += 1; }} />);
  const message = view.host.querySelector("textarea");
  expect([view.host.querySelector("h2")?.textContent, message?.getAttribute("rows"), button(view.host, "Add").disabled]).toEqual(["Add system message", "4", true]);
  await type(message, "   ");
  expect(button(view.host, "Add").disabled).toBe(true);
  await type(message, "  keep it brief  ");
  const before = app.socket().sent.length;
  await click(button(view.host, "Add"));
  await settle();
  expect(app.sent(before).filter((request) => request["name"] === "inject_system").map((request) => request["args"])).toEqual([{ text: "keep it brief" }]);
  expect(closed).toBe(1);
});

test("the compact dialog shows the thread's limits, and compacting waits for the connection and for a running reply", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { conversation } = app.state();
  app.answer((asked) => asked["name"] === "context_use" ? { thread: "story", mode: "trim", turns: 3, min_turns: 4, max_turns: 40, max_context_tokens: 150_000, message_tokens: 150, trim_at: 773_000 } : undefined);
  const live = app.state().workspace.getSnapshot();
  const view = await mount(<ConversationDialogs dialog="compact" state={live} close={() => {}} />);
  await settle();
  expect([view.host.querySelector(".context-limit")?.textContent, button(view.host, "Compact").disabled]).toEqual(["Messages150 of 773k tokens", false]);
  await view.update(<ConversationDialogs dialog="compact" state={{ ...live, status: "reconnecting" }} close={() => {}} />);
  expect(button(view.host, "Compact").disabled).toBe(true);
  await view.update(<ConversationDialogs dialog="compact" state={live} close={() => {}} />);
  const since = app.socket().sent.length;
  await acting(() => { void conversation.submit("message", { text: "hello", stream: true, images: [] }).catch(() => undefined); });
  expect(button(view.host, "Compact").disabled).toBe(true);
  const message = app.sent(since).find((request) => request["type"] === "message");
  await acting(() => { app.socket().receive({ type: "request_finished", rid: message?.["rid"], outcome: "completed" }); });
  expect(button(view.host, "Compact").disabled).toBe(false);
});

test("a form says it is working while its action runs, clears an earlier failure when tried again, and keeps the page where it is when submitted", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  let answer: () => unknown = () => { throw new Error("the thread is busy"); };
  let held: Record<string, unknown> | undefined;
  app.answer((asked) => {
    if (asked["name"] !== "inject_system") return undefined;
    const given = answer();
    if (given === HOLD) held = asked;
    return given;
  });
  let closed = 0;
  const view = await mount(<ConversationDialogs dialog="system" state={app.state().workspace.getSnapshot()} close={() => { closed += 1; }} />);
  const shown = () => {
    const add = view.host.querySelector<HTMLButtonElement>("button[type=submit]");
    return [add?.textContent, add?.disabled, add?.className, view.host.querySelector("[role=alert]")?.textContent ?? null];
  };
  await type(view.host.querySelector("textarea"), "keep it brief");
  await click(button(view.host, "Add"));
  await settle();
  expect([shown(), closed]).toEqual([["Add", false, "button primary", "the thread is busy"], 0]);
  answer = () => HOLD;
  await click(button(view.host, "Add"));
  expect(shown()).toEqual(["Working…", true, "button primary", null]);
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "inject_system", data: { injected: true } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  expect([shown()[0], closed]).toEqual(["Add", 1]);
  const submitted = new Event("submit", { bubbles: true, cancelable: true });
  await acting(() => { view.host.querySelector("form")?.dispatchEvent(submitted); });
  expect(submitted.defaultPrevented).toBe(true);
});

test("a compaction that fails says why", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  app.answer((asked) => { if (asked["name"] === "compact") throw new Error("nothing to compact"); return undefined; });
  const view = await mount(<ConversationDialogs dialog="compact" state={app.state().workspace.getSnapshot()} close={() => {}} />);
  await click(button(view.host, "Compact"));
  await settle();
  expect(shown.mock.calls.map(([text, tone]) => [text, tone])).toEqual([["nothing to compact", "error"]]);
});
