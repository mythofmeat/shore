import { expect, test } from "bun:test";
import { useState } from "react";

import type { ThreadPromptView, ThreadView } from "../../src/protocol/operations.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", label: "The lighthouse", project: "stories", created_at: "2026-11-02T00:00:00Z", current: false };

const VIEW: ThreadPromptView = {
  thread: "side",
  parts: [
    { label: "SOUL.md", text: "Ada keeps the lighthouse.", changed: true },
    { label: "current_thread", text: "This is the thread \"side\".", changed: false },
    { label: "project", text: "The story.\n\n## notes/plan.md\n\nChapter three.", changed: false },
  ],
  pins: [
    { pin: "notes/plan.md", bytes: 14, shown: "whole", changed: false },
    { pin: "notes/edited.md", bytes: 1023, shown: "whole", changed: true },
    { pin: "stories/long.md", bytes: 33_280, shown: "cut", changed: false },
    { pin: "stories/longer.md", bytes: 1024, shown: "left_out", changed: false },
    { pin: "notes/gone.md", bytes: 0, shown: "nothing", changed: false },
    { pin: "!git log --oneline -5", bytes: 0, shown: "nothing", changed: false },
  ],
  handover: "The lamp is lit.",
};

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const field = (root: ParentNode, label: string) => [...root.querySelectorAll("label.field")].find((item) => item.querySelector("span")?.textContent?.startsWith(label))?.querySelector("input, textarea, select");
const dialog = (title: string) => [...document.body.querySelectorAll("dialog")].find((item) => item.querySelector("h2")?.textContent === title);
const rows = (root: ParentNode | undefined) => [...(root?.querySelectorAll(".pin-status-row") ?? [])].map((row) => [row.querySelector(".pin-path")?.textContent, row.querySelector(".pin-state")?.textContent, row.querySelector(".pin-state")?.className]);

async function settings(thread: ThreadView, threads: ThreadView[] = [HOME, SIDE]) {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready" as const, character: "ada", threads };
  const view = await mount(<ThreadDialogs state={state} request={{ kind: "edit", threads: [thread.id] }} close={() => {}} />);
  await settle();
  return view;
}

async function filesField(initial = "notes/plan.md") {
  const { PinsField } = await import("../../src/browser/chat/thread_prompt.tsx");
  function Files() {
    const [value, setValue] = useState(initial);
    return <PinsField label="Files" value={value} change={setValue} note="optional, one per line" />;
  }
  return await mount(<Files />);
}

test("What the character sees waits for the thread's prompt, and asks for none until the settings open", async () => {
  app.answer((request) => request["name"] === "thread_prompt" ? HOLD : undefined);
  const since = app.socket().sent.length;
  const waiting = await settings(SIDE);
  expect([asked(since, "thread_prompt"), [...document.body.querySelectorAll("dialog")].map((item) => item.querySelector("h2")?.textContent), button(document.body, "System prompt…").disabled]).toEqual([[{ name: "side" }], ["Edit thread"], true]);
  await waiting.unmount();

  app.answer((request) => { if (request["name"] === "thread_prompt") throw new Error("no model is set up"); return undefined; });
  const failed = await settings(SIDE);
  expect(button(document.body, "System prompt…").disabled).toBe(true);
  await failed.unmount();
});

