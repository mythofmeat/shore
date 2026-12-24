import { afterEach, expect, test } from "bun:test";
import { useState, type ReactNode } from "react";

import { acting, click, mount, useDom } from "./dom.ts";

useDom();
afterEach(() => { document.body.replaceChildren(); });

async function rows() { return await import("../../src/browser/ui/rows.ts"); }

const at = () => document.activeElement?.id ?? "nowhere";

async function press(key: string, init: KeyboardEventInit = {}): Promise<[string, boolean]> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await acting(() => { (document.activeElement ?? document.body).dispatchEvent(event); });
  return [at(), event.defaultPrevented];
}

const focus = async (id: string) => { await acting(() => { document.getElementById(id)?.focus(); }); };

function Project({ name, children }: { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <li>
    <div className="project-row"><button type="button" className="project-toggle" id={`${name}-toggle`} aria-expanded={open} onClick={() => setOpen(!open)} /><div className="menu-row"><button type="button" data-row className="project-item" id={name} /><button type="button" id={`${name}-menu`} /></div></div>
    {open ? <ul className="project-threads">{children}</ul> : null}
  </li>;
}

function Group({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return <section><button type="button" data-row id="group" aria-expanded={open} onClick={() => setOpen(!open)} />{open ? children : null}</section>;
}

async function list() {
  const { rowKeys } = await rows();
  return await mount(<aside id="list" tabIndex={-1} onKeyDown={rowKeys}>
    <button type="button" id="above" />
    <button type="button" data-row id="first" />
    <input id="search" /><textarea id="text" /><div role="separator" tabIndex={0} id="edge" />
    <Group><div data-row tabIndex={0} id="thread" /><button type="button" data-row disabled id="off" /></Group>
    <ul><Project name="garden"><li data-row tabIndex={0} id="beans" /></Project></ul>
    <button type="button" data-row id="last" />
  </aside>);
}

test("the arrow keys, Home and End go from row to row, past what can't be used, and stop at the ends", async () => {
  await list();
  await focus("first");
  const went: [string, boolean][] = [];
  for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "ArrowUp", "End"]) went.push(await press(key));
  expect(went).toEqual([["group", true], ["thread", true], ["garden", true], ["last", true], ["last", false], ["garden", true], ["first", true], ["first", false], ["last", true]]);
  await focus("garden-menu");
  expect(await press("ArrowUp"), "from a button beside a row, the row itself").toEqual(["garden", true]);
  await focus("above");
  expect(await press("ArrowDown")).toEqual(["first", true]);
  expect([await press("x"), await press("Enter")]).toEqual([["first", false], ["first", false]]);
  for (const held of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) expect(await press("ArrowDown", { [held]: true }), held).toEqual(["first", false]);
});

test("a key some part of the list has a use for is left to it", async () => {
  await list();
  for (const id of ["text", "edge"]) {
    await focus(id);
    expect(await press("ArrowDown"), id).toEqual([id, false]);
  }
  await focus("search");
  expect([await press("Home"), await press("ArrowLeft"), await press("ArrowDown")], "Down leaves a one-line box").toEqual([["search", false], ["search", false], ["group", true]]);
  const thread = document.getElementById("thread");
  const taken = (event: Event) => { event.preventDefault(); };
  thread?.addEventListener("keydown", taken);
  await focus("thread");
  expect((await press("ArrowDown"))[0]).toBe("thread");
  thread?.removeEventListener("keydown", taken);
});

test("a menu a row opened elsewhere on the page keeps its arrow keys", async () => {
  const { rowKeys } = await rows();
  const { createPortal } = await import("react-dom");
  await mount(<aside onKeyDown={rowKeys}><button type="button" data-row id="row" /><button type="button" data-row id="next" />{createPortal(<button type="button" id="elsewhere" />, document.body)}</aside>);
  await focus("elsewhere");
  expect(await press("ArrowUp")).toEqual(["elsewhere", false]);
});

test("Left folds a group or a project and Right unfolds it, and Left in a project's thread goes to the project", async () => {
  const view = await list();
  const open = () => [...view.host.querySelectorAll("[aria-expanded]")].map((item) => item.getAttribute("aria-expanded"));
  await focus("group");
  expect([await press("ArrowRight"), open()], "it is open already").toEqual([["group", false], ["true", "false"]]);
  expect([await press("ArrowLeft"), open()]).toEqual([["group", true], ["false", "false"]]);
  expect([await press("ArrowLeft"), open()]).toEqual([["group", false], ["false", "false"]]);
  expect([await press("ArrowRight"), open()]).toEqual([["group", true], ["true", "false"]]);
  await focus("garden");
  expect([await press("ArrowRight"), open()]).toEqual([["garden", true], ["true", "true"]]);
  await focus("beans");
  expect([await press("ArrowRight"), await press("ArrowLeft"), open()]).toEqual([["beans", false], ["garden", true], ["true", "true"]]);
  expect([await press("ArrowLeft"), open()]).toEqual([["garden", true], ["true", "false"]]);
  await focus("thread");
  expect([await press("ArrowLeft"), await press("ArrowRight")], "a thread in no project folds nothing").toEqual([["thread", false], ["thread", false]]);
});

