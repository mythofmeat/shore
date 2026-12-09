import { afterEach, expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { LISTING } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", compaction: true, home: false, current: false, tags: ["Work"] };
const LAMP: ThreadView = { id: "lamp", created_at: "2026-11-03T00:00:00Z", compaction: true, home: false, current: false, tags: ["Play", "work"] };
const GONE: ThreadView = { id: "gone", created_at: "2026-11-03T00:00:00Z", compaction: true, home: false, current: false, tags: ["Old"], archived: "2026-11-04T00:00:00Z" };

afterEach(async () => {
  await acting(() => { app.state().workspace.applyThreadListing(LISTING); });
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE, LAMP, GONE], ...over };
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text]) => text);
}

const commands = (since: number) => app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]]);
const submit = () => document.body.querySelector<HTMLButtonElement>("dialog button[type=submit]");
const field = (name: string) => [...document.body.querySelectorAll("dialog input, dialog select")].find((control) => (control.closest("label")?.textContent ?? "").startsWith(name));

async function dialog(element: (close: () => void) => ReactElement) {
  let closed = 0;
  const view = await mount(element(() => { closed += 1; }));
  return { ...view, closed: () => closed, title: () => document.body.querySelector("dialog h2")?.textContent, text: () => document.body.querySelector("dialog p.form-text")?.textContent };
}

async function threadDialog(kind: "archive" | "tags", thread: string, state: ChromeSnapshot) {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  return await dialog((close) => <ThreadDialogs state={state} request={{ kind, thread }} close={close} />);
}

test("archiving a thread says whether Shore moves to the home thread, then archives it, fetches the threads again and says so", async () => {
  const toasts = await toastSpy();
  app.answer((request) => request["name"] === "archive_thread" ? LISTING : undefined);
  const elsewhere = await threadDialog("archive", "side", await chrome());
  expect(elsewhere.text()).toBe("The thread is removed from the sidebar. Its messages stay searchable.");
  await elsewhere.unmount();
  const here = await threadDialog("archive", "side", await chrome({ thread: "side" }));
  expect([here.title(), here.text(), submit()?.className]).toEqual(["Archive “By the lamp”?", "The thread is removed from the sidebar and Shore switches to the home thread. Its messages stay searchable.", "button danger"]);
  const since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), toasts(), here.closed()]).toEqual([[["archive_thread", { name: "side" }], ["list_threads", {}]], ["Archived “By the lamp”"], 1]);
});

test("a thread's tags are taken off with their buttons, added by typing one and pressing Enter or by choosing one other threads have, in the spelling they have, and saved together", async () => {
  app.answer((request) => request["name"] === "thread_tags" ? LISTING : undefined);
  const view = await threadDialog("tags", "side", await chrome());
  const pills = () => [...document.body.querySelectorAll("dialog .tag-pill")].map((pill) => pill.textContent);
  const offers = () => [...document.body.querySelectorAll("dialog .tag-offers button")].map((offer) => offer.textContent);
  const input = () => field("Add a tag") as HTMLInputElement | undefined;
  const press = async (key: string) => { const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); await acting(() => { input()?.dispatchEvent(event); }); return event.defaultPrevented; };
  const enter = async () => press("Enter");
  expect([view.title(), pills(), offers()], "a tag only an archived thread has isn't offered, and Work is the same tag as work").toEqual(["Tags for “By the lamp”", ["Work"], ["Play"]]);
  expect([button(document.body, "Remove Work").querySelector("svg")?.getAttribute("width"), document.body.querySelector("dialog .tag-offers button svg")?.getAttribute("width")]).toEqual(["12", "12"]);
  await click(button(document.body, "Remove Work"));
  expect([pills(), document.body.querySelector("dialog .tag-list .muted")?.textContent, offers()]).toEqual([[], "No tags yet.", ["Work", "Play"]]);
  await type(input(), "  play ");
  expect([await press("a"), pills()], "only Enter adds what is typed").toEqual([false, []]);
  expect(await enter(), "Enter adds it instead of saving the dialog").toBe(true);
  await type(input(), "PLAY");
  await enter();
  expect([pills(), input()?.value, offers()], "typed, a tag takes the spelling it already has, and once is enough").toEqual([["Play"], "", ["Work"]]);
  await click(document.body.querySelector("dialog .tag-offers button"));
  await type(input(), "Drafts");
  const since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since)[0], view.closed()], "a tag still being typed is saved with the rest").toEqual([["thread_tags", { name: "side", tags: ["Play", "Work", "Drafts"] }], 1]);
  await view.unmount();
  const again = await threadDialog("tags", "side", await chrome());
  const sent = app.socket().sent.length;
  expect(await enter(), "Enter with nothing typed saves").toBe(false);
  await acting(() => { input()?.closest("form")?.requestSubmit(); });
  await settle();
  expect([commands(sent)[0], again.closed()]).toEqual([["thread_tags", { name: "side", tags: ["Work"] }], 1]);
});

test("a thread on hold shows on hold among its tags, where it can't be taken off", async () => {
  await threadDialog("tags", "lamp", await chrome({ threads: [HOME, { ...LAMP, on_hold: true, tags: [] }] }));
  const pill = document.body.querySelector("dialog .tag-pill.fixed");
  expect([pill?.textContent, pill?.getAttribute("title"), pill?.querySelector("button"), pill?.querySelector("svg")?.getAttribute("width"), document.body.querySelector("dialog .tag-list .muted")]).toEqual(["on hold", "It comes off when you resume the thread", null, "12", null]);
});

test("a tag is renamed or taken off every thread from its own dialog, the name waiting to be filled in, and the sidebar takes the list that comes back", async () => {
  const back = { ...LISTING, threads: [HOME, { ...SIDE, tags: ["Plans"] }] };
  app.answer((request) => request["name"] === "thread_tag_rename" || request["name"] === "thread_tag_delete" ? back : undefined);
  const { TagDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const renamed = await dialog((close) => <TagDialogs request={{ kind: "rename", tag: "Work" }} close={close} />);
  expect([renamed.title(), (field("Name") as HTMLInputElement | undefined)?.value, submit()?.textContent, submit()?.disabled]).toEqual(["Rename the tag “Work”", "Work", "Rename", false]);
  await type(field("Name"), " ");
  expect(submit()?.disabled).toBe(true);
  await type(field("Name"), " Plans ");
  let since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), app.state().workspace.getSnapshot().threads.find((thread) => thread.id === "side")?.tags, renamed.closed()]).toEqual([[["thread_tag_rename", { name: "Work", to: "Plans" }]], ["Plans"], 1]);
  await renamed.unmount();

  const deleted = await dialog((close) => <TagDialogs request={{ kind: "delete", tag: "Plans" }} close={close} />);
  expect([deleted.title(), deleted.text(), submit()?.textContent, submit()?.className]).toEqual(["Remove the tag “Plans”?", "It comes off every thread that has it. The threads themselves stay as they are.", "Remove", "button danger"]);
  since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), deleted.closed()]).toEqual([[["thread_tag_delete", { name: "Plans" }]], 1]);
  expect(button(document.body, "Cancel").textContent).toBe("Cancel");
});