test("the prompt shows each part with its size, opens the ones Shore writes, marks a part changed since, gives the handover the conversation opens with, and lists the project's files as the next message sends them", async () => {
  app.answer((request) => request["name"] === "thread_prompt" ? VIEW : undefined);
  const view = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  const shown = dialog("System prompt for “The lighthouse”");
  const parts = [...(shown?.querySelectorAll("details.prompt-part") ?? [])].map((part) => [part.querySelector("summary")?.textContent, part.hasAttribute("open"), part.querySelector("pre")?.textContent]);
  expect(parts).toEqual([
    ["SOUL.md 25 Bmodified (refresh to update)", false, "Ada keeps the lighthouse."],
    ["current_thread 26 B", true, "This is the thread \"side\"."],
    ["project 44 B", true, "The story.\n\n## notes/plan.md\n\nChapter three."],
    ["handover 16 B", false, "The lamp is lit."],
  ]);
  expect(rows(shown?.querySelector("[aria-label='Project files']") ?? undefined)).toEqual([
    ["notes/plan.md", "14 B", "pin-state "],
    ["notes/edited.md", "1023 B · modified (refresh to update)", "pin-state warn"],
    ["stories/long.md", "32.5 KB · truncated (exceeds the project file size limit)", "pin-state warn"],
    ["stories/longer.md", "1 KB · omitted (exceeds the project file size limit)", "pin-state danger"],
    ["notes/gone.md", "empty or not found in workspace", "pin-state danger"],
    ["!git log --oneline -5", "runs on next message", "pin-state quiet"],
  ]);
  expect(shown?.querySelector(".prompt-refresh .form-hint")?.textContent).toBe("Refreshes automatically after the prompt cache expires and when compacting this thread. Refreshing now re-reads files and re-runs commands, which invalidates the prompt cache on the next message.");
  await click(button(shown ?? document.body, "Close"));
  expect(dialog("System prompt for “The lighthouse”") === undefined).toBe(true);
  await view.unmount();

  app.answer((request) => request["name"] === "thread_prompt" ? { ...VIEW, kept: true } : undefined);
  const claude = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  expect(dialog("System prompt for “The lighthouse”")?.querySelector(".prompt-refresh .form-hint")?.textContent).toBe("Refreshes automatically when compacting this thread. Changes after the prompt cache expires are sent as a note with the next message. Refreshing now re-reads files and re-runs commands, which invalidates the prompt cache and earlier thinking on the next message.");
  await claude.unmount();

  app.answer((request) => request["name"] === "thread_prompt" ? { thread: "story", parts: [], pins: [], handover: null } : undefined);
  const story = await settings(HOME);
  await click(button(document.body, "System prompt…"));
  const empty = dialog("System prompt for “story”");
  expect([empty?.querySelector(".dialog-body > .form-text:last-of-type")?.textContent, empty?.querySelector("[aria-label='Project files']") === null]).toEqual(["This thread has no system prompt.", true]);
  await story.unmount();
});

test("Add a file lists the workspace's files to search, marks the ones already in a project's files, and adds the one picked to the list", async () => {
  const files = ["SOUL.md", "notes/plan.md", "notes/Lamp.md", ...Array.from({ length: 100 }, (_, at) => `days/day-${String(at).padStart(3, "0")}.md`)];
  app.answer((request) => request["name"] === "workspace_files" ? { files } : undefined);
  const view = await filesField();
  await click(button(document.body, "Add file…"));
  await settle();
  const picker = dialog("Add file");
  const options = () => [...(picker?.querySelectorAll("[role=option]") ?? [])].map((option) => [option.textContent, option.getAttribute("aria-selected"), (option as HTMLButtonElement).disabled]);
  const more = () => picker?.querySelector("p.picker-empty")?.textContent;
  expect(options()).toHaveLength(100);
  expect(options().slice(0, 3)).toEqual([["SOUL.md", "false", false], ["notes/plan.md", "true", true], ["notes/Lamp.md", "false", false]]);
  expect(more()).toBe("3 more; type to filter.");
  const ticked = [...(picker?.querySelectorAll("[role=option]") ?? [])].map((option) => option.querySelector("svg.picker-check")?.getAttribute("width") ?? null);
  expect([picker?.querySelector(".picker-search svg")?.getAttribute("width"), ticked.slice(0, 3), ticked.filter((width) => width !== null)]).toEqual(["16", [null, "16", null], ["16"]]);
  await type(picker?.querySelector("input[type=search]"), "days/");
  expect([options().length, more()]).toEqual([100, undefined]);
  expect(picker?.querySelector(".form-text")?.textContent).toBe("Hidden files, images, and videos are omitted. Any path, [[link]], or !command can still be entered manually.");

  await type(picker?.querySelector("input[type=search]"), " LAMP ");
  expect([options(), more()]).toEqual([[["notes/Lamp.md", "false", false]], undefined]);
  await type(picker?.querySelector("input[type=search]"), "nowhere");
  expect([options(), more()]).toEqual([[], "No files match."]);
  await type(picker?.querySelector("input[type=search]"), "lamp");
  const box = field(document.body, "Files") as HTMLTextAreaElement;
  expect(document.activeElement === box).toBe(false);
  await click(picker?.querySelector("[role=option]"));
  expect([dialog("Add file") === undefined, box.value]).toEqual([true, "notes/plan.md\nnotes/Lamp.md"]);
  expect([document.activeElement === box, box.selectionStart, box.selectionEnd]).toEqual([true, box.value.length, box.value.length]);
  await view.unmount();
});

