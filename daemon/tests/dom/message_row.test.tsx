import { describe, expect, spyOn, test } from "bun:test";
import { StrictMode } from "react";

import type { Message, StreamMetadata } from "../../src/protocol/types.ts";
import type { ThreadWakeView } from "../../src/protocol/operations.ts";
import type { ViewValues } from "../../src/browser/preferences.ts";
import { HOLD, useApp } from "./app.ts";
import { replace } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { iconsIn } from "./icons.tsx";
import { INTERRUPTED_REPLY_NOTE } from "../../src/engine/interrupted_note.ts";

const app = useApp();

const AT = "2026-10-30T12:11:00.000Z";

function message(extra: Partial<Message>): Message {
  return { msg_id: "m1", role: "user", content: "", images: [], content_blocks: [], timestamp: AT, ...extra };
}

interface RowOptions { busy?: boolean; readOnly?: boolean; mobile?: boolean; lastUser?: boolean; display?: Partial<ViewValues>; metadata?: StreamMetadata }

async function rowElement(shown: Message, last: boolean, { busy = false, readOnly = false, mobile = false, lastUser, display = {}, metadata }: RowOptions) {
  const { MessageRow } = await import("../../src/browser/chat/Message.tsx");
  const { defaultViews } = await import("../../src/browser/preferences.ts");
  return <MessageRow message={shown} character="ada" avatar={null} last={last} {...(lastUser === undefined ? {} : { lastUser })} metadata={metadata} display={{ ...defaultViews(), ...display }} busy={busy} mobile={mobile} openImage={() => {}} readOnly={readOnly} />;
}

async function row(shown: Message, last = false, options: RowOptions = {}): Promise<HTMLElement> {
  return (await mount(await rowElement(shown, last, options))).host;
}

const clock = new Date(AT).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

test("a wake's opening note, and one from when Shore called it a heartbeat, are folded away under what they are and when, without the marker they start with", async () => {
  const wake = await row(message({ origin: "autonomous", content: '[wake]\n\n[Your trigger "show" fired.]' }));
  expect(wake.querySelector("details.system-note.wake-note summary")?.textContent).toBe(`Wake · ${clock}`);
  expect(wake.querySelector("details")?.textContent).toBe(`Wake · ${clock}[Your trigger "show" fired.]`);
  expect(wake.querySelector("article") === null).toBe(true);

  const beat = await row(message({ origin: "autonomous", content: "[heartbeat]\n\nNothing new." }));
  expect(beat.querySelector("details")?.textContent).toBe(`Wake · ${clock}Nothing new.`);
  const undated = await row(message({ origin: "autonomous", content: "[wake]\n\nNo clock.", timestamp: "never" }));
  expect(undated.querySelector("summary")?.textContent).toBe("Wake");
});

test("in the wakes thread a wake's opening note says which thread it ran in", async () => {
  const kept = await row(message({ origin: "autonomous", content: '[wake in "main"]\n\n[Your trigger "show" fired.]' }));
  expect(kept.querySelector("details.wake-note summary")?.textContent).toBe(`Wake in main · ${clock}`);
  expect(kept.querySelector("details")?.textContent).toBe(`Wake in main · ${clock}[Your trigger "show" fired.]`);
  const undated = await row(message({ origin: "autonomous", content: '[wake in "side.2"]\n\nNo clock.', timestamp: "never" }));
  expect(undated.querySelector("summary")?.textContent).toBe("Wake in side.2");
  const unnamed = await row(message({ origin: "autonomous", content: '[wake in ""]\n\nNo name.' }));
  expect(unnamed.querySelector("summary")?.textContent).toBe('[wake in ""]');
});

test("the line saying where a wake's working went is shown as it is, with nothing folded under it", async () => {
  const line = await row(message({ role: "system", origin: "autonomous", content: 'This wake\'s working is in "Wakes": 4 tool calls.' }));
  expect(line.querySelector("details") === null).toBe(true);
  expect(line.querySelector("div.system-note")?.textContent).toBe('This wake\'s working is in "Wakes": 4 tool calls.');
  expect(line.querySelector("article") === null).toBe(true);
});

test("any other note Shore left in a thread is folded under its first line, cut at eighty characters, unless that line is all of it", async () => {
  const stopped = await row(message({ role: "system", origin: "autonomous", content: "[wake] was the word.\nSecond line." }));
  expect(stopped.querySelector("summary")?.textContent).toBe("[wake] was the word.");
  expect(stopped.querySelector("details")?.textContent).toBe("[wake] was the word.[wake] was the word.\nSecond line.");
  const long = await row(message({ origin: "autonomous", content: `Told: ${"a".repeat(80)}` }));
  expect(long.querySelector("summary")?.textContent).toBe(`Told: ${"a".repeat(73)}…`);
  const over = await row(message({ origin: "autonomous", content: "d".repeat(81) }));
  expect(over.querySelector("summary")?.textContent).toBe(`${"d".repeat(79)}…`);
  const exact = await row(message({ origin: "autonomous", content: "b".repeat(80) }));
  expect([exact.querySelector("details") === null, exact.querySelector("div.system-note")?.textContent]).toEqual([true, "b".repeat(80)]);
  const spaced = await row(message({ role: "system", origin: "autonomous", content: `  ${"c".repeat(78)}  ` }));
  expect(spaced.querySelector("details") === null).toBe(true);
});

test("a message the character sent from a wake is tagged wake, and what the user and Shore say is shown as theirs", async () => {
  const sent = await row(message({ role: "assistant", origin: "autonomous", content: "Part one.", content_blocks: [{ type: "text", text: "Part one." }] }));
  expect(sent.querySelector("article.message.assistant")?.getAttribute("aria-label")).toBe(`ada, ${clock}`);
  expect(sent.querySelector(".message-meta .tag")?.textContent).toBe("wake");
  expect(sent.querySelector(".message-name")?.textContent).toBe("ada");
  expect(sent.querySelector("details") === null).toBe(true);

  const reply = await row(message({ role: "assistant", content: "Hello.", content_blocks: [{ type: "text", text: "Hello." }] }), true);
  expect(reply.querySelector(".message-meta .tag") === null).toBe(true);
  expect(reply.querySelector("article")?.className).toBe("message assistant  last");
  expect([...reply.querySelectorAll(".message-actions button")].map((each) => each.getAttribute("aria-label"))).toEqual(["Copy", "Edit", "Regenerate", "Another take…", "Delete"]);

  const asked = await row(message({ content: "And then?", content_blocks: [{ type: "text", text: "And then?" }] }));
  expect(asked.querySelector("article.message.user")?.getAttribute("aria-label")).toBe(`You, ${clock}`);
  expect(asked.querySelector(".message-name")?.textContent).toBe("You");
  expect(asked.querySelector(".message-body")?.textContent).toBe("And then?");
  expect([...asked.querySelectorAll(".message-actions button")].map((each) => each.getAttribute("aria-label"))).toEqual(["Copy", "Edit", "Delete"]);

  const system = await row(message({ role: "system", content: "Compacted." }));
  expect(system.querySelector("div.system-note")?.textContent).toBe("Compacted.");
  expect(system.querySelector("details") === null).toBe(true);
});

