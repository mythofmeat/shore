import { afterEach, expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { LISTING } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", compaction: true, home: false, current: false, folder: "Work" };
const LAMP: ThreadView = { id: "lamp", created_at: "2026-11-03T00:00:00Z", compaction: true, home: false, current: false };
const FOLDERS = [{ name: "Work" }, { name: "Play" }];

afterEach(async () => {
  await acting(() => { app.state().workspace.applyThreadListing(LISTING); });
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE, LAMP], folders: FOLDERS, ...over };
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

async function threadDialog(kind: "archive" | "move", thread: string, state: ChromeSnapshot) {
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

test("moving a thread offers no folder, each folder or a new one, which needs a name and is made first, and a thread leaving its folder goes before the first loose thread", async () => {
  let moving: Record<string, unknown> | undefined;
  let holding = false;
  app.answer((request) => {
    if (request["name"] === "thread_move") { if (!holding) return LISTING; moving = request; return HOLD; }
    if (request["name"] === "thread_folder_create") return { ...LISTING, folders: [{ name: (request["args"] as { name: string }).name }] };
    return undefined;
  });
  const moved = async (thread: string, choice: string, name?: string) => {
    const view = await threadDialog("move", thread, await chrome());
    const offered = [...document.body.querySelectorAll("dialog option")].map((option) => option.textContent);
    const start = [(field("Folder") as HTMLSelectElement | undefined)?.value, field("New folder name") === undefined, submit()?.disabled, submit()?.className];
    await type(field("Folder"), choice);
    const blank = [field("New folder name") === undefined, submit()?.disabled];
    if (name !== undefined) await type(field("New folder name"), name);
    const since = app.socket().sent.length;
    await click(submit());
    await settle();
    await view.unmount();
    return { offered, start, blank, sent: commands(since).filter(([command]) => command !== "list_threads"), closed: view.closed() };
  };
  expect(await moved("side", "Play")).toEqual({
    offered: ["No folder", "Work", "Play", "New folder…"], start: ["Work", true, false, "button primary"], blank: [true, false], sent: [["thread_move", { name: "side", folder: "Play" }]], closed: 1,
  });
  expect((await moved("side", "")).sent).toEqual([["thread_move", { name: "side", folder: "", before: "lamp" }]]);
  expect((await moved("lamp", "")).sent, "with no other loose thread there is nothing to go before").toEqual([["thread_move", { name: "lamp", folder: "" }]]);
  holding = true;
  const view = await threadDialog("move", "side", await chrome());
  await type(field("Folder"), "\u0000new");
  const blank = [field("New folder name") === undefined, submit()?.disabled];
  await type(field("New folder name"), "  Ideas  ");
  const since = app.socket().sent.length;
  await click(submit());
  await settle();
  const { workspace } = app.state();
  expect([blank, commands(since), workspace.getSnapshot().folders], "the new folder is in the sidebar while the move is on its way").toEqual([
    [false, true], [["thread_folder_create", { name: "Ideas" }], ["thread_move", { name: "side", folder: "Ideas" }]], [{ name: "Ideas" }],
  ]);
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: moving?.["rid"], name: "thread_move", data: LISTING });
    app.socket().receive({ type: "request_finished", rid: moving?.["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  expect(view.closed()).toBe(1);
});

test("a folder is made, renamed or deleted from its own dialog, each waiting for a name where it needs one, and the sidebar takes the list that comes back", async () => {
  app.answer((request) => {
    const args = request["args"] as { name: string; to?: string };
    switch (request["name"]) {
      case "thread_folder_create": return { ...LISTING, folders: [{ name: args.name }] };
      case "thread_folder_rename": return { ...LISTING, folders: [{ name: args.to }] };
      case "thread_folder_delete": return { ...LISTING, folders: [] };
      default: return undefined;
    }
  });
  const { FolderDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const folders = () => app.state().workspace.getSnapshot().folders.map((folder) => folder.name);

  const made = await dialog((close) => <FolderDialogs request={{ kind: "new" }} close={close} />);
  expect([made.title(), submit()?.textContent, submit()?.disabled]).toEqual(["New folder", "Create", true]);
  await type(field("Name"), "   ");
  expect(submit()?.disabled).toBe(true);
  await type(field("Name"), " Ideas ");
  let since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), folders(), made.closed()]).toEqual([[["thread_folder_create", { name: "Ideas" }]], ["Ideas"], 1]);
  await made.unmount();

  const renamed = await dialog((close) => <FolderDialogs request={{ kind: "rename", folder: "Ideas" }} close={close} />);
  expect([renamed.title(), (field("Name") as HTMLInputElement | undefined)?.value, submit()?.textContent, submit()?.disabled]).toEqual(["Rename “Ideas”", "Ideas", "Rename", false]);
  await type(field("Name"), " ");
  expect(submit()?.disabled).toBe(true);
  await type(field("Name"), "Plans ");
  since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), folders()]).toEqual([[["thread_folder_rename", { name: "Ideas", to: "Plans" }]], ["Plans"]]);
  await renamed.unmount();

  const deleted = await dialog((close) => <FolderDialogs request={{ kind: "delete", folder: "Plans" }} close={close} />);
  expect([deleted.title(), deleted.text(), submit()?.textContent, submit()?.className]).toEqual(["Delete “Plans”?", "Its threads go back to the list outside folders. None of them is archived.", "Delete", "button danger"]);
  since = app.socket().sent.length;
  await click(submit());
  await settle();
  expect([commands(since), folders()]).toEqual([[["thread_folder_delete", { name: "Plans" }]], []]);
  expect(button(document.body, "Cancel").textContent).toBe("Cancel");
});