test("Add a file says why the workspace's files couldn't be listed, and shows them loading until they are", async () => {
  app.answer((request) => { if (request["name"] === "workspace_files") throw new Error("the workspace helper is down"); return undefined; });
  const failed = await filesField();
  await click(button(document.body, "Add file…"));
  await settle();
  expect([dialog("Add file")?.querySelector("[role=alert]")?.textContent, dialog("Add file")?.querySelector(".spinner") === null]).toEqual(["the workspace helper is down", true]);
  await failed.unmount();

  app.answer((request) => request["name"] === "workspace_files" ? HOLD : undefined);
  const waiting = await filesField();
  await click(button(document.body, "Add file…"));
  await settle();
  expect([dialog("Add file")?.querySelector("[role=alert]") === null, dialog("Add file")?.querySelector(".spinner")?.getAttribute("aria-label")]).toEqual([true, "Loading files"]);
  await click(button(dialog("Add file") ?? document.body, "Close"));
  expect(dialog("Add file") === undefined).toBe(true);
  await waiting.unmount();
});

test("Refresh now refreshes the thread's prompt and shows it again, says why it couldn't, and waits while the thread is replying", async () => {
  const fresh: ThreadPromptView = { ...VIEW, parts: [{ label: "SOUL.md", text: "Ada sails.", changed: false }], pins: [], handover: null };
  let refreshed = false;
  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") { refreshed = true; return fresh; }
    if (request["name"] === "thread_prompt") return refreshed ? fresh : VIEW;
    return undefined;
  });
  const view = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  const since = app.socket().sent.length;
  await click(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]])).toEqual([["thread_prompt_refresh", { name: "side" }], ["thread_prompt", { name: "side" }]]);
  const shown = dialog("System prompt for “The lighthouse”");
  expect([...(shown?.querySelectorAll("details.prompt-part pre") ?? [])].map((pre) => pre.textContent)).toEqual(["Ada sails."]);
  expect([shown?.querySelector("[aria-label='Saved prompt files']") === null, button(shown ?? document.body, "Refresh now").disabled]).toEqual([true, false]);
  await view.unmount();

  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") throw new Error("the workspace helper is down");
    if (request["name"] === "thread_prompt") return VIEW;
    return undefined;
  });
  const failing = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  await click(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(dialog("System prompt for “The lighthouse”")?.querySelector(".prompt-refresh [role=alert]")?.textContent).toBe("the workspace helper is down");
  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") return fresh;
    if (request["name"] === "thread_prompt") return VIEW;
    return undefined;
  });
  await click(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(dialog("System prompt for “The lighthouse”")?.querySelector(".prompt-refresh [role=alert]") === null).toBe(true);
  await failing.unmount();

  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") return HOLD;
    if (request["name"] === "thread_prompt") return { ...VIEW, thread: "story" };
    return undefined;
  });
  const held = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  const before = app.socket().sent.length;
  await click(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  expect(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refreshing…").disabled).toBe(true);
  const rid = app.sent(before).find((request) => request["name"] === "thread_prompt_refresh")?.["rid"];
  await acting(() => {
    app.socket().receive({ type: "command_output", rid, name: "thread_prompt_refresh", data: VIEW });
    app.socket().receive({ type: "request_finished", rid, outcome: "completed" });
  });
  await settle();
  expect(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now").disabled).toBe(false);
  await held.unmount();

  const { conversation } = app.state();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const replying = await settings(HOME);
  await click(button(document.body, "System prompt…"));
  expect(button(dialog("System prompt for “story”") ?? document.body, "Refresh now").disabled).toBe(true);
  await replying.unmount();
  const other = await settings(SIDE);
  await click(button(document.body, "System prompt…"));
  expect(button(dialog("System prompt for “The lighthouse”") ?? document.body, "Refresh now").disabled).toBe(false);
  await other.unmount();
});