test("a note that a reply was cut short offers to continue it while it is the newest thing here, and continuing sends no new words", async () => {
  const note = message({ role: "system", content: INTERRUPTED_REPLY_NOTE });
  const offer = (host: HTMLElement) => host.querySelector<HTMLButtonElement>("div.system-note button");
  expect([offer(await row(note)) === null, offer(await row(note, true, { readOnly: true })) === null, offer(await row(message({ role: "system", content: "Something else." }), true)) === null]).toEqual([true, true, true]);
  expect(offer(await row(note, true, { busy: true }))?.disabled).toBe(true);
  const newest = await row(note, true);
  expect([newest.querySelector("div.system-note")?.textContent, offer(newest)?.disabled]).toEqual([`${INTERRUPTED_REPLY_NOTE}Continue response`, false]);
  const before = app.socket().sent.length;
  await click(offer(newest));
  expect(app.sent(before).find((request) => request["type"] === "message")).toMatchObject({ type: "message", text: "", images: [], stream: true });
});

const reply = () => message({ role: "assistant", content: "Hello.", content_blocks: [{ type: "text", text: "Hello." }], model: "claude-fixture" });
const asked = (msg_id = "m1") => message({ msg_id, content: "And then?", content_blocks: [{ type: "text", text: "And then?" }] });

test("a row says when it was sent unless timestamps are off, and with metadata on, the reply's numbers or else the model it came from", async () => {
  const stamped = await row(reply());
  expect([stamped.querySelector(".message-meta time")?.textContent, stamped.querySelector(".message-metadata") === null]).toEqual([clock, true]);
  expect((await row(reply(), false, { display: { timestamps: "off" } })).querySelector("time") === null).toBe(true);
  expect((await row({ ...reply(), timestamp: "never" })).querySelector("time") === null).toBe(true);
  expect((await row(reply(), false, { display: { metadata: "on" } })).querySelector(".message-metadata")?.textContent).toBe("claude-fixture");
  const numbers: StreamMetadata = { model: "claude-counted", tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4 }, timing: { total_ms: 5, ttft_ms: 6 } };
  expect((await row(reply(), false, { display: { metadata: "on" }, metadata: numbers })).querySelector(".message-metadata")?.textContent).toBe("claude-counted · in: 1 · out: 2 · cache: 3 read / 4 write · 5 ms · first token: 6 ms");
  const { model: _model, ...unnamed } = reply();
  expect((await row(unnamed, false, { display: { metadata: "on" } })).querySelector(".message-metadata") === null).toBe(true);
});

test("on a phone a row's actions are in its menu, where Delete is marked as dangerous, and its avatar is smaller", async () => {
  const width = (host: HTMLElement) => host.querySelector<HTMLElement>(".avatar")?.style.width;
  const desk = await row(reply());
  expect([desk.querySelector(".message-actions") === null, desk.querySelector(".message-menu") === null, desk.querySelector(".avatar.user") === null, width(desk)]).toEqual([false, true, true, "36px"]);
  const deskUser = await row(asked());
  expect([deskUser.querySelector(".avatar.user") === null, width(deskUser)]).toEqual([false, "36px"]);
  const phone = await row(reply(), false, { mobile: true });
  expect([phone.querySelector(".message-actions") === null, phone.querySelector(".message-menu") === null, width(phone)]).toEqual([true, false, "32px"]);
  expect(width(await row(asked(), false, { mobile: true }))).toBe("32px");
  await click(phone.querySelector(".message-menu button"));
  expect([...phone.querySelectorAll("[role=menuitem]")].map((item) => [item.textContent, item.className])).toEqual([["Copy", ""], ["Edit", ""], ["Delete", "danger"]]);
  const kept = await row(reply(), true, { mobile: true, readOnly: true });
  await click(kept.querySelector(".message-menu button"));
  expect([...kept.querySelectorAll("[role=menuitem]")].map((item) => item.textContent), "where the thread can only be read").toEqual(["Copy"]);
});

test("Delete asks before it removes a message, and Copy puts the message's words on the clipboard", async () => {
  const written: string[] = [];
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
  try {
    const shown = await row(asked());
    await click(shown.querySelector("button[aria-label=Copy]"));
    expect(written).toEqual(["And then?"]);
    expect(shown.querySelector(".confirm-bar") === null).toBe(true);
    await click(shown.querySelector("button[aria-label=Delete]"));
    expect(shown.querySelector(".confirm-bar")?.textContent).toBe("Delete this message?CancelPurge…Delete");
    await click([...shown.querySelectorAll(".confirm-bar button")].find((each) => each.textContent === "Cancel"));
    expect(shown.querySelector(".confirm-bar") === null).toBe(true);
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const told = spyOn(toasts, "show");
    app.restores.push(() => { told.mockRestore(); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("not allowed")) } });
    await click(shown.querySelector("button[aria-label=Copy]"));
    expect(told.mock.calls).toEqual([["not allowed", "error"]]);
  } finally {
    if (original === undefined) Reflect.deleteProperty(navigator, "clipboard"); else Object.defineProperty(navigator, "clipboard", original);
  }
});

test("the shortcut to edit the last message opens only the user's last message, and not once that message is no longer the last", async () => {
  const editing = (host: HTMLElement) => host.querySelector("textarea[aria-label='Edit message']") !== null;
  const editLast = () => acting(() => { dispatchEvent(new Event("shore:edit-last")); });
  const latest = await mount(await rowElement(asked(), true, { lastUser: true }));
  const earlier = await row(asked("m0"));
  await editLast();
  expect([editing(latest.host), editing(earlier)]).toEqual([true, false]);
  const moved = await mount(await rowElement(asked("m2"), true, { lastUser: true }));
  await moved.update(await rowElement(asked("m2"), false, { lastUser: false }));
  await editLast();
  expect(editing(moved.host)).toBe(false);
});

const NOTED: Message["notes"] = [
  { place: "before", text: "[earlier conversation not shown]" },
  { place: "start", text: '[Their status: "tired" for 2 hours]' },
  { place: "start", text: "[3 hours later · Monday 2026-11-23 · 9:41 PM]" },
  { place: "instead", text: "[wake]\n\nRead this instead." },
  { place: "end", text: "[sent an image]" },
  { place: "after", text: "Write it again." },
];

const notesOf = (host: HTMLElement) => [...host.querySelectorAll(".message-notes")].map((group) => [...group.querySelectorAll(".message-note")].map((note) => [note.getAttribute("data-place"), note.textContent]));

