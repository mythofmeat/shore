import { expect, jest, test } from "bun:test";
import type { ComponentProps } from "react";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { IconName } from "../../src/browser/ui/icons.tsx";
import { useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";

useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", current: false };

async function row(shown: Partial<ComponentProps<typeof import("../../src/browser/sidebar/ThreadRow.tsx")["ThreadRow"]>> = {}) {
  const { ThreadRow } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const selected: number[] = [];
  const view = await mount(<ThreadRow thread={SIDE} project={undefined} current={false} unread={0} drafted={false} doing={undefined} opening={false} ready time="2h" select={() => selected.push(1)} {...shown} />);
  const box = () => view.host.querySelector(".thread-row");
  const item = () => view.host.querySelector<HTMLElement>(".sidebar-item");
  return { ...view, box, item, selected };
}

async function icon(name: IconName, size: number): Promise<string> {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = await mount(<Icon name={name} size={size} />);
  const html = drawn.host.innerHTML;
  await drawn.unmount();
  return html;
}

test("a row names its thread, with its full label and when its last message was in its tooltip, marks the open one, and a pin when it is pinned", async () => {
  const home = await row({ thread: HOME, current: true });
  expect([home.item()?.querySelector("svg") === null, home.item()?.classList.contains("on"), home.item()?.getAttribute("aria-current"), home.item()?.querySelector(".sidebar-name")?.textContent, home.item()?.getAttribute("title")]).toEqual([true, true, "page", "story", "story\nNo messages yet"]);
  await home.unmount();
  const at = "2026-11-27T10:00:00Z";
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(Date.parse(at));
  const side = await row({ thread: { ...SIDE, label: "A side road with a long name", last_active: at, pinned: at } });
  expect([side.item()?.querySelector(".sidebar-icon")?.innerHTML, side.item()?.classList.contains("on"), side.item()?.getAttribute("aria-current"), side.item()?.getAttribute("title")]).toEqual([await icon("pin", 14), false, null, `A side road with a long name\nLast message ${when}`]);
});

test("in the one list a row has its thread's name on one line and its age and project under it, and clicking anywhere on it opens the thread, while its menu opens the places it is in", async () => {
  const opened: string[] = [];
  const long = { ...SIDE, label: "The lamp", project: "stories" };
  const filed = await row({ thread: long, project: { name: "Stories", folder: "rp" }, places: [{ label: "Open project", icon: "folder", onSelect: () => { opened.push("project"); } }], twoLines: true });
  const lines = (view: typeof filed) => [...(view.item()?.querySelectorAll(".row-lines > span") ?? [])].map((line) => line.textContent);
  const name = () => filed.item()?.querySelector<HTMLElement>(".row-detail > .row-project");
  expect([lines(filed), name()?.querySelector("svg")?.outerHTML, name()?.getAttribute("title"), filed.item()?.getAttribute("title")]).toEqual([["The lamp", "2hIn rp / Stories"], await icon("folder", 12), null, "The lamp\nIn rp / Stories\nNo messages yet"]);
  for (const part of [name(), name()?.querySelector(".project-folder"), name()?.querySelector(".row-project-name")]) await click(part);
  expect([opened, filed.selected]).toEqual([[], [1, 1, 1]]);
  await click(filed.host.querySelector(".thread-more"));
  const items = [...document.body.querySelectorAll<HTMLElement>("[role=menu] [role=menuitem]")];
  expect(items.map((item) => item.textContent)).toEqual(["Open project", "Edit thread…", "Fork…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"]);
  await click(items[0]);
  expect([opened, filed.selected]).toEqual([["project"], [1, 1, 1]]);
  await filed.unmount();
  const loose = await row({ thread: { ...SIDE, pinned: "2026-11-27T10:00:00Z" }, twoLines: true });
  expect([lines(loose), loose.item()?.querySelector(".row-line")?.lastElementChild?.className.trim()], "one in no project has only its age there, and a pin goes beside the name").toEqual([["side", "2h"], "sidebar-icon"]);
});

test("under its project a row is one line: its name, its pin and then its age, without the project again", async () => {
  const under = await row({ thread: { ...SIDE, project: "stories", pinned: "2026-11-27T10:00:00Z" }, project: { name: "Stories" } });
  expect([under.item()?.querySelector(".row-lines") === null, [...(under.item()?.children ?? [])].map((part) => part.className.trim())]).toEqual([true, ["sidebar-name", "sidebar-icon", "row-time row-end"]]);
});

test("a row shows unread messages, an unsent message, and a reply or an opening under way", async () => {
  const quiet = await row();
  expect([quiet.item()?.classList.contains("unread"), present(quiet.item()?.querySelector(".unread-dot")), present(quiet.item()?.querySelector(":scope > .sr-only")), present(quiet.item()?.querySelector(".sidebar-draft")), present(quiet.item()?.querySelector(".sidebar-replying")), quiet.item()?.getAttribute("aria-busy")]).toEqual([false, false, false, false, false, "false"]);
  await quiet.unmount();
  const one = await row({ unread: 1, drafted: true });
  expect([one.item()?.classList.contains("unread"), present(one.item()?.querySelector(".unread-dot")), one.item()?.querySelector(":scope > .sr-only")?.textContent]).toEqual([true, true, "(1 unread message)"]);
  expect(one.item()?.querySelector(".sidebar-draft")?.outerHTML).toBe(`<span class="sidebar-draft" title="Unsent draft in this tab">${await icon("edit", 12)}<span class="sr-only">(unsent message)</span></span>`);
  await one.unmount();
  const many = await row({ unread: 12 });
  expect(many.item()?.querySelector(":scope > .sr-only")?.textContent).toBe("(12 unread messages)");
  await many.unmount();
  const replying = await row({ doing: "replying" });
  expect(replying.item()?.querySelector(".sidebar-replying .sr-only")?.textContent).toBe("(replying)");
  await replying.unmount();
  const opening = await row({ opening: true });
  expect([opening.item()?.querySelector(".sidebar-replying .sr-only")?.textContent, opening.item()?.getAttribute("aria-busy")]).toEqual(["(opening)", "true"]);
});

test("a row opens its thread on a click, Enter or Space, once the daemon is ready", async () => {
  const ready = await row();
  expect([ready.item()?.getAttribute("tabindex"), ready.item()?.getAttribute("aria-disabled")]).toEqual(["0", "false"]);
  await click(ready.item());
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await acting(() => { ready.item()?.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect([await press("Enter"), await press(" "), await press("a")]).toEqual([true, true, false]);
  expect(ready.selected).toHaveLength(3);
  await ready.unmount();
  const waiting = await row({ ready: false });
  expect([waiting.item()?.getAttribute("tabindex"), waiting.item()?.getAttribute("aria-disabled")]).toEqual(["-1", "true"]);
  await click(waiting.item());
  expect(waiting.selected).toEqual([]);
});

test("a finger held on a row opens its menu, and lifting it doesn't open the thread as well", async () => {
  const held = await row();
  jest.useFakeTimers();
  try {
    await acting(() => { held.item()?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 5, clientY: 6 })); });
    await acting(() => { jest.advanceTimersByTime(500); });
    expect(present(document.body.querySelector("[role=menu]"))).toBe(true);
    await click(held.item());
    expect(held.selected).toEqual([]);
    await click(held.item());
    expect(held.selected, "the next tap is one again").toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});

test("a row's options button opens its menu: edit, fork, pin, move, hide and archive, home too, and an archived thread only edited, forked or unarchived", async () => {
  const view = await row();
  const more = view.host.querySelector<HTMLElement>(".thread-more");
  expect([more?.querySelector("svg")?.outerHTML, more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), present(document.body.querySelector("[role=menu]"))]).toEqual([await icon("more", 16), "false", false, false]);
  await click(more);
  expect([more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), document.body.querySelector("[role=menu]")?.getAttribute("aria-label")]).toEqual(["true", true, "Options for side"]);
  const items = () => [...document.body.querySelectorAll("[role=menu] [role=menuitem]")].map((item) => [item.textContent, item.getAttribute("aria-disabled") === "true" || (item as HTMLButtonElement).disabled]);
  expect(items()).toEqual([["Edit thread…", false], ["Fork…", false], ["Pin", false], ["Move to project…", false], ["Hide from sidebar", false], ["Archive…", false]]);
  await view.unmount();
  const { threadMenuItems } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const labels = (thread: ThreadView, ready: boolean) => threadMenuItems(thread, ready).flatMap((item) => item === "separator" ? [] : [[item.label, item.disabled === true]]);
  expect(labels({ ...HOME, pinned: "2026-11-27T10:00:00Z" }, true)).toEqual([["Edit thread…", false], ["Fork…", false], ["Unpin", false], ["Move to project…", false], ["Hide from sidebar", false], ["Archive…", false]]);
  expect(labels(SIDE, false)).toEqual([["Edit thread…", true], ["Fork…", true], ["Pin", true], ["Move to project…", true], ["Hide from sidebar", true], ["Archive…", true]]);
  expect(labels({ ...SIDE, archived: "2026-11-27T10:00:00Z" }, true)).toEqual([["Edit thread…", false], ["Fork…", false], ["Unarchive", false]]);
  expect(labels({ ...SIDE, archived: "2026-11-27T10:00:00Z" }, false)).toEqual([["Edit thread…", true], ["Fork…", true], ["Unarchive", true]]);
  expect(labels({ ...SIDE, hidden: "2026-11-27T10:00:00Z" }, true).at(-2)).toEqual(["Show in sidebar", false]);
});
