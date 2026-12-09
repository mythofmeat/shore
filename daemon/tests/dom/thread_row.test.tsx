import { expect, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import { useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";

useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false };

interface Shown { thread?: ThreadView; current?: boolean; unread?: number; drafted?: boolean; replying?: boolean; opening?: boolean; ready?: boolean }

async function row(shown: Shown = {}) {
  const { ThreadRow } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const selected: number[] = [];
  const thread = shown.thread ?? SIDE;
  const view = await mount(<ThreadRow thread={thread} label={thread.label ?? thread.id} filter={{ show: [], hide: [] }} current={shown.current ?? false} unread={shown.unread ?? 0} drafted={shown.drafted ?? false} replying={shown.replying ?? false} opening={shown.opening ?? false}
    ready={shown.ready ?? true} select={() => selected.push(1)} />);
  const box = () => view.host.querySelector(".thread-row");
  const item = () => view.host.querySelector<HTMLElement>(".sidebar-item");
  return { ...view, box, item, selected };
}

async function icon(name: "home" | "chat" | "lock" | "edit" | "more" | "dot", size: number): Promise<string> {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = await mount(<Icon name={name} size={size} />);
  const html = drawn.host.innerHTML;
  await drawn.unmount();
  return html;
}

test("a row names its thread, with its full label, purpose and when its last message was in its tooltip, and marks the open one", async () => {
  const home = await row({ thread: HOME, current: true });
  expect([home.item()?.querySelector("svg")?.outerHTML, home.item()?.classList.contains("on"), home.item()?.getAttribute("aria-current"), home.item()?.querySelector(".sidebar-name")?.textContent, home.item()?.getAttribute("title")]).toEqual([await icon("home", 14), true, "page", "story", "story\nNo messages yet"]);
  await home.unmount();
  const at = "2026-11-27T10:00:00Z";
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(Date.parse(at));
  const side = await row({ thread: { ...SIDE, label: "A side road with a long name", purpose: "Where the detours go", last_active: at } });
  expect([side.item()?.querySelector("svg"), side.item()?.classList.contains("on"), side.item()?.getAttribute("aria-current"), side.item()?.getAttribute("title")]).toEqual([null, false, null, `A side road with a long name\nWhere the detours go\nLast message ${when}`]);
  await side.unmount();
  const blank = await row({ thread: { ...SIDE, purpose: "" }, unread: 1 });
  expect([blank.item()?.querySelector("svg")?.outerHTML, blank.item()?.getAttribute("title")]).toEqual([await icon("dot", 14), "side\nNo messages yet"]);
});

test("a row shows unread messages, a lock, an unsent message, and a reply or an opening under way", async () => {
  const quiet = await row();
  expect([quiet.item()?.classList.contains("unread"), present(quiet.item()?.querySelector(".sidebar-unread")), present(quiet.item()?.querySelector(":scope > .sr-only")), present(quiet.item()?.querySelector(".sidebar-locked")), present(quiet.item()?.querySelector(".sidebar-draft")), present(quiet.item()?.querySelector(".sidebar-replying")), quiet.item()?.getAttribute("aria-busy")]).toEqual([false, false, false, false, false, false, "false"]);
  await quiet.unmount();
  const one = await row({ unread: 1, drafted: true, thread: { ...SIDE, locked: true } });
  expect([one.item()?.classList.contains("unread"), present(one.item()?.querySelector(".sidebar-unread")), one.item()?.querySelector(":scope > .sr-only")?.textContent]).toEqual([true, false, "(1 unread message)"]);
  expect(one.item()?.querySelector(".sidebar-locked")?.outerHTML).toBe(`<span class="sidebar-locked" title="Locked: only you change its label, purpose, prompt files and tags">${await icon("lock", 12)}<span class="sr-only">(locked)</span></span>`);
  expect(one.item()?.querySelector(".sidebar-draft")?.outerHTML).toBe(`<span class="sidebar-draft" title="An unsent message in this tab">${await icon("edit", 12)}<span class="sr-only">(unsent message)</span></span>`);
  await one.unmount();
  const many = await row({ unread: 12 });
  expect(many.item()?.querySelector(":scope > .sr-only")?.textContent).toBe("(12 unread messages)");
  await many.unmount();
  const replying = await row({ replying: true });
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

test("a row's options button opens its menu", async () => {
  const view = await row();
  const more = view.host.querySelector<HTMLElement>(".thread-more");
  expect([more?.querySelector("svg")?.outerHTML, more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), present(document.body.querySelector("[role=menu]"))]).toEqual([await icon("more", 16), "false", false, false]);
  await click(more);
  expect([more?.getAttribute("aria-expanded"), view.box()?.classList.contains("menu-open"), document.body.querySelector("[role=menu]")?.getAttribute("aria-label")]).toEqual(["true", true, "Options for side"]);
});