test("what Shore put with a message for the model is shown word for word where the model reads it, with words read in its place marked so, until notes are turned off", async () => {
  const noted = await row({ ...asked(), notes: NOTED });
  expect(notesOf(noted)).toEqual([
    [["before", "[earlier conversation not shown]"]],
    [["start", '[Their status: "tired" for 2 hours]'], ["start", "[3 hours later · Monday 2026-11-23 · 9:41 PM]"], ["instead", "Sent to model instead[wake]\n\nRead this instead."]],
    [["end", "[sent an image]"], ["after", "Write it again."]],
  ]);
  const main = [...(noted.querySelector(".message-main")?.children ?? [])].map((child) => child.className);
  expect(main.slice(0, 5)).toEqual(["message-notes", "message-meta", "message-notes", "message-body", "message-notes"]);
  expect(noted.querySelector(".message-notes")?.getAttribute("aria-label")).toBe("Model notes");
  expect(noted.querySelector(".message-body")?.textContent).toBe("And then?");

  expect(notesOf(await row({ ...asked(), notes: NOTED }, false, { display: { notes: "off" } }))).toEqual([]);
  expect(notesOf(await row(asked()))).toEqual([]);
  expect(notesOf(await row({ ...asked(), notes: [{ place: "end", text: "[sent an image]" }] }))).toEqual([[["end", "[sent an image]"]]]);
});

test("a wake's opening, a line Shore left and a note in the thread show their notes under their own words, and none when notes are off", async () => {
  const read = [{ place: "start" as const, text: "[noon]" }, { place: "instead" as const, text: "[wake]\n\nThe whole opening." }];
  const wake = await row(message({ origin: "autonomous", content: '[wake]\n\n[Your trigger "show" fired.]', notes: read }));
  expect(notesOf(wake)).toEqual([[["start", "[noon]"], ["instead", "Sent to model instead[wake]\n\nThe whole opening."]]]);
  expect(wake.querySelector("details .message-notes") !== null).toBe(true);
  expect(notesOf(await row(message({ origin: "autonomous", content: '[wake]\n\n[Your trigger "show" fired.]', notes: read }), false, { display: { notes: "off" } }))).toEqual([]);

  const kept = [{ place: "instead" as const, text: "[Your working in this wake isn't shown here: 2 tool calls.]" }];
  const line = await row(message({ role: "system", origin: "autonomous", content: 'This wake\'s working is in "Wakes": 2 tool calls.', notes: kept }));
  expect(line.querySelector("div.system-note .message-notes .message-note")?.textContent).toBe("Sent to model instead[Your working in this wake isn't shown here: 2 tool calls.]");

  const left = await row(message({ role: "system", content: "Compacted.", notes: [{ place: "before", text: "[wake]" }] }));
  expect(notesOf(left)).toEqual([[["before", "[wake]"]]]);
  expect(left.querySelector("div.system-note")?.textContent).toBe("Compacted.[wake]");
});

interface Held { name: string; args: unknown; finish: (data: unknown) => Promise<void>; fail: (why: string) => Promise<void> }

function hold(names: string[]): Held[] {
  const held: Held[] = [];
  app.answer((request) => {
    const name = String(request["name"]);
    if (!names.includes(name)) return undefined;
    const rid = request["rid"];
    const deliver = async (frames: unknown[]) => { await acting(async () => { for (const frame of frames) app.socket().receive(frame); await Bun.sleep(10); }); };
    held.push({
      name, args: request["args"],
      finish: (data) => deliver([{ type: "command_output", rid, name, data }, { type: "request_finished", rid, outcome: "completed" }]),
      fail: (why) => deliver([{ type: "request_finished", rid, outcome: "failed", error: { code: "internal_error", message: why } }]),
    });
    return HOLD;
  });
  return held;
}

async function said(): Promise<[string, string][]> {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  return toasts.getSnapshot().map((toast) => [toast.text, toast.tone]);
}

async function quiet(): Promise<void> {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const clear = () => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); };
  await acting(clear);
  app.restores.push(clear);
}

const box = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit message']");
const asks = (held: Held[]) => held.map((each) => [each.name, each.args]);

function press(target: Element | null, key: string, held: { ctrlKey?: boolean; metaKey?: boolean } = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held });
  target?.dispatchEvent(event);
  return event;
}

test("Edit opens the message's words with the caret at their end, takes the newest copy of them, and grows with them up to a bound", async () => {
  let natural = 100;
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.style.height === "auto" ? natural : 999; } });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight"); else Object.defineProperty(HTMLElement.prototype, "scrollHeight", had); });
  const caretAtStart = (event: FocusEvent) => { if (event.target instanceof HTMLTextAreaElement) event.target.setSelectionRange(0, 0); };
  document.addEventListener("focus", caretAtStart, true);
  app.restores.push(() => { document.removeEventListener("focus", caretAtStart, true); });
  const held = hold(["get"]);
  const brought: unknown[] = [];
  replace(app.restores, HTMLElement.prototype, "scrollIntoView", function (this: HTMLElement, options: unknown) { brought.push([this.className, options]); });
  const shown = await row(asked());
  await click(button(shown, "Edit"));
  expect(brought.at(-1)).toEqual(["edit-box", { block: "nearest" }]);
  const area = box(shown);
  expect([area?.value, document.activeElement === area, area?.selectionStart, area?.selectionEnd, area?.disabled, area?.style.height, asks(held)]).toEqual(["And then?", true, 9, 9, false, "102px", [["get", { ref: "m1" }]]]);
  await held[0]?.finish({ ...asked(), content: "And then, later?" });
  expect(area?.value).toBe("And then, later?");
  natural = 600;
  await type(area, "Longer now.");
  expect(area?.style.height).toBe("480px");
  await type(area, "And then, later?");
  const since = app.socket().sent.length;
  await click(button(shown, "Save"));
  expect([box(shown) === null, app.sent(since).filter((request) => request["name"] === "edit")]).toEqual([true, []]);
});

test("words typed into the edit box stay when the newest copy arrives, and Esc or Cancel close it without saving", async () => {
  const held = hold(["get", "edit"]);
  const shown = await row(asked());
  await click(button(shown, "Edit"));
  await type(box(shown), "Mine.");
  await held[0]?.finish({ ...asked(), content: "Theirs." });
  expect(box(shown)?.value).toBe("Mine.");
  let escaped: KeyboardEvent | undefined;
  await acting(() => { escaped = press(box(shown), "Escape"); });
  expect([escaped?.defaultPrevented, box(shown) === null]).toEqual([true, true]);
  await click(button(shown, "Edit"));
  await click(button(shown, "Cancel"));
  expect([box(shown) === null, asks(held).map(([name]) => name)]).toEqual([true, ["get", "get"]]);
});

