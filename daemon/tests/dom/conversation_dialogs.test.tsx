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
    if (asked["name"] === "compact") return { status: "rotated", character: "ada", compacted_turns: 3, retained_turns: 1, dry_run: false, handover: "The lamp is lit." };
    if (asked["name"] === "switch_thread") return { character: "ada", thread: "story", changed: false };
    return undefined;
  });
  let closed = 0;
  const view = await mount(<ConversationDialogs dialog="compact" state={app.state().workspace.getSnapshot()} close={() => { closed += 1; }} />);
  await type(view.host.querySelector("input.input"), "1");
  expect(view.host.querySelector("textarea")?.getAttribute("rows")).toBe("2");
  await type(view.host.querySelector("textarea"), "  the lamp, mostly ");
  const before = app.socket().sent.length;
  await click(button(view.host, "Compact"));
  expect(closed).toBe(1);
  await settle();
  const asked = app.sent(before).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]]);
  expect(asked).toEqual([["compact", { keep_turns: 1, focus: "the lamp, mostly" }], ["list_threads", {}], ["switch_thread", { name: "story", resync: true }]]);
  expect(shown.mock.calls.map(([text]) => text)).toEqual(["Compacted 3 turns, keeping the last 1. Handover added at the top of the thread."]);
});

test("compacting without a handover asks for no focus, says what moves, and keeps the dialog until it is done or says why it wasn't", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  let answer: () => unknown = () => { throw new Error("nothing to compact"); };
  app.answer((asked) => {
    if (asked["name"] === "compact") return answer();
    if (asked["name"] === "switch_thread") return { character: "ada", thread: "story", changed: false };
    return undefined;
  });
  let closed = 0;
  const live = app.state().workspace.getSnapshot();
  const view = await mount(<ConversationDialogs dialog="compact" state={live} close={() => { closed += 1; }} />);
  const wanted = () => view.host.querySelector<HTMLInputElement>("label.check input");
  const says = () => [view.host.querySelector(".form-text")?.textContent, view.host.querySelector("textarea") !== null];
  expect([wanted()?.checked, view.host.querySelector("label.check")?.textContent, ...says()]).toEqual([true, "Generate handover", "ada will summarize the thread into a handover (this may take a minute). Older turns move into a segment accessible at the top of the thread, replaced in context by an editable handover. Unread replies and subsequent turns are preserved.", true]);
  await type(view.host.querySelector("textarea"), "the lamp");
  await click(wanted());
  expect([wanted()?.checked, ...says()]).toEqual([false, "Older turns move into a segment accessible at the top of the thread. Unread replies and subsequent turns are preserved.", false]);
  await view.update(<ConversationDialogs dialog="compact" state={{ ...live, handover: "The lamp is lit." }} close={() => { closed += 1; }} />);
  expect(says()[0]).toBe("Older turns and the current handover move into a segment accessible at the top of the thread. Unread replies and subsequent turns are preserved.");
  await click(button(view.host, "Compact"));
  await settle();
  expect([closed, view.host.querySelector("[role=alert]")?.textContent, shown.mock.calls.length]).toEqual([0, "nothing to compact", 0]);
  answer = () => ({ status: "rotated", character: "ada", compacted_turns: 3, retained_turns: 1, dry_run: false });
  await type(view.host.querySelector("input.input"), "1");
  const before = app.socket().sent.length;
  await click(button(view.host, "Compact"));
  await settle();
  expect(app.sent(before).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]])).toEqual([["compact", { keep_turns: 1, handover: false }], ["list_threads", {}], ["switch_thread", { name: "story", resync: true }]]);
  expect([closed, shown.mock.calls.map(([text]) => text)]).toEqual([1, ["Compacted 3 turns, keeping the last 1."]]);
});

test("a compaction that finishes after the user has moved on names the thread it compacted", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  app.answer((asked) => asked["name"] === "compact" ? { status: "rotated", character: "ada", compacted_turns: 2, retained_turns: 0, dry_run: false, handover: "The lamp is lit." } : undefined);
  const live = app.state().workspace.getSnapshot();
  const elsewhere = {
    ...live, thread: "side",
    threads: [...live.threads, { id: "lamp", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", current: false }, { id: "side", label: "Side", created_at: "2026-11-03T00:00:00Z", current: false }],
  };
  const view = await mount(<ConversationDialogs dialog="compact" state={elsewhere} close={() => {}} />);
  await click(button(view.host, "Compact"));
  await settle();
  expect(shown.mock.calls.map(([text]) => text)).toEqual(["“Side”: Compacted 2 turns, keeping none. Handover added at the top of the thread."]);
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

test("the compact dialog shows how full the thread is, and compacting waits for the connection, for a running reply and for a compaction already under way", async () => {
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const { conversation } = app.state();
  app.answer((asked) => asked["name"] === "context_use" ? { thread: "story", turns: 3, message_tokens: 150, message_budget: 773_000, room: "enough" } : undefined);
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
  const { whileCompacting } = await import("../../src/browser/chat/compacting.ts");
  const work = Promise.withResolvers<void>();
  await acting(() => { void whileCompacting({ character: live.character, thread: live.thread }, () => work.promise); });
  expect(button(view.host, "Compact").disabled).toBe(true);
  await acting(() => { work.resolve(); });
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
