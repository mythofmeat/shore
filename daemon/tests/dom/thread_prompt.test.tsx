import { expect, test } from "bun:test";
import { useState } from "react";

import type { ThreadPromptView, ThreadView } from "../../src/protocol/operations.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const SIDE: ThreadView = { id: "side", label: "The lighthouse", project: "stories", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false };

const VIEW: ThreadPromptView = {
  thread: "side",
  parts: [
    { label: "SOUL.md", text: "Ada keeps the lighthouse.", changed: true },
    { label: "overview", text: "This is the thread \"side\".", changed: false },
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
};

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const field = (root: ParentNode, label: string) => [...root.querySelectorAll("label.field")].find((item) => item.querySelector("span")?.textContent?.startsWith(label))?.querySelector("input, textarea, select");
const dialog = (title: string) => [...document.body.querySelectorAll("dialog")].find((item) => item.querySelector("h2")?.textContent === title);
const rows = (root: ParentNode | undefined) => [...(root?.querySelectorAll(".pin-status-row") ?? [])].map((row) => [row.querySelector(".pin-path")?.textContent, row.querySelector(".pin-state")?.textContent, row.querySelector(".pin-state")?.className]);

async function settings(thread: ThreadView, threads: ThreadView[] = [HOME, SIDE]) {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready" as const, character: "ada", threads };
  const view = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: thread.id }} close={() => {}} />);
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
  expect([asked(since, "thread_prompt"), [...document.body.querySelectorAll("dialog")].map((item) => item.querySelector("h2")?.textContent), button(document.body, "What ada sees…").disabled]).toEqual([[{ name: "side" }], ["Thread settings"], true]);
  await waiting.unmount();

  app.answer((request) => { if (request["name"] === "thread_prompt") throw new Error("no model is set up"); return undefined; });
  const failed = await settings(SIDE);
  expect(button(document.body, "What ada sees…").disabled).toBe(true);
  await failed.unmount();
});

test("the prompt shows each part with its size, opens the overview and the project, marks a part changed since, and lists the project's files as the next message sends them", async () => {
  app.answer((request) => request["name"] === "thread_prompt" ? VIEW : undefined);
  const view = await settings(SIDE);
  await click(button(document.body, "What ada sees…"));
  const shown = dialog("Prompt for “The lighthouse”");
  const parts = [...(shown?.querySelectorAll("details.prompt-part") ?? [])].map((part) => [part.querySelector("summary")?.textContent, part.hasAttribute("open"), part.querySelector("pre")?.textContent]);
  expect(parts).toEqual([
    ["SOUL.md 25 Bchanged since; the model sees it after a refresh", false, "Ada keeps the lighthouse."],
    ["overview 26 B", true, "This is the thread \"side\"."],
    ["project 44 B", true, "The story.\n\n## notes/plan.md\n\nChapter three."],
  ]);
  expect(rows(shown?.querySelector("[aria-label='Project files']") ?? undefined)).toEqual([
    ["notes/plan.md", "14 B", "pin-state "],
    ["notes/edited.md", "1023 B · changed since; the model sees it after a refresh", "pin-state warn"],
    ["stories/long.md", "32.5 KB · cut: past what a project’s files can take together", "pin-state warn"],
    ["stories/longer.md", "1 KB · left out: past what a project’s files can take together", "pin-state danger"],
    ["notes/gone.md", "empty, or not in the workspace", "pin-state danger"],
    ["!git log --oneline -5", "runs with the next message", "pin-state quiet"],
  ]);
  expect(shown?.querySelector(".prompt-refresh .form-hint")?.textContent).toBe("The prompt refreshes on its own after a long pause here, and when this thread compacts. Refreshing now reads its files and runs their commands again, and the next message misses the prompt cache.");
  await click(button(shown ?? document.body, "Close"));
  expect(dialog("Prompt for “The lighthouse”")).toBeUndefined();
  await view.unmount();

  app.answer((request) => request["name"] === "thread_prompt" ? { thread: "story", parts: [], pins: [] } : undefined);
  const home = await settings(HOME);
  await click(button(document.body, "What ada sees…"));
  const empty = dialog("Prompt for “story”");
  expect([empty?.querySelector(".dialog-body > .form-text:last-of-type")?.textContent, empty?.querySelector("[aria-label='Project files']")]).toEqual(["This thread has no system prompt.", null]);
  expect(empty?.querySelector(".prompt-refresh .form-hint")?.textContent).toStartWith("The prompt refreshes on its own when this thread compacts.");
  await home.unmount();
});