test("an unchanged message just closes, a changed one is saved with Ctrl or Command and Enter or Save, and Save waits for words", async () => {
  const held = hold(["edit"]);
  const start = app.socket().sent.length;
  const shown = await row(asked());
  await click(button(shown, "Edit"));
  await click(button(shown, "Save"));
  expect([box(shown) === null, held.length]).toEqual([true, 0]);

  await click(button(shown, "Edit"));
  await type(box(shown), "Changed.");
  let entered: KeyboardEvent | undefined;
  await acting(() => { entered = press(box(shown), "Enter"); });
  expect([entered?.defaultPrevented, box(shown) === null, held]).toEqual([false, false, []]);
  await acting(() => { entered = press(box(shown), "Enter", { ctrlKey: true }); });
  expect([entered?.defaultPrevented, asks(held), box(shown)?.disabled, button(shown, "Saving…").disabled]).toEqual([true, [["edit", { ref: "m1", content: "Changed." }]], true, true]);
  await held[0]?.finish({ ref: "m1", edited: true });
  expect(box(shown) === null).toBe(true);

  await click(button(shown, "Edit"));
  await type(box(shown), "Changed again.");
  await acting(() => { entered = press(box(shown), "Enter", { metaKey: true }); });
  expect([entered?.defaultPrevented, asks(held).at(-1)]).toEqual([true, ["edit", { ref: "m1", content: "Changed again." }]]);
  await held[1]?.finish({ ref: "m1", edited: true });

  await click(button(shown, "Edit"));
  await type(box(shown), "   ");
  expect(button(shown, "Save").disabled).toBe(true);
  await type(box(shown), "Third.");
  expect(button(shown, "Save").disabled).toBe(false);
  await click(button(shown, "Save"));
  expect(asks(held).at(-1)).toEqual(["edit", { ref: "m1", content: "Third." }]);
  await held[2]?.finish({ ref: "m1", edited: true });
  expect(app.sent(start).filter((request) => request["type"] === "regen"), "saving alone asks for no reply").toEqual([]);
});

test("the last message sent can be saved and answered afresh in one step once it has been answered, whether or not its words changed", async () => {
  const held = hold(["edit"]);
  const regens = (since: number) => app.sent(since).filter((request) => request["type"] === "regen").length;
  const offered = async (last: boolean, options: RowOptions) => {
    const shown = await row(asked(), last, options);
    await click(button(shown, "Edit"));
    return [...shown.querySelectorAll<HTMLButtonElement>(".edit-actions button")].map((each) => [each.textContent, each.disabled]);
  };
  expect(await offered(false, {}), "an earlier message").toEqual([["Cancel", false], ["Save", false]]);
  expect(await offered(true, { lastUser: true }), "one without a reply").toEqual([["Cancel", false], ["Save", false]]);
  expect(await offered(false, { lastUser: true, busy: true })).toEqual([["Cancel", false], ["Save and regenerate", true], ["Save", false]]);
  const shown = await row(asked(), false, { lastUser: true });
  await click(button(shown, "Edit"));
  let since = app.socket().sent.length;
  await click(button(shown, "Save and regenerate"));
  await acting(() => Bun.sleep(5));
  expect([held.length, regens(since), box(shown) === null]).toEqual([0, 1, true]);
  await click(button(shown, "Edit"));
  await type(box(shown), "Changed.");
  since = app.socket().sent.length;
  await click(button(shown, "Save and regenerate"));
  expect([asks(held), regens(since)], "the words are saved first").toEqual([[["edit", { ref: "m1", content: "Changed." }]], 0]);
  await held[0]?.finish({ ref: "m1", edited: true });
  expect([regens(since), box(shown) === null]).toEqual([1, true]);
  await click(button(shown, "Edit"));
  await type(box(shown), "Again.");
  since = app.socket().sent.length;
  await click(button(shown, "Save and regenerate"));
  await held[1]?.fail("the message is gone");
  expect([regens(since), box(shown)?.value]).toEqual([0, "Again."]);
});

test("an edit the daemon refuses says why and leaves the box open to try again", async () => {
  await quiet();
  const held = hold(["edit"]);
  const shown = await row(asked());
  await click(button(shown, "Edit"));
  await type(box(shown), "Changed.");
  await click(button(shown, "Save"));
  await held[0]?.fail("the message is gone");
  expect([await said(), box(shown)?.value, box(shown)?.disabled, button(shown, "Save").disabled]).toEqual([[["the message is gone", "error"]], "Changed.", false, false]);
});

test("an edit box moved to another message keeps to that message's words, whatever arrives late for the one before", async () => {
  const held = hold(["get"]);
  const view = await mount(await rowElement(asked("m1"), false, {}));
  await click(button(view.host, "Edit"));
  await view.update(await rowElement({ ...asked("m2"), content: "Other words." }, false, {}));
  expect(asks(held)).toEqual([["get", { ref: "m1" }], ["get", { ref: "m2" }]]);
  await held[1]?.finish({ ...asked("m2"), content: "Other words, newer." });
  await held[0]?.finish({ ...asked("m1"), content: "Old words, newer." });
  expect(box(view.host)?.value).toBe("Other words, newer.");
});

test("confirming a delete removes the message, saying which workspace files came back, and a delete that fails says why", async () => {
  await quiet();
  const held = hold(["delete"]);
  const shown = await row(asked());
  await click(button(shown, "Delete"));
  const confirm = () => [...shown.querySelectorAll<HTMLButtonElement>(".confirm-bar button")].find((each) => each.classList.contains("danger"));
  expect([document.activeElement === confirm(), confirm()?.disabled, confirm()?.textContent]).toEqual([true, false, "Delete"]);
  await click(confirm());
  expect([asks(held), confirm()?.disabled, confirm()?.textContent]).toEqual([[["delete", { refs: "m1" }]], true, "Deleting…"]);
  await held[0]?.finish({ deleted: ["m1"], workspace: { restored: ["notes.md"], skipped: [] } });
  expect(await said()).toEqual([["Restored 1 workspace file", "info"]]);

  const other = await row(asked("m2"));
  await click(button(other, "Delete"));
  await click([...other.querySelectorAll(".confirm-bar button")].find((each) => each.textContent === "Delete"));
  await held[1]?.fail("the message is gone");
  expect([(await said()).at(-1), other.querySelector(".confirm-bar") === null]).toEqual([["the message is gone", "error"], true]);
});

const opening = (msg_id = "m1") => message({ msg_id, origin: "autonomous", content: '[wake]\n\n[Your trigger "show" fired.]' });

test("an old wake's opening is only there to be read: it has nothing to press, here or where the thread can only be read", async () => {
  expect([
    (await row(opening())).querySelector("details button") === null, (await row(message({ origin: "autonomous", content: '[wake in "story"]\n\nKept.' }))).querySelector("details button") === null,
    (await row(opening(), false, { readOnly: true })).querySelector("details button") === null, (await row(message({ role: "system", origin: "autonomous", content: "[wake] was the word.\nSecond line." }))).querySelector("details button") === null,
  ]).toEqual([true, true, true, true]);
});

const swiped = (alt_index: number | null, alt_count: number | null): Message => ({ ...reply(), alt_index, alt_count });
const swipe = (host: HTMLElement) => {
  const group = host.querySelector(".swipe");
  return group === null ? null : [...group.querySelectorAll<HTMLButtonElement>("button")].map((each) => [each.getAttribute("aria-label"), each.textContent, each.disabled]);
};