test("the arrow keys choose the next of a set of options, round the ends and past the ones that are off", async () => {
  const { radioKeys } = await rows();
  const chosen: string[] = [];
  const option = (id: string, disabled = false) => <button key={id} type="button" role="radio" id={id} disabled={disabled} onClick={() => { chosen.push(id); }} />;
  await mount(<div role="radiogroup" onKeyDown={radioKeys}>{[option("small"), option("medium", true), option("large"), option("huge")]}</div>);
  await focus("small");
  const went: [string, boolean][] = [];
  for (const key of ["ArrowRight", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowUp"]) went.push(await press(key));
  expect(went).toEqual([["large", true], ["huge", true], ["small", true], ["huge", true], ["large", true]]);
  expect(chosen).toEqual(["large", "huge", "small", "huge", "large"]);
  expect([await press("Tab"), await press("ArrowRight", { altKey: true }), chosen.length]).toEqual([["large", false], ["large", false], 5]);
});

test("a list under a search box moves one row, or a page, and stops at its ends", async () => {
  const { pickStep } = await rows();
  expect(["ArrowDown", "ArrowUp", "PageDown", "PageUp"].map((key) => pickStep(key, 10, 30))).toEqual([11, 9, 18, 2]);
  expect([pickStep("ArrowUp", 0, 30), pickStep("PageUp", 3, 30), pickStep("ArrowDown", 29, 30), pickStep("PageDown", 25, 30)]).toEqual([0, 0, 29, 29]);
  expect([pickStep("ArrowDown", 0, 0), pickStep("Enter", 3, 30), pickStep("a", 3, 30)]).toEqual([0, undefined, undefined]);
});

function Kept({ order, beside = [] }: { order: readonly string[]; beside?: readonly string[] }) {
  const { useKeptRow } = rowsModule;
  useKeptRow(".kept");
  const row = (id: string) => <div key={id} data-thread={id}><button type="button" data-row id={id} /></div>;
  return <><div className="kept"><section>{beside.map(row)}</section><section>{order.map(row)}</section><button type="button" id="plain" /></div><button type="button" id="outside" /></>;
}
let rowsModule: typeof import("../../src/browser/ui/rows.ts");

test("a focused row keeps the focus when it moves elsewhere in its list, and gives it to the one in its place when it goes", async () => {
  rowsModule = await rows();
  const view = await mount(<Kept order={["a", "b", "c", "d"]} />);
  await focus("b");
  expect(rowsModule.focusedThread()).toBe("b");
  await view.update(<Kept order={["a", "c", "d"]} beside={["b"]} />);
  expect(at(), "moved to another part of the list").toBe("b");
  await focus("c");
  await view.update(<Kept order={["a", "d"]} beside={["b"]} />);
  expect(at()).toBe("d");
  await view.update(<Kept order={["a"]} beside={["b"]} />);
  expect(at(), "the last one in its place").toBe("a");
  await focus("outside");
  expect(rowsModule.focusedThread()).toBeUndefined();
  await view.update(<Kept order={["b"]} />);
  expect(at(), "the focus elsewhere is left alone").toBe("outside");
  await focus("plain");
  await view.update(<Kept order={["b", "c"]} />);
  expect(at(), "and so is anything in the list that is no row").toBe("plain");
  await focus("b");
  await view.update(<Kept order={[]} />);
  expect(document.activeElement === document.body, "with no rows left there is none to give it to").toBe(true);
  expect(await press("ArrowDown")).toEqual(["", false]);
});

function Plain({ order }: { order: readonly string[] }) {
  rowsModule.useKeptRow(".plain");
  return <><div className="plain">{order.map((id) => <button key={id} type="button" data-row id={id} />)}</div><button type="button" data-row id="beyond" /></>;
}

test("a row that stands for no thread keeps the focus while it is there, and gives it to the one in its place when it goes", async () => {
  rowsModule = await rows();
  const view = await mount(<Plain order={["a", "b", "c"]} />);
  await focus("b");
  await view.update(<Plain order={["new", "a", "b", "c"]} />);
  expect(at(), "rows put in above it don't push the focus along").toBe("b");
  await view.update(<Plain order={["new", "a", "c"]} />);
  expect(at()).toBe("c");
  await focus("beyond");
  await view.update(<Plain order={["a"]} />);
  expect(at(), "a row of another list is none of its business").toBe("beyond");
});

test("keys shown for a shortcut are named as a whole, and one with none says so", async () => {
  const { Keys, withKeys } = await import("../../src/browser/ui/keys.tsx");
  const view = await mount(<><p><Keys keys={["Mod+Shift+K", "F1"]} /></p><p><Keys keys={[]} /></p></>);
  expect([...view.host.querySelectorAll(".chord")].map((chord) => [chord.getAttribute("aria-label"), [...chord.querySelectorAll("kbd")].map((part) => part.textContent)])).toEqual([["Ctrl+Shift+K", ["Ctrl", "Shift", "K"]], ["F1", ["F1"]]]);
  expect(view.host.querySelectorAll("p")[1]?.textContent).toBe("Unassigned");
  expect([withKeys("Pin", "Alt+P"), withKeys("Pin", undefined)]).toEqual(["Pin (Alt+P)", "Pin"]);
  await click(view.host.querySelector("p"));
});
