import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";

import { writeReminders, type ReminderRecord } from "../src/engine/reminders.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { isOverview, OVERVIEW_REMINDERS, OVERVIEW_THREADS, overviewOf, renderOverview, type Overview } from "../src/engine/overview.ts";
import { writeProjects, type ProjectRecord } from "../src/engine/projects.ts";
import { writeThreadsIndex, type ThreadRecord } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-18T14:30:00.000Z");
const day = (date: string) => `2026-${date}T00:00:00.000Z`;

function thread(id: string, created: string, extra: Partial<ThreadRecord> = {}): ThreadRecord {
  return { id, created_at: day(created), ...extra };
}

function project(id: string, name: string, created: string, extra: Partial<ProjectRecord> = {}): ProjectRecord {
  return { id, name, created_at: day(created), created_by: "user", history: [], ...extra };
}

function reminder(id: number, at: string, note: string, extra: Partial<ReminderRecord> = {}): ReminderRecord {
  return { id, at, note, created_at: day("11-01"), created_by: "character", ...extra };
}

const said: Message = { msg_id: "u1", role: "user", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: "2026-10-08T12:00:00.000Z" };

async function world(threads: ThreadRecord[], projects: ProjectRecord[] = [], reminders: ReminderRecord[] = []): Promise<string> {
  const data = await mkdtemp(testTmp("overview-"));
  await writeThreadsIndex(data, "ada", { version: 1, threads });
  writeProjects(data, "ada", { version: 1, projects });
  writeReminders(data, "ada", { version: 1, next_id: 100, reminders });
  return data;
}

const garden = () => [
  thread("main", "10-01", { label: "Main", project: "garden" }),
  thread("a", "10-01"),
  thread("b", "10-03", { label: "Bee" }),
  thread("c", "10-05", { pinned: day("11-02"), project: "garden" }),
  thread("d", "10-02", { pinned: day("11-01") }),
  thread("q", "10-09", { quiet: true }),
  thread("x", "10-09", { archived: day("10-10") }),
  thread("g1", "10-02", { project: "garden" }),
  thread("g2", "10-04", { project: "garden" }),
  thread("l1", "10-06", { project: "lawn", label: "Mow" }),
  thread("o1", "10-07", { project: "old" }),
];

const projects = () => [
  project("garden", "Garden", "09-03", { instructions: "Water daily.", files: ["notes.md", "!date"] }),
  project("lawn", "Lawn", "09-02", { folder: "Outside" }),
  project("old", "Old", "09-04", { archived: day("10-20") }),
  project("empty", "Empty", "10-20"),
  project("bare", "Bare", "09-01"),
];

const reminders = () => [
  reminder(2, "2026-11-20T09:00:00.000Z", "Water\n  the   plants", { every: "1d", project: "garden" }),
  reminder(1, "2026-11-19T09:00:00.000Z", "x".repeat(100), { project: "ghost" }),
  reminder(3, "2026-11-19T09:00:00.000Z", "Same time"),
];

