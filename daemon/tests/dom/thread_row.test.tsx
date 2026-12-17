import { expect, test } from "bun:test";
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
  const view = await mount(<ThreadRow thread={SIDE} project={undefined} current={false} unread={0} waiting={false} drafted={false} doing={undefined} opening={false} ready select={() => selected.push(1)} {...shown} />);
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
  expect([side.item()?.querySelector(".sidebar-icon.row-end")?.innerHTML, side.item()?.classList.contains("on"), side.item()?.getAttribute("aria-current"), side.item()?.getAttribute("title")]).toEqual([await icon("pin", 14), false, null, `A side road with a long name\nLast message ${when}`]);
});

test("a row can say under its name where the thread is kept and how old it is, or give its age at its end, and can go by the name of its project", async () => {
  const long = { ...SIDE, label: "The lamp", project: "stories" };
  const lines = await row({ thread: long, project: "Stories", detail: "Stories · 2h" });
  expect([lines.item()?.querySelector(".row-words")?.textContent, lines.item()?.querySelector(".row-detail")?.textContent, lines.item()?.querySelector(".row-time") === null, lines.item()?.getAttribute("title")]).toEqual(["The lampStories · 2h", "Stories · 2h", true, "The lamp\nIn Stories\nNo messages yet"]);
  await lines.unmount();
  const one = await row({ thread: { ...long, pinned: "2026-11-27T10:00:00Z" }, project: "Stories", time: "2h" });
  expect([one.item()?.querySelector(".row-words") === null, one.item()?.querySelector(".row-time")?.textContent, one.item()?.querySelector(".sidebar-icon")?.classList.contains("row-end")], "the time takes the end, with the pin before it").toEqual([true, "2h", false]);
  await one.unmount();
  const named = await row({ thread: long, project: "Stories", name: "Stories", folder: true, time: "2h" });
  expect([named.item()?.querySelector(".sidebar-name")?.textContent, named.item()?.querySelector(".sidebar-icon")?.innerHTML, named.item()?.getAttribute("title")?.split("\n")[0], named.host.querySelector(".thread-more")?.getAttribute("aria-label")]).toEqual(["Stories", await icon("folder", 14), "The lamp", "Options for Stories"]);
});

test("a thread that waits has a ring and says so, unless unread messages say it already, or its row has the tick that finishes with it in place of its options", async () => {
  const marks = (view: Awaited<ReturnType<typeof row>>) => [present(view.item()?.querySelector(".waiting-ring")), present(view.item()?.querySelector(".unread-dot")), [...(view.item()?.querySelectorAll(":scope > .sr-only") ?? [])].map((each) => each.textContent)];
  const waits = await row({ waiting: true });
  expect([marks(waits), waits.item()?.querySelector(".waiting-ring")?.getAttribute("title")]).toEqual([[true, false, ["(waiting for you)"]], "Waiting for you"]);
  await waits.unmount();
  const unread = await row({ waiting: true, unread: 3 });
  expect(marks(unread)).toEqual([false, true, ["(3 unread messages)"]]);
  await unread.unmount();
  const pinned = { ...SIDE, pinned: "2026-11-27T10:00:00Z" };
  const finish = await row({ thread: pinned, waiting: true, finish: true, detail: "2h" });
  const tick = () => finish.host.querySelector<HTMLButtonElement>(".waiting-done");
  expect([marks(finish), finish.item()?.querySelector(".sidebar-icon") === null, tick()?.getAttribute("aria-label"), tick()?.innerHTML, present(finish.host.querySelector(".thread-more"))]).toEqual([[false, false, []], true, "Done with side", await icon("check", 16), false]);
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

test("a row's options button opens its menu: pin, rename, move and archive, home too, and an archived thread only unarchived", async () => {
  const view = await row();
  const more = view.host.querySelector<HTMLElement>(".thread-more");
  expect([more?.querySelector("svg")?.outerHTML, more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), present(document.body.querySelector("[role=menu]"))]).toEqual([await icon("more", 16), "false", false, false]);
  await click(more);
  expect([more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), document.body.querySelector("[role=menu]")?.getAttribute("aria-label")]).toEqual(["true", true, "Options for side"]);
  const items = () => [...document.body.querySelectorAll("[role=menu] [role=menuitem]")].map((item) => [item.textContent, item.getAttribute("aria-disabled") === "true" || (item as HTMLButtonElement).disabled]);
  expect(items()).toEqual([["Pin", false], ["Rename", false], ["Move to project…", false], ["Archive", false]]);
  await view.unmount();
  const { threadMenuItems } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const labels = (thread: ThreadView, ready: boolean) => threadMenuItems(thread, ready).flatMap((item) => item === "separator" ? [] : [[item.label, item.disabled === true]]);
  expect(labels({ ...HOME, pinned: "2026-11-27T10:00:00Z" }, true)).toEqual([["Unpin", false], ["Rename", false], ["Move to project…", false], ["Archive", false]]);
  expect(labels(SIDE, false)).toEqual([["Pin", true], ["Rename", true], ["Move to project…", true], ["Archive", true]]);
  expect(labels({ ...SIDE, archived: "2026-11-27T10:00:00Z" }, true)).toEqual([["Unarchive", false]]);
  expect(labels({ ...SIDE, archived: "2026-11-27T10:00:00Z" }, false)).toEqual([["Unarchive", true]]);
  expect(threadMenuItems(SIDE, false, true).slice(0, 2).map((item) => item === "separator" ? item : [item.label, item.disabled]), "a thread that waits can be done with first").toEqual([["Done", true], ["Pin", true]]);
});