test("Add a file lists the workspace's files to search, marks the ones already in a project's files, and adds the one picked to the list", async () => {
  const files = ["SOUL.md", "notes/plan.md", "notes/Lamp.md", ...Array.from({ length: 100 }, (_, at) => `days/day-${String(at).padStart(3, "0")}.md`)];
  app.answer((request) => request["name"] === "workspace_files" ? { files } : undefined);
  const view = await filesField();
  await click(button(document.body, "Add a file…"));
  await settle();
  const picker = dialog("Add a file");
  const options = () => [...(picker?.querySelectorAll("[role=option]") ?? [])].map((option) => [option.textContent, option.getAttribute("aria-selected"), (option as HTMLButtonElement).disabled]);
  const more = () => picker?.querySelector("p.picker-empty")?.textContent;
  expect(options()).toHaveLength(100);
  expect(options().slice(0, 3)).toEqual([["SOUL.md", "false", false], ["notes/plan.md", "true", true], ["notes/Lamp.md", "false", false]]);
  expect(more()).toBe("3 more; type to narrow the list.");
  const ticked = [...(picker?.querySelectorAll("[role=option]") ?? [])].map((option) => option.querySelector("svg.picker-check")?.getAttribute("width") ?? null);
  expect([picker?.querySelector(".picker-search svg")?.getAttribute("width"), ticked.slice(0, 3), ticked.filter((width) => width !== null)]).toEqual(["16", [null, "16", null], ["16"]]);
  await type(picker?.querySelector("input[type=search]"), "days/");
  expect([options().length, more()]).toEqual([100, undefined]);
  expect(picker?.querySelector(".form-text")?.textContent).toBe("Hidden files, pictures and videos aren’t listed. Any path, [[link]] or !command can still be typed into the list.");

  await type(picker?.querySelector("input[type=search]"), " LAMP ");
  expect([options(), more()]).toEqual([[["notes/Lamp.md", "false", false]], undefined]);
  await type(picker?.querySelector("input[type=search]"), "nowhere");
  expect([options(), more()]).toEqual([[], "No files match."]);
  await type(picker?.querySelector("input[type=search]"), "lamp");
  const box = field(document.body, "Files") as HTMLTextAreaElement;
  expect(document.activeElement === box).toBe(false);
  await click(picker?.querySelector("[role=option]"));
  expect([dialog("Add a file"), box.value]).toEqual([undefined, "notes/plan.md\nnotes/Lamp.md"]);
  expect([document.activeElement === box, box.selectionStart, box.selectionEnd]).toEqual([true, box.value.length, box.value.length]);
  await view.unmount();
});

test("Add a file says why the workspace's files couldn't be listed, and shows them loading until they are", async () => {
  app.answer((request) => { if (request["name"] === "workspace_files") throw new Error("the workspace helper is down"); return undefined; });
  const failed = await filesField();
  await click(button(document.body, "Add a file…"));
  await settle();
  expect([dialog("Add a file")?.querySelector("[role=alert]")?.textContent, dialog("Add a file")?.querySelector(".spinner")]).toEqual(["the workspace helper is down", null]);
  await failed.unmount();

  app.answer((request) => request["name"] === "workspace_files" ? HOLD : undefined);
  const waiting = await filesField();
  await click(button(document.body, "Add a file…"));
  await settle();
  expect([dialog("Add a file")?.querySelector("[role=alert]"), dialog("Add a file")?.querySelector(".spinner")?.getAttribute("aria-label")]).toEqual([null, "Loading files"]);
  await click(button(dialog("Add a file") ?? document.body, "Close"));
  expect(dialog("Add a file")).toBeUndefined();
  await waiting.unmount();
});

test("Refresh now refreshes the thread's prompt and shows it again, says why it couldn't, and waits while the thread is replying", async () => {
  const fresh: ThreadPromptView = { ...VIEW, parts: [{ label: "SOUL.md", text: "Ada sails.", changed: false }], pins: [] };
  let refreshed = false;
  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") { refreshed = true; return fresh; }
    if (request["name"] === "thread_prompt") return refreshed ? fresh : VIEW;
    return undefined;
  });
  const view = await settings(SIDE);
  await click(button(document.body, "What ada sees…"));
  const since = app.socket().sent.length;
  await click(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]])).toEqual([["thread_prompt_refresh", { name: "side" }], ["thread_prompt", { name: "side" }]]);
  const shown = dialog("Prompt for “The lighthouse”");
  expect([...(shown?.querySelectorAll("details.prompt-part pre") ?? [])].map((pre) => pre.textContent)).toEqual(["Ada sails."]);
  expect([shown?.querySelector("[aria-label='Saved prompt files']"), button(shown ?? document.body, "Refresh now").disabled]).toEqual([null, false]);
  await view.unmount();

  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") throw new Error("the workspace helper is down");
    if (request["name"] === "thread_prompt") return VIEW;
    return undefined;
  });
  const failing = await settings(SIDE);
  await click(button(document.body, "What ada sees…"));
  await click(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(dialog("Prompt for “The lighthouse”")?.querySelector(".prompt-refresh [role=alert]")?.textContent).toBe("the workspace helper is down");
  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") return fresh;
    if (request["name"] === "thread_prompt") return VIEW;
    return undefined;
  });
  await click(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  await settle();
  expect(dialog("Prompt for “The lighthouse”")?.querySelector(".prompt-refresh [role=alert]")).toBeNull();
  await failing.unmount();

  app.answer((request) => {
    if (request["name"] === "thread_prompt_refresh") return HOLD;
    if (request["name"] === "thread_prompt") return { ...VIEW, thread: "story" };
    return undefined;
  });
  const held = await settings(SIDE);
  await click(button(document.body, "What ada sees…"));
  const before = app.socket().sent.length;
  await click(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now"));
  expect(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refreshing…").disabled).toBe(true);
  const rid = app.sent(before).find((request) => request["name"] === "thread_prompt_refresh")?.["rid"];
  await acting(() => {
    app.socket().receive({ type: "command_output", rid, name: "thread_prompt_refresh", data: VIEW });
    app.socket().receive({ type: "request_finished", rid, outcome: "completed" });
  });
  await settle();
  expect(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now").disabled).toBe(false);
  await held.unmount();

  const { conversation } = app.state();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const replying = await settings(HOME);
  await click(button(document.body, "What ada sees…"));
  expect(button(dialog("Prompt for “story”") ?? document.body, "Refresh now").disabled).toBe(true);
  await replying.unmount();
  const other = await settings(SIDE);
  await click(button(document.body, "What ada sees…"));
  expect(button(dialog("Prompt for “The lighthouse”") ?? document.body, "Refresh now").disabled).toBe(false);
  await other.unmount();
});