describe("the overview of a character's threads, projects and reminders", () => {
  test("names the thread it is written for and its project, lists the others but leaves out quiet, archived and archived projects' threads, and counts each live project's threads", async () => {
    const data = await world(garden(), projects(), reminders());
    writeConversation(conversationOf(data, "ada", "a"), serializeMessages([said]));
    expect(await overviewOf(data, "ada", "main", NOW)).toEqual({
      written: "2026-11-18T14:30:00.000Z",
      here: { id: "main", label: "Main", project: { id: "garden", name: "Garden", instructions: "Water daily.", files: ["notes.md", "!date"] } },
      pinned: [{ id: "d", at: day("10-02") }, { id: "c", project: "Garden", at: day("10-05") }],
      projects: [
        { id: "empty", name: "Empty", threads: 0 },
        { id: "lawn", name: "Lawn", folder: "Outside", threads: 1, newest: { id: "l1", label: "Mow", project: "Lawn", at: day("10-06") } },
        { id: "garden", name: "Garden", threads: 3, newest: { id: "c", project: "Garden", at: day("10-05") } },
        { id: "bare", name: "Bare", threads: 0 },
      ],
      threads: [{ id: "a", at: "2026-10-08T12:00:00.000Z" }, { id: "b", label: "Bee", at: day("10-03") }],
      more_threads: 0,
      reminders: [
        { id: 1, at: "2026-11-19T09:00:00.000Z", note: "x".repeat(100) },
        { id: 3, at: "2026-11-19T09:00:00.000Z", note: "Same time" },
        { id: 2, at: "2026-11-20T09:00:00.000Z", every: "1d", project: "Garden", note: "Water\n  the   plants" },
      ],
      more_reminders: 0,
    });
  });

  test("leaves out the thread it is written for wherever it would be listed, and names a thread there is no record of by its id alone", async () => {
    const data = await world(garden(), projects());
    const fromG1 = await overviewOf(data, "ada", "g1", NOW);
    expect([fromG1.here, fromG1.projects.find((each) => each.id === "garden")?.threads]).toEqual([{ id: "g1", project: { id: "garden", name: "Garden", instructions: "Water daily.", files: ["notes.md", "!date"] } }, 3]);
    const fromB = await overviewOf(data, "ada", "b", NOW);
    expect([fromB.here, fromB.threads.map((each) => each.id)]).toEqual([{ id: "b", label: "Bee" }, ["a"]]);
    expect((await overviewOf(data, "ada", "ghost", NOW)).here).toEqual({ id: "ghost" });
    expect((await overviewOf(data, "ada", "l1", NOW)).here).toEqual({ id: "l1", label: "Mow", project: { id: "lawn", name: "Lawn", files: [] } });
    expect((await overviewOf(data, "ada", "x", NOW)).here).toEqual({ id: "x" });
  });

  test("lists at most fifteen threads and twelve reminders, and counts the rest", async () => {
    const many = Array.from({ length: OVERVIEW_THREADS + 2 }, (_, n) => thread(`t${String(n).padStart(2, "0")}`, `10-${String(n + 1).padStart(2, "0")}`));
    const ringing = Array.from({ length: OVERVIEW_REMINDERS + 1 }, (_, n) => reminder(n + 1, `2026-11-${String(n + 19)}T09:00:00.000Z`, `reminder ${String(n + 1)}`));
    const overview = await overviewOf(await world([thread("main", "09-01"), ...many], [], ringing), "ada", "main", NOW);
    expect([overview.threads.length, overview.threads[0]?.id, overview.threads.at(-1)?.id, overview.more_threads]).toEqual([15, "t16", "t02", 2]);
    expect([overview.reminders.length, overview.reminders.at(-1)?.id, overview.more_reminders]).toEqual([12, 12, 1]);
    const exactly = await overviewOf(await world([thread("main", "09-01"), ...many.slice(2)], [], ringing.slice(1)), "ada", "main", NOW);
    expect([exactly.threads.length, exactly.more_threads, exactly.reminders.length, exactly.more_reminders]).toEqual([15, 0, 12, 0]);
  });

  test("with nothing kept yet is the thread alone", async () => {
    const data = await mkdtemp(testTmp("overview-"));
    expect(await overviewOf(data, "ada", "main", NOW)).toEqual({ written: "2026-11-18T14:30:00.000Z", here: { id: "main" }, pinned: [], projects: [], threads: [], more_threads: 0, reminders: [], more_reminders: 0 });
  });
});