test("a reply's responses can be stepped through when more than one exists", async () => {
  expect(swipe(await row(reply()))).toBeNull();
  expect(swipe(await row(reply(), true))).toBeNull();
  const multi = await row(swiped(0, 2));
  expect(swipe(multi)).toEqual([["Previous response", "", true], ["Response 1 / 2. Show all responses", "1 / 2", false], ["Next response", "", false]]);
  expect([...multi.querySelectorAll(".swipe .icon-button svg")].map((icon) => icon.getAttribute("width"))).toEqual(["16", "16"]);
  expect(swipe(await row(swiped(1, 2)))).toEqual([["Previous response", "", false], ["Response 2 / 2. Show all responses", "2 / 2", false], ["Next response", "", true]]);
  expect(swipe(await row(swiped(1, 2), true))).toEqual([["Previous response", "", false], ["Response 2 / 2. Show all responses", "2 / 2", false], ["Next response", "", true]]);
  expect(swipe(await row(swiped(1, 3), false, { busy: true }))).toEqual([["Previous response", "", true], ["Response 2 / 3. Show all responses", "2 / 3", false], ["Next response", "", true]]);
});

test("the list of responses can be read while a reply is on its way, but none can be picked until it is done", async () => {
  const held = hold(["list_alternatives"]);
  const shown = await row(swiped(1, 2), false, { busy: true });
  await click(button(shown, "Response 2 / 2. Show all responses"));
  await held[0]?.finish(LISTED("Try"));
  expect(picks()).toEqual([["Response 1. Select", "Try 1", true], ["Response 2, active", "Try 2", true]]);
});

test("a reply's other responses can't be stepped through where the thread can only be read", async () => {
  expect(swipe(await row(swiped(1, 3), false, { readOnly: true })) ?? null).toBeNull();
});

test("stepping to another response waits for the daemon before the next step, and says why when it fails", async () => {
  await quiet();
  const held = hold(["alt"]);
  const shown = await row(swiped(1, 3));
  await click(button(shown, "Previous response"));
  expect([asks(held), swipe(shown)?.map(([, , disabled]) => disabled)]).toEqual([[["alt", { ref: "m1", direction: "prev" }]], [true, false, true]]);
  await held[0]?.finish({ ref: "m1", alt_index: 0, position: 1, alt_count: 3, content: "Try 1" });
  expect(swipe(shown)?.map(([, , disabled]) => disabled)).toEqual([false, false, false]);
  await click(button(shown, "Next response"));
  await held[1]?.fail("no later response");
  expect([asks(held).at(-1), await said(), swipe(shown)?.map(([, , disabled]) => disabled)]).toEqual([["alt", { ref: "m1", direction: "next" }], [["no later response", "error"]], [false, false, false]]);
});

const LISTED = (first: string) => ({ ref: "m1", alt_index: 1, position: 2, alt_count: 2, alternatives: [1, 2].map((position) => ({ index: position - 1, position, active: position === 2, content: `${first} ${String(position)}`, images: [], timestamp: AT })) });
const picks = () => [...document.querySelectorAll<HTMLButtonElement>("dialog .alternative-pick")].map((pick) => [pick.getAttribute("aria-label"), pick.querySelector(".alternative-text")?.textContent, pick.disabled]);

test("the list of responses loads under a spinner, shows another when picked, and says why when it can't", async () => {
  const held = hold(["list_alternatives", "alt"]);
  const shown = await row(swiped(1, 2), true);
  await click(button(shown, "Response 2 / 2. Show all responses"));
  expect([document.querySelector("dialog [role=status]")?.getAttribute("aria-label"), document.querySelector("dialog [role=alert]") === null, asks(held)]).toEqual(["Loading responses", true, [["list_alternatives", { ref: "m1" }]]]);
  await held[0]?.finish(LISTED("Try"));
  expect([document.querySelector("dialog [role=status]") === null, picks()]).toEqual([true, [["Response 1. Select", "Try 1", false], ["Response 2, active", "Try 2", false]]]);
  await click(button(document.body, "Response 1. Select"));
  expect([asks(held).at(-1), picks().map(([, , disabled]) => disabled)]).toEqual([["alt", { ref: "m1", position: 1 }], [true, true]]);
  await held[1]?.finish({ ref: "m1", alt_index: 0, position: 1, alt_count: 2, content: "Try 1" });
  expect(document.querySelector("dialog") === null).toBe(true);

  await click(button(shown, "Response 2 / 2. Show all responses"));
  await held[2]?.finish(LISTED("Try"));
  await click(button(document.body, "Response 1. Select"));
  await held[3]?.fail("that response is gone");
  expect([document.querySelector("dialog [role=alert]")?.textContent, picks().map(([, , disabled]) => disabled)]).toEqual(["that response is gone", [false, false]]);
  await click(button(document.body, "Close"));

  await click(button(shown, "Response 2 / 2. Show all responses"));
  await held[4]?.fail("the archive is busy");
  expect([document.querySelector("dialog [role=alert]")?.textContent, document.querySelector("dialog [role=status]") === null, picks()]).toEqual(["the archive is busy", true, []]);
});

test("a reply that failed partway says so, with why, and the list of responses tags each one that failed", async () => {
  const failed = await row(message({ role: "assistant", content: "Half of", content_blocks: [{ type: "text", text: "Half of" }], failed: "agy went silent" }), true);
  expect([failed.querySelector(".prose")?.textContent, failed.querySelector(".reply-failed")?.textContent]).toEqual(["Half of", "Response failed partway through: agy went silent"]);
  expect((await row(message({ role: "assistant", content: "Whole." }), true)).querySelector(".reply-failed") === null).toBe(true);

  const held = hold(["list_alternatives"]);
  const shown = await row(swiped(1, 2), true);
  await click(button(shown, "Response 2 / 2. Show all responses"));
  const listing = LISTED("Try");
  await held[0]?.finish({ ...listing, alternatives: listing.alternatives.map((alternative) => alternative.position === 1 ? { ...alternative, failed: "agy went silent", timestamp: "2026-10-30T09:05:00.000Z" } : alternative) });
  const earlier = new Date("2026-10-30T09:05:00.000Z").toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  expect([...document.querySelectorAll("dialog .alternative-head")].map((head) => [...head.querySelectorAll(".tag, time")].map((each) => each.textContent))).toEqual([["failed", earlier], ["active", clock]]);
});

test("a call that was cut off is shown open after the reply, before why it failed, and can be copied or folded away", async () => {
  const cut = message({ role: "assistant", content: "Now.", content_blocks: [{ type: "text", text: "Now." }], failed: "refused", cut_off: [{ name: "bash", input: { command: "echo one\necho two" } }, { name: "read", input: {} }] });
  const shown = await row(cut, true);
  const calls = [...shown.querySelectorAll(".message-main > .tool.cut-off")];
  expect(calls.map((call) => [call.className, call.querySelector(".tool-head")?.textContent, call.querySelector(".tool-head")?.getAttribute("aria-expanded"), call.querySelector(".tool-body pre")?.textContent])).toEqual([
    ["tool cut-off open", "bashecho oneCut off before it ran", "true", "command: echo one\necho two"],
    ["tool cut-off open", "readCut off before it ran", "true", undefined],
  ]);
  const head = calls[0]?.querySelector(".tool-head") ?? document.createElement("div");
  expect(await iconsIn(head)).toEqual(["terminal 14", "alert 14", "chevronUp 14"]);
  expect(calls[1]?.nextElementSibling?.className).toBe("reply-failed");
  expect(calls[0]?.previousElementSibling?.className).toBe("message-body");
  const copied = spyOn(navigator.clipboard, "writeText").mockImplementation(() => Promise.resolve());
  try {
    const copy = button(shown, "Copy code");
    expect([copy.textContent, await iconsIn(copy)]).toEqual(["Copy", ["copy 13"]]);
    await click(copy);
    expect(copied.mock.calls).toEqual([["echo one\necho two"]]);
    expect([copy.getAttribute("aria-label"), copy.textContent, await iconsIn(copy)]).toEqual(["Copied code", "Copied", ["check 13"]]);
  } finally {
    copied.mockRestore();
  }
  await click(head);
  expect([calls[0]?.className, calls[0]?.querySelector(".tool-body") === null, (await iconsIn(head)).at(-1)]).toEqual(["tool cut-off ", true, "chevronDown 14"]);

  const toolless = await row(cut, true, { display: { tools: "off" } });
  expect([toolless.querySelector(".cut-off") === null, toolless.querySelector(".reply-failed") === null]).toEqual([true, false]);
  expect((await row(message({ role: "assistant", content: "Whole." }), true)).querySelector(".cut-off") === null).toBe(true);
});

