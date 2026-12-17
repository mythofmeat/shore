import { afterEach, expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";

import type { ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { LISTING } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", current: false };
const LAMP: ThreadView = { id: "lamp", created_at: "2026-11-03T00:00:00Z", current: false, project: "old" };
const GONE: ThreadView = { id: "gone", created_at: "2026-11-03T00:00:00Z", current: false, archived: "2026-11-04T00:00:00Z" };
const project = (id: string, name: string, archived?: string): ProjectView => ({ id, name, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...(archived === undefined ? {} : { archived }) });
const PROJECTS = [project("stories", "Stories"), project("work", "Work"), project("old", "Old", "2026-11-05T00:00:00Z")];

afterEach(async () => {
  await acting(() => { app.state().workspace.applyThreadListing(LISTING); });
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE, LAMP, GONE], projects: PROJECTS, ...over };
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text]) => text);
}

const commands = (since: number) => app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]]);
const submit = () => document.body.querySelector<HTMLButtonElement>("dialog button[type=submit]");
const name = () => document.body.querySelector<HTMLInputElement>("dialog label.field input");
const ask = () => document.body.querySelector<HTMLInputElement>("dialog label.check input[type=checkbox]");
const field = (label: string) => [...document.body.querySelectorAll("dialog input, dialog select")].find((control) => (control.closest("label")?.textContent ?? "").startsWith(label));

async function dialog(element: (close: () => void) => ReactElement) {
  let closed = 0;
  const view = await mount(element(() => { closed += 1; }));
  return { ...view, closed: () => closed, title: () => document.body.querySelector("dialog h2")?.textContent, text: () => document.body.querySelector("dialog p.form-text")?.textContent };
}

async function threadDialog(kind: "archive" | "edit" | "move", thread: string, state: ChromeSnapshot) {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  return await dialog((close) => <ThreadDialogs state={state} request={{ kind, thread }} close={close} />);
}

test("archiving a thread says that Shore switches to the most recently active of the others when it is the open one, then archives it, fetches the threads again and says so", async () => {
  const toasts = await toastSpy();
  app.answer((request) => request["name"] === "archive_thread" ? LISTING : undefined);
  const elsewhere = await threadDialog("archive", "side", await chrome());
  expect(elsewhere.text()).toBe("This thread will move to Archived. ada will no longer see it in its overview, though its messages remain searchable.");
  await elsewhere.unmount();
  const here = await threadDialog("archive", "side", await chrome({ thread: "side" }));
  expect([here.title(), here.text(), submit()?.className]).toEqual(["Archive “By the lamp”?", "This thread will move to Archived and Shore will switch to your most recently active thread. ada will no longer see it in its overview, though its messages remain searchable.", "button danger"]);
  const since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), toasts(), here.closed()]).toEqual([[["archive_thread", { name: "side" }], ["list_threads", {}]], ["Archived “By the lamp”"], 1]);
});

test("archiving a thread can also exclude it from character search, changing the wording, button, command args and toast", async () => {
  const toasts = await toastSpy();
  app.answer((request) => request["name"] === "archive_thread" ? LISTING : undefined);
  const view = await threadDialog("archive", "side", await chrome());
  expect([ask()?.checked, submit()?.textContent]).toEqual([false, "Archive"]);
  await click(ask());
  expect([ask()?.checked, submit()?.textContent, view.text()]).toEqual([
    true,
    "Archive and exclude",
    "This thread will move to Archived. ada will no longer see it in its overview, and its segments will be excluded from search.",
  ]);
  const since = app.socket().sent.length;
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await acting(() => { ask()?.dispatchEvent(enter); });
  await settle();
  expect([enter.defaultPrevented, commands(since), toasts(), view.closed()]).toEqual([
    true,
    [["archive_thread", { name: "side", exclude: true }], ["list_threads", {}]],
    ["Archived “By the lamp” and excluded from search"],
    1,
  ]);
});

test("editing a thread starts on its name, focused, sends the new name or none when emptied, and can have the title generated instead, along with a model chosen before that", async () => {
  app.answer((request) => request["name"] === "thread_label" || request["name"] === "thread_model" ? LISTING : undefined);
  const changes = (since: number) => commands(since).filter(([command]) => command !== "thread_prompt");
  const named = await threadDialog("edit", "side", await chrome());
  expect([named.title(), name()?.value, document.activeElement === name(), name()?.selectionStart, name()?.selectionEnd, submit()?.textContent]).toEqual(["Edit thread", "By the lamp", true, 0, 11, "Save"]);
  await type(name(), "  The lamp ");
  let since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([changes(since), named.closed()]).toEqual([[["thread_label", { name: "side", label: "The lamp" }], ["list_threads", {}]], 1]);
  await named.unmount();

  const emptied = await threadDialog("edit", "side", await chrome());
  await type(name(), " ");
  since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([changes(since), emptied.closed()]).toEqual([[["thread_label", { name: "side", label: null }], ["list_threads", {}]], 1]);
  await emptied.unmount();

  const chosen: ThreadView = { ...SIDE, chat_model: "anthropic:opus" };
  const generated = await threadDialog("edit", "side", await chrome({ threads: [HOME, chosen, LAMP] }));
  await click(document.body.querySelector(".thread-model"));
  await click(button(document.body, "Use ada’s default"));
  since = app.socket().sent.length;
  await click(button(document.body, "Auto-generate title"));
  await settle();
  expect([changes(since), generated.closed()]).toEqual([[["thread_label", { name: "side", auto: true }], ["thread_model", { name: "side", model: null }], ["list_threads", {}]], 1]);
  await generated.unmount();

  app.answer((request) => { if (request["name"] === "thread_label") throw new Error("Thread has no messages to generate a title from."); return undefined; });
  const refused = await threadDialog("edit", "lamp", await chrome());
  expect([name()?.value, name()?.placeholder]).toEqual(["", "lamp"]);
  since = app.socket().sent.length;
  await click(button(document.body, "Auto-generate title"));
  await settle();
  expect([changes(since), document.body.querySelector("dialog [role=alert]")?.textContent, refused.closed()], "it stays open to say why").toEqual([[["thread_label", { name: "lamp", auto: true }]], "Thread has no messages to generate a title from.", 0]);
});

test("moving a thread offers the live projects, and the archived one it is in, waits for a change, and says where it went", async () => {
  const toasts = await toastSpy();
  app.answer((request) => request["name"] === "thread_project" ? LISTING : undefined);
  const options = () => [...document.body.querySelectorAll("dialog option")].map((option) => [option.getAttribute("value"), option.textContent]);
  const moved = await threadDialog("move", "side", await chrome());
  expect([moved.title(), options(), (field("Project") as HTMLSelectElement | undefined)?.value, submit()?.disabled]).toEqual(["Move “By the lamp”", [["", "No project"], ["stories", "Stories"], ["work", "Work"]], "", true]);
  await type(field("Project"), "stories");
  expect(submit()?.disabled).toBe(false);
  let since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), toasts(), moved.closed()]).toEqual([[["thread_project", { name: "side", project: "stories" }]], ["Moved to Stories"], 1]);
  await moved.unmount();
  const out = await threadDialog("move", "lamp", await chrome());
  expect([options(), (field("Project") as HTMLSelectElement | undefined)?.value, submit()?.disabled]).toEqual([[["", "No project"], ["stories", "Stories"], ["work", "Work"], ["old", "Old"]], "old", true]);
  await type(field("Project"), "");
  since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), toasts().at(-1), out.closed()]).toEqual([[["thread_project", { name: "lamp", project: null }]], "Removed from project", 1]);
});