describe("the overview as the character reads it", () => {
  const empty: Overview = { written: "2026-11-18T14:30:00.000Z", here: { id: "lamp" }, pinned: [], projects: [], threads: [], more_threads: 0, reminders: [], more_reminders: 0 };
  const render = (overview: Overview) => renderOverview(new Texts(), overview, "Mara", "UTC") ?? "";

  test("says where the character is, when it was written, each section that has something in it, and how to change them", async () => {
    const data = await world(garden(), projects(), reminders());
    writeConversation(conversationOf(data, "ada", "a"), serializeMessages([said]));
    expect(render(await overviewOf(data, "ada", "main", NOW))).toBe(`Current thread: "Main" (main) in project "Garden".
Overview generated Wednesday 2026-11-18 · 2:30 PM (refreshed on thread start, after an idle period, and after compaction).

Pinned threads:
- "d", last Friday 2026-10-02 · 12:00 AM
- "c", in Garden, last Monday 2026-10-05 · 12:00 AM

Projects:
- Empty: 0 threads
- Lawn (folder Outside): 1 thread, newest "Mow", Tuesday 2026-10-06 · 12:00 AM
- Garden: 3 threads, newest "c", Monday 2026-10-05 · 12:00 AM
- Bare: 0 threads

Recent threads:
- "a", last Thursday 2026-10-08 · 12:00 PM
- "Bee" (b), last Saturday 2026-10-03 · 12:00 AM

Reminders:
- #1 Thursday 2026-11-19 · 9:00 AM: ${"x".repeat(89)}…
- #3 Thursday 2026-11-19 · 9:00 AM: Same time
- #2 Friday 2026-11-20 · 9:00 AM, every 1d, Garden: Water the plants

All message history across threads is in the SQLite database at \`$SHORE_CHAT_LOGS\`.

Commands:
  shore self thread new [--project P] "message"
  shore self reminder add WHEN [--project P] [--every E] [--check CMD] "note"
  shore self reminder edit ID [--when W] [--note N] [--every E | --no-every] [--check CMD | --no-check]
  shore self reminder list | shore self reminder cancel ID
  shore self project new NAME [--folder F] | shore self project edit NAME | shore self project list

Project threads appear on the project page; other threads appear in Mara's main thread list.
When a reminder comes due, you wake in a new thread (in its project, if it has one). Replies mark it unread for Mara; an empty wake stays hidden unless Mara looks for it.`);
  });

  test("leaves out each section with nothing in it, and names a thread without a label by its id", () => {
    const text = render(empty);
    expect(text.split("\n").slice(0, 2)).toEqual([
      "Current thread: \"lamp\".",
      "Overview generated Wednesday 2026-11-18 · 2:30 PM (refreshed on thread start, after an idle period, and after compaction).",
    ]);
    expect(["Pinned threads:", "Projects:", "Recent threads:", "Reminders:"].map((heading) => text.includes(`\n${heading}\n`))).toEqual([false, false, false, false]);
    expect(render({ ...empty, here: { id: "lamp", project: { id: "garden", name: "Garden", files: [] } } }).split("\n")[0]).toBe("Current thread: \"lamp\" in project \"Garden\".");
  });

  test("counts what it left out, cuts a long note to one line of ninety characters, and shows a time it can't read as no time", () => {
    const text = render({
      ...empty,
      threads: [{ id: "a" }, { id: "b", at: "never" }], more_threads: 3,
      projects: [{ id: "p", name: "Plans", threads: 1, newest: { id: "n" } }],
      reminders: [
        { id: 1, at: "2026-11-19T09:00:00.000Z", note: `${"a".repeat(88)} bbb` },
        { id: 2, at: "2026-11-19T09:00:00.000Z", note: "y".repeat(90) },
        { id: 3, at: "2026-11-19T09:00:00.000Z", note: "🌱".repeat(91) },
      ],
      more_reminders: 1,
    });
    expect(text).toContain("\nRecent threads:\n- \"a\"\n- \"b\"\n- and 3 more\n");
    expect(text).toContain("\nProjects:\n- Plans: 1 thread, newest \"n\"\n");
    expect(text).toContain(`\nReminders:\n- #1 Thursday 2026-11-19 · 9:00 AM: ${"a".repeat(88)}…\n- #2 Thursday 2026-11-19 · 9:00 AM: ${"y".repeat(90)}\n- #3 Thursday 2026-11-19 · 9:00 AM: ${"🌱".repeat(89)}…\n- and 1 more\n`);
  });

  test("says under a reminder when its check last failed and why, on one line of ninety characters, and nothing under one whose check works", async () => {
    const data = await world([thread("main", "09-01")], [], [
      reminder(1, "2026-11-19T09:00:00.000Z", "Backups", { every: "1h", check: "backup --late", failed: { at: "2026-11-18T14:00:00.000Z", text: "exited with status 3: disk\n  full" } }),
      reminder(2, "2026-11-19T10:00:00.000Z", "Index", { every: "1d", check: "index --stale", failed: { at: "2026-11-18T10:00:00.000Z", text: "z".repeat(91) } }),
      reminder(3, "2026-11-19T11:00:00.000Z", "Beans", { every: "1d", check: "true" }),
    ]);
    const overview = await overviewOf(data, "ada", "main", NOW);
    expect(overview.reminders.map((each) => each.failed?.at)).toEqual(["2026-11-18T14:00:00.000Z", "2026-11-18T10:00:00.000Z", undefined]);
    expect(render(overview)).toContain([
      "- #1 Thursday 2026-11-19 · 9:00 AM, every 1h: Backups",
      "  Check failed Wednesday 2026-11-18 · 2:00 PM: exited with status 3: disk full",
      "- #2 Thursday 2026-11-19 · 10:00 AM, every 1d: Index",
      `  Check failed Wednesday 2026-11-18 · 10:00 AM: ${"z".repeat(89)}…`,
      "- #3 Thursday 2026-11-19 · 11:00 AM, every 1d: Beans",
      "",
    ].join("\n"));
  });

  test("says under a reminder it couldn't be woken for when that was and why, and leaves out where it keeps how the wake stands", async () => {
    const data = await world([thread("main", "09-01")], [], [
      reminder(1, "2026-11-19T09:00:00.000Z", "Beans", { waking: { thread: "beans", rang: "2026-11-18T14:00:00.000Z", tries: 2, failed: { at: "2026-11-18T14:10:00.000Z", text: "no\n internet" } } }),
    ]);
    const overview = await overviewOf(data, "ada", "main", NOW);
    expect(overview.reminders).toEqual([{ id: 1, at: "2026-11-19T09:00:00.000Z", note: "Beans", wake_failed: { at: "2026-11-18T14:10:00.000Z", text: "no\n internet" } }]);
    expect(render(overview)).toContain("- #1 Thursday 2026-11-19 · 9:00 AM: Beans\n  Came due, but waking you failed Wednesday 2026-11-18 · 2:10 PM, and is tried again at the time above: no internet\n");
  });

  test("is nothing when its text is switched off", () => {
    expect(renderOverview(Texts.from({ overview: null }), empty, "Mara", "UTC")).toBeUndefined();
  });
});

describe("a kept overview", () => {
  test("is one only with when it was written, where it is, and its lists", () => {
    const kept = { written: "2026-11-18T14:30:00.000Z", here: { id: "main" }, pinned: [], projects: [], threads: [], more_threads: 0, reminders: [], more_reminders: 0 };
    expect(isOverview(kept)).toBe(true);
    const without = (["written", "here", "pinned", "projects", "threads", "reminders"] as const).map((key) => ({ ...kept, [key]: key === "written" ? 3 : key === "here" ? "main" : {} }));
    expect([null, "overview", 3, {}, { ...kept, here: null }, { ...kept, here: { id: 3 } }, ...without].map(isOverview)).toEqual(Array.from<boolean>({ length: 12 }).fill(false));
  });
});