test("the list of responses moved to another message shows that message's, and a failure that arrives late for the one before says nothing", async () => {
  const held = hold(["list_alternatives"]);
  const view = await mount(await rowElement(swiped(1, 2), true, {}));
  await click(button(view.host, "Response 2 / 2. Show all responses"));
  await view.update(await rowElement({ ...swiped(1, 2), msg_id: "m2" }, true, {}));
  expect(asks(held)).toEqual([["list_alternatives", { ref: "m1" }], ["list_alternatives", { ref: "m2" }]]);
  await held[1]?.finish({ ...LISTED("New"), ref: "m2" });
  await held[0]?.fail("too late");
  expect([document.querySelector("dialog [role=alert]") === null, picks().map(([, text]) => text)]).toEqual([true, ["New 1", "New 2"]]);
});

const settle = async (): Promise<void> => { await acting(async () => { await Bun.sleep(10); }); };

function answerHeld(name: string, data: unknown): void {
  const held = app.socket().sent.filter((request) => request["name"] === name).at(-1);
  app.socket().receive({ type: "command_output", rid: held?.["rid"], name, data });
  app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
}

const swipeButtons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>(".swipe button")].map((item) => [item.getAttribute("aria-label"), item.disabled]);
const takes = (alt_index: number, alt_count: number) => ({ ...reply(), alt_index, alt_count });

test("a reply with more than one response can be stepped through, and the arrows wait while the reply is busy or a step is being taken", async () => {
  expect((await row(reply())).querySelector(".swipe") === null).toBe(true);
  expect((await row(reply(), true)).querySelector(".swipe") === null).toBe(true);
  expect(swipeButtons(await row(takes(0, 2)))).toEqual([["Previous response", true], ["Response 1 / 2. Show all responses", false], ["Next response", false]]);
  const older = await row(takes(1, 2));
  expect(swipeButtons(older)).toEqual([["Previous response", false], ["Response 2 / 2. Show all responses", false], ["Next response", true]]);
  expect([...older.querySelectorAll(".swipe .icon-button svg")].map((icon) => icon.getAttribute("width"))).toEqual(["16", "16"]);
  expect(swipeButtons(await row(takes(1, 3), true, { busy: true }))).toEqual([["Previous response", true], ["Response 2 / 3. Show all responses", false], ["Next response", true]]);

  app.answer((request) => request["name"] === "alt" ? HOLD : undefined);
  const newest = await row(takes(1, 2), true);
  const since = app.socket().sent.length;
  await click(newest.querySelector("button[aria-label='Previous response']"));
  expect(app.sent(since).filter((request) => request["name"] === "alt").map((request) => request["args"])).toEqual([{ ref: "m1", direction: "prev" }]);
  expect(swipeButtons(newest)).toEqual([["Previous response", true], ["Response 2 / 2. Show all responses", false], ["Next response", true]]);
  await acting(() => { answerHeld("alt", { ref: "m1", alt_index: 0, position: 1, alt_count: 2, content: "Hello." }); });
  await settle();
  expect(swipeButtons(newest)).toEqual([["Previous response", false], ["Response 2 / 2. Show all responses", false], ["Next response", true]]);
});

const FOUND_LINE = "▶ 2026-11-10 Tue 09:06  you: the match  m_7 (thread story)";
const SEARCH = ["Found 1 message:", FOUND_LINE, "Ask for more around it with before and after."].join("\n");

function searched(output: string): Message {
  return message({ msg_id: "m_search", role: "assistant", content_blocks: [
    { type: "tool_use", id: "t1", name: "chat_logs", input: { action: "search", query: "the match" } },
    { type: "tool_result", tool_use_id: "t1", content: output },
  ] });
}

const segment = (index: number) => ({
  index, first_message_at: "2026-11-01T00:00:00Z", last_message_at: "2026-11-02T00:00:00Z", compacted_at: "2026-11-03T00:00:00Z", turn_count: 12, excluded: true,
  label: null, note: null, memory_before: null, memory_after: null, handover: null,
});
const kept = (storyExcluded: boolean) => [{ thread: "story", segment: 3, excluded: storyExcluded }, { thread: "main", segment: null, excluded: false }, { thread: "side", segment: 1, excluded: true }];
const copies = (host: HTMLElement) => [...host.querySelectorAll(".chat-log .message-copy")].map((copy) => {
  const action = copy.querySelector("button");
  return [copy.className, copy.textContent, action?.getAttribute("aria-label") ?? null, action?.disabled ?? null];
});

async function openTool(host: HTMLElement): Promise<void> {
  await click(host.querySelector(".tool-head"));
  await settle();
}

test("a chat log search in a tool call shows where each message it found is kept, and a kept copy can be left out of search or put back, one change at a time", async () => {
  let storyExcluded = false;
  app.answer((request) => {
    if (request["name"] !== "segments") return undefined;
    return (request["args"] as { action: string }).action === "find" ? { character: "ada", found: [{ msg_id: "m_7", copies: kept(storyExcluded) }] } : HOLD;
  });
  const since = app.socket().sent.length;
  const shown = await row(searched(SEARCH));
  const looked = () => app.sent(since).filter((request) => request["name"] === "segments").map((request) => request["args"]);
  expect(looked()).toEqual([]);
  await openTool(shown);
  expect(looked()).toEqual([{ action: "find", msg_ids: ["m_7"] }]);
  expect(shown.querySelector(".chat-log")?.textContent).toBe(`Found 1 message:\n${FOUND_LINE}story segment 3Excludemain, not compactedside segment 1, excludedInclude\nAsk for more around it with before and after.`);
  expect(copies(shown)).toEqual([
    ["message-copy", "story segment 3Exclude", "Exclude story segment 3 from search", false],
    ["message-copy", "main, not compacted", null, null],
    ["message-copy excluded", "side segment 1, excludedInclude", "Include side segment 1 in search", false],
  ]);

  await click(shown.querySelector("button[aria-label='Exclude story segment 3 from search']"));
  expect(looked().at(-1)).toEqual({ action: "exclude", index: 3, thread: "story" });
  expect(copies(shown).map(([, , , disabled]) => disabled)).toEqual([true, null, true]);
  storyExcluded = true;
  await acting(() => { answerHeld("segments", { character: "ada", thread: "story", action: "exclude", segment: segment(3) }); });
  await settle();
  expect(looked().slice(2)).toEqual([{ action: "find", msg_ids: ["m_7"] }]);
  expect(copies(shown)).toEqual([
    ["message-copy excluded", "story segment 3, excludedInclude", "Include story segment 3 in search", false],
    ["message-copy", "main, not compacted", null, null],
    ["message-copy excluded", "side segment 1, excludedInclude", "Include side segment 1 in search", false],
  ]);

  await click(shown.querySelector("button[aria-label='Include side segment 1 in search']"));
  expect(looked().at(-1)).toEqual({ action: "include", index: 1, thread: "side" });
  await acting(() => { answerHeld("segments", { character: "ada", thread: "side", action: "include", segment: { ...segment(1), excluded: false } }); });
  await settle();
  expect([looked().length, app.state().workspace.getSnapshot().error]).toEqual([5, ""]);
});

test("a chat log with no messages in it looks nothing up, and an answer that finds nothing adds nothing and reports nothing", async () => {
  const since = app.socket().sent.length;
  const empty = await row(searched("No messages matched."));
  await openTool(empty);
  expect([empty.querySelector(".chat-log")?.textContent, app.sent(since).filter((request) => request["name"] === "segments")]).toEqual(["No messages matched.", []]);

  app.state().workspace.dismissError();
  app.answer((request) => request["name"] === "segments" ? { character: "ada", thread: "story", count: 0, segments: [] } : undefined);
  const odd = await row(searched(SEARCH));
  await openTool(odd);
  expect([copies(odd), app.state().workspace.getSnapshot().error]).toEqual([[], ""]);
});

test("a chat log search shows where its messages are kept even when React mounts it twice to check it", async () => {
  app.answer((request) => request["name"] === "segments" ? { character: "ada", found: [{ msg_id: "m_7", copies: kept(false) }] } : undefined);
  const { host } = await mount(<StrictMode>{await rowElement(searched(SEARCH), false, {})}</StrictMode>);
  await openTool(host);
  expect(copies(host).map(([, text]) => text)).toEqual(["story segment 3Exclude", "main, not compacted", "side segment 1, excludedInclude"]);
});

test("Purge… in place of a delete closes the question and asks to purge the reply or the message", async () => {
  const { PURGE_EVENT } = await import("../../src/browser/chat/purge.tsx");
  const wanted: unknown[] = [];
  const heard = (event: Event) => { wanted.push((event as CustomEvent).detail); };
  addEventListener(PURGE_EVENT, heard);
  app.restores.push(() => { removeEventListener(PURGE_EVENT, heard); });
  const held = hold(["delete"]);
  for (const [shown, opener] of [[asked(), "Delete"], [message({ msg_id: "m2", role: "assistant", content: "Yes.", content_blocks: [{ type: "text", text: "Yes." }] }), "Delete"]] as const) {
    const host = await row(shown);
    await click(button(host, opener));
    await click(button(host, "Purge…"));
    expect(host.querySelector(".confirm-bar") === null).toBe(true);
  }
  expect(wanted).toEqual([{ kind: "message", ref: "m1" }, { kind: "reply", ref: "m2" }]);
  const busy = await row(asked("m4"));
  await click(button(busy, "Delete"));
  await click([...busy.querySelectorAll<HTMLButtonElement>(".confirm-bar button")].find((each) => each.classList.contains("danger")));
  expect([asks(held), button(busy, "Purge…").disabled]).toEqual([[["delete", { refs: "m4" }]], true]);
});

describe("in a thread a reminder opened", () => {
  const SET = "2026-10-28T08:00:00.000Z";
  const day = (at: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options).format(Date.parse(at));
  const rang = day(AT, { weekday: "long", hour: "numeric", minute: "2-digit" });
  const set = day(SET, { day: "numeric", month: "long" });
  const listing = (wake: ThreadWakeView, on = "story") => ({
    character: "ada", current: "story",
    threads: [
      { id: "main", created_at: AT, current: false },
      { id: "story", created_at: AT, current: true, ...(on === "story" ? { wake } : {}) },
      { id: "garden", label: "Garden talk", created_at: AT, current: false, ...(on === "garden" ? { wake } : {}) },
    ],
  });
  const opener = message({ origin: "autonomous", content: "Water the beans.\n\nIt's been dry." });

  test("the note that opened it is a card that says whose reminder, when it rang, how often, and when and where it was set, folded over the note in full", async () => {
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, set: SET, every: "1d", from: "garden" })); });
    const card = await row(opener);
    const summary = card.querySelector("details.wake-card summary");
    expect(summary?.querySelector(".wake-card-head")?.textContent).toBe(`ada’s reminder · ${rang} · daily · set ${set} in Garden talk`);
    expect(summary?.querySelector(".wake-card-note")?.textContent).toBe("“Water the beans”");
    expect(summary?.querySelector("svg")?.getAttribute("width")).toBe("18");
    expect(card.querySelector(".wake-card-body")?.textContent).toBe("Water the beans.It's been dry.");
    expect([card.querySelector("article") === null, card.querySelector(".system-note") === null]).toEqual([true, true]);
  });

  test("a reminder on a trigger says so in place of how often it is checked", async () => {
    const { workspace } = app.state();
    const reminder = (id: number, more = {}) => ({ id, at: AT, note: "Water the beans", created_at: SET, created_by: "character", every: "1d", ...more });
    await acting(async () => { workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, every: "1d" })); });
    const card = async (reminders: unknown[]) => {
      app.answer((request) => request["name"] === "list_reminders" ? { character: "ada", reminders } : undefined);
      await acting(() => workspace.refreshReminders());
      const shown = await row(opener);
      return [shown.querySelector(".wake-card-head")?.textContent, await iconsIn(shown)];
    };
    expect(await card([reminder(1, { check: "./dry" })])).toEqual([`ada’s reminder · ${rang} · on trigger`, ["trigger 18"]]);
    expect(await card([reminder(1), reminder(2, { check: "./dry" })]), "only its own").toEqual([`ada’s reminder · ${rang} · daily`, ["reminder 18"]]);
    await card([]);
  });

  test("names the thread it was set in by its id when that thread is gone, and leaves out what it doesn't know", async () => {
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, set: SET, from: "gone" })); });
    expect((await row(opener)).querySelector(".wake-card-head")?.textContent).toBe(`ada’s reminder · ${rang} · set ${set} in gone`);
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, set: SET })); });
    expect((await row(opener)).querySelector(".wake-card-head")?.textContent).toBe(`ada’s reminder · ${rang} · set ${set}`);
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, from: "garden" })); });
    expect((await row(opener)).querySelector(".wake-card-head")?.textContent).toBe(`ada’s reminder · ${rang}`);
  });

  test("the thread it was set in opens, and the click doesn't also unfold the card", async () => {
    app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: "garden", changed: true } : undefined);
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT, set: SET, from: "garden" })); });
    const card = await row(opener);
    const since = app.socket().sent.length;
    const linkClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    await acting(() => { button(card, "Garden talk").dispatchEvent(linkClick); });
    expect([linkClick.defaultPrevented, app.sent(since).filter((request) => request["name"] === "switch_thread").map((request) => request["args"])]).toEqual([true, [{ name: "garden", resync: true }]]);
    const { focusDone, pendingFocus } = await import("../../src/browser/chat/focus.ts");
    expect(pendingFocus("garden"), "at what the user had said there by the time it was set").toEqual({ thread: "garden", askedAt: SET });
    focusDone();
  });

  test("only the user's side of the opening is a card, and only in the thread the reminder opened", async () => {
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT })); });
    expect((await row(message({ content: "Water the beans." }))).querySelector(".wake-card") === null).toBe(true);
    expect((await row(message({ role: "system", origin: "autonomous", content: "Shore stopped this wake at its time limit." }))).querySelector(".wake-card") === null).toBe(true);
    await acting(async () => { app.state().workspace.applyThreadListing(listing({ reminder: 1, note: "Water the beans", at: AT }, "garden")); });
    expect((await row(opener)).querySelector(".wake-card") === null).toBe(true);
  });
});

test("a selected message's keys copy, quote, edit, delete, like, step through its responses and open its steps", async () => {
  const written: string[] = [];
  replace(app.restores, navigator, "clipboard", { writeText: async (text: string) => { written.push(text); return await Promise.resolve(); } });
  const quoted: unknown[] = [];
  const hear = (event: Event) => { quoted.push((event as CustomEvent).detail); };
  addEventListener("shore:quote", hear);
  app.restores.push(() => { removeEventListener("shore:quote", hear); localStorage.clear(); });
  const { selectMessage } = await import("../../src/browser/ui/focus.ts");
  const { replyMarks } = app.state();
  const spoken = message({ role: "assistant", content: "Hello there.", content_blocks: [{ type: "thinking", thinking: "Hm." }, { type: "text", text: "Hello there." }], alt_count: 3, alt_index: 1 });
  const marks: unknown[] = [];
  const mark = spyOn(replyMarks, "mark").mockImplementation(async (_scope, shown, position, what) => { marks.push([shown.msg_id, position, what.kind]); return await Promise.resolve({ ref: shown.msg_id, position, attempt: "a1", phrase: null, changed: true, marks: [] }); });
  app.restores.push(() => { mark.mockRestore(); });
  const ready = async (shown: Message, options: RowOptions = {}) => {
    const view = await mount(await rowElement(shown, false, options));
    const article = view.host.querySelector("article");
    if (article === null) throw new Error("no message");
    const pressed = async (key: string, init: KeyboardEventInit = {}, target: Element = article) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await acting(async () => { target.dispatchEvent(event); await Bun.sleep(5); });
      return event.defaultPrevented;
    };
    await acting(() => { selectMessage(article); });
    return { ...view, article, press: pressed, selected: () => document.activeElement === article };
  };
  const view = await ready(spoken);
  expect([await view.press("c"), written]).toEqual([true, ["Hello there."]]);
  expect([await view.press("q"), quoted]).toEqual([true, ["Hello there."]]);
  expect([await view.press("e"), document.activeElement?.getAttribute("aria-label")]).toEqual([true, "Edit message"]);
  expect(await view.press("c"), "a message being edited has no keys of its own").toBe(false);
  await view.press("Escape", {}, document.activeElement ?? view.article);
  expect([view.host.querySelector("textarea") === null, view.selected()]).toEqual([true, true]);
  for (const key of ["Delete", "Backspace"]) {
    expect([await view.press(key), document.activeElement?.textContent], key).toEqual([true, "Delete"]);
    expect(await view.press("x", {}, document.activeElement ?? view.article)).toBe(false);
    expect([await view.press("Escape", {}, document.activeElement ?? view.article), view.host.querySelector(".confirm-bar") === null, view.selected()]).toEqual([true, true, true]);
  }
  const steps = () => view.host.querySelector(".message-body button[aria-expanded]")?.getAttribute("aria-expanded");
  const before = steps();
  expect([await view.press("o"), steps() === before]).toEqual([true, false]);
  let since = app.socket().sent.length;
  const swipes = () => app.sent(since).filter((request) => request["name"] === "alt").map((request) => request["args"]);
  expect([await view.press("l"), await view.press("d"), marks, swipes()]).toEqual([true, true, [["m1", 2, "like"], ["m1", 2, "dislike"]], []]);
  const unfolded = steps();
  await view.press("ArrowLeft");
  expect([swipes(), steps() === unfolded], "its steps stay as they were").toEqual([[{ ref: "m1", direction: "prev" }], true]);
  await view.unmount();
  since = app.socket().sent.length;
  const onward = await ready(spoken);
  await onward.press("ArrowRight");
  expect(swipes()).toEqual([{ ref: "m1", direction: "next" }]);
  expect([await onward.press("j"), await onward.press("k"), await onward.press("z"), await onward.press("c", { ctrlKey: true })], "moving between messages is the thread's, and the rest is the page's").toEqual([false, false, false, false]);
  expect([await onward.press("c", {}, onward.host.querySelector("button") ?? onward.article), written.length], "a button in it keeps its keys").toEqual([false, 1]);
  await onward.unmount();
  since = app.socket().sent.length;
  const newest = await ready({ ...spoken, alt_index: 2 });
  await newest.press("ArrowRight");
  expect(app.sent(since).filter((request) => request["type"] === "regen" || request["name"] === "alt"), "past the last there is no other, and none is asked for").toEqual([]);
  await newest.unmount();

  since = app.socket().sent.length;
  const busy = await ready(spoken, { busy: true });
  await busy.press("ArrowLeft");
  expect(swipes()).toEqual([]);
  await busy.unmount();
  const locked = await ready(spoken, { readOnly: true });
  for (const key of ["q", "e", "Delete", "ArrowLeft", "c"]) await locked.press(key);
  expect([quoted.length, locked.host.querySelector("[aria-label='Edit message'], .confirm-bar") === null, swipes(), written.length], "one that is only to be read can still be copied").toEqual([1, true, [], 2]);
  await locked.unmount();
  const question = await ready(message({ content: "And?", content_blocks: [{ type: "text", text: "And?" }], alt_count: 2 }));
  for (const key of ["l", "d", "ArrowLeft", "o"]) await question.press(key);
  expect([marks.length, swipes()], "only a response is liked or has others").toEqual([2, []]);
  await question.unmount();
  mark.mockImplementation(async () => await Promise.reject(new Error("the mark was lost")));
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const lost = await ready(spoken);
  await lost.press("l");
  expect(toasts.getSnapshot().at(-1)?.text).toBe("the mark was lost");
  localStorage.setItem("shore.key-bindings", JSON.stringify({ "copy-message": ["Y"] }));
  expect([await lost.press("c"), await lost.press("y"), written.length]).toEqual([false, true, 3]);
});
