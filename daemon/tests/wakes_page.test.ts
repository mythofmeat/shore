import { Texts } from "../src/texts/texts.ts";
import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { ASKED_STATE, AskedWakes } from "../src/autonomy/asked_wakes.ts";
import type { Kept, Standing } from "../src/autonomy/schedule_status.ts";
import { statusLine, tell } from "../src/autonomy/schedule_status.ts";
import type { Schedule } from "../src/autonomy/schedule_file.ts";
import { problemInWords } from "../src/autonomy/schedule_scan.ts";
import { addressed } from "../src/autonomy/asked_list.ts";
import { foldersInWords } from "../src/autonomy/trigger_service.ts";
import { wakesIn, type WakeEvent } from "../src/autonomy/wake_log.ts";
import { cantRun, inParts, shownState, userWords, wakesPage, type PageFacts } from "../src/autonomy/wakes_page.ts";
import type { AppConfig } from "../src/config/app.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { WakesView } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { writeDocument } from "../src/storage/documents.ts";
import { restoreTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";
import { selfLine } from "./support/self.ts";
import { MINUTE, T0, at, fires, hold, stored, textOf, turnsOf, withCharacter, withTriggers, type Harness } from "./support/wakes.ts";

const TEXTS = new Texts();

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const named = (app: AppConfig): void => {
  withTriggers(app);
  app.chat.display_name = "User";
};

async function put(folder: string, path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n"));
}

const iso = (minutes: number): string => new Date(T0 + minutes * MINUTE).toISOString();

async function asked<T>(h: Pick<Harness, "command">, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer: ServerMessage = await h.command(name, args);
  if (answer.type !== "command_output") throw new Error(JSON.stringify(answer));
  return answer.data as T;
}

async function refused(h: Pick<Harness, "command">, name: string, args: Record<string, unknown> = {}): Promise<[string, string]> {
  const answer: ServerMessage = await h.command(name, args);
  return answer.type === "error" ? [answer.code, answer.message] : ["", JSON.stringify(answer)];
}

const page = async (h: Pick<Harness, "command">): Promise<WakesView> => await asked<WakesView>(h, "wakes");

const line = (parts: WakesView["schedules"][number]["status"]): string =>
  parts.map((part) => part.at === undefined ? part.text ?? "" : `<${String((Date.parse(part.at) - T0) / MINUTE)}>`).join("");

const status = (view: WakesView, name: string): string => line(view.schedules.find((each) => each.name === name)?.status ?? []);

const shown = (request: SidecarRequest | undefined): string[] => (turnsOf(request).at(-1)?.[1] ?? "").split("|");

const resultsIn = (request: SidecarRequest): boolean => request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true;

const LAMP = ["every: 10m", "cooldown: 0s", "check: echo the lamp is low"];

const SCHEDULE: Schedule = { name: "mail", file: "notes/mail.md", folder: "notes", when: { kind: "every", everyMs: 30 * MINUTE }, wakes: true, text: "Read the mail.", check: "./new-mail.sh", files: [], limitMs: undefined, cooldownMs: undefined, between: undefined };
const QUIET: Schedule = { ...SCHEDULE, name: "backups", wakes: false };
const PLAIN: Schedule = { ...SCHEDULE, check: undefined };
const KEPT: Kept = { nextAt: T0 + 30 * MINUTE };

const said = (schedule: Schedule, kept: Kept, each: Standing): string =>
  line(inParts((clock) => statusLine(schedule, kept, each, userWords(TEXTS, "Mira", clock))));

test("every status reads to the user as it reads to her, with her named where she is told you, and each time left for the browser to write", () => {
  const next: Standing = { is: "next", at: T0 + 30 * MINUTE };
  expect([
    said(SCHEDULE, KEPT, { is: "stopped" }),
    said(SCHEDULE, KEPT, { is: "running", since: T0 + 2 * MINUTE }),
    said(SCHEDULE, KEPT, { is: "off" }),
    said(SCHEDULE, KEPT, { is: "paused" }),
    said(SCHEDULE, KEPT, { is: "paused", until: T0 + 90 * MINUTE }),
    said(SCHEDULE, KEPT, { is: "dormant" }),
    said(SCHEDULE, KEPT, { is: "thread", thread: "garden", state: "on hold" }),
    said(SCHEDULE, KEPT, { is: "thread", thread: "garden", state: "archived" }),
    said(SCHEDULE, KEPT, { is: "thread", thread: "garden", state: "missing" }),
    said(SCHEDULE, KEPT, { is: "budget", name: "daily" }),
    said(SCHEDULE, KEPT, { is: "budget", name: "daily", until: T0 + 600 * MINUTE }),
    said(SCHEDULE, KEPT, { is: "unread", why: "permission denied" }),
    said(SCHEDULE, KEPT, { is: "unread", why: "permission denied", folder: "" }),
    said(SCHEDULE, KEPT, { is: "unread", why: "it took longer than 10 seconds", folder: "/srv/notes" }),
    said(SCHEDULE, KEPT, { is: "behind" }),
  ]).toEqual([
    "waiting: Shore is stopped",
    "running since <2>",
    "switched off by you, with all Mira's wakes",
    "paused by you",
    "paused by you until <90>",
    "passing over its times while Mira is dormant",
    'waiting: its scheduled conversation "garden" is on hold',
    'waiting: its scheduled conversation "garden" is archived',
    'waiting: Mira has no thread "garden"',
    'waiting: the budget "daily" is used up',
    'waiting: the budget "daily" is used up until <600>',
    "waiting: Shore can't read its file (permission denied)",
    "waiting: Shore can't look in Mira's workspace (permission denied)",
    "waiting: Shore can't look in /srv/notes (it took longer than 10 seconds)",
    "waiting: another wake is running",
  ]);
  expect([
    said(SCHEDULE, KEPT, next),
    said(PLAIN, KEPT, next),
    said(SCHEDULE, { ...KEPT, lastWokeAt: T0 - 5 * MINUTE }, next),
    said(SCHEDULE, { ...KEPT, held: "hours" }, { ...next, held: "hours" }),
    said(SCHEDULE, { ...KEPT, held: "cooldown" }, { ...next, held: "cooldown" }),
    said(QUIET, KEPT, next),
    said(QUIET, { ...KEPT, lastRanAt: T0 - 7 * MINUTE }, next),
    said(SCHEDULE, { ...KEPT, checkFailing: { since: T0 - 60 * MINUTE, how: "exited with status 2: no" } }, next),
    said(SCHEDULE, { ...KEPT, wakeFailed: { since: T0 - 90 * MINUTE, at: T0 - 20 * MINUTE, error: "the model was overloaded" } }, next),
  ]).toEqual([
    "next check <30>, hasn't woken Mira yet",
    "next wake <30>, hasn't woken Mira yet",
    "next check <30>, last woke Mira <-5>",
    "next check <30>, when its hours open, hasn't woken Mira yet",
    "next check <30>, when its cooldown is over, hasn't woken Mira yet",
    "next run <30>",
    "next run <30>, last ran <-7>",
    "not running since <-60>: its check exited with status 2: no",
    "next check <30>; its last wake failed <-20>: the model was overloaded",
  ]);
});

test("a line's times come apart from its words whatever the words hold, and nothing in the words is taken for a time", () => {
  expect(inParts((clock) => `a ${clock(0)} b ${clock(1000)}`)).toEqual([{ text: "a " }, { at: "1970-01-01T00:00:00.000Z" }, { text: " b " }, { at: "1970-01-01T00:00:01.000Z" }]);
  expect(inParts((clock) => `${clock(0)}${clock(1000)} after`)).toEqual([{ at: "1970-01-01T00:00:00.000Z" }, { at: "1970-01-01T00:00:01.000Z" }, { text: " after" }]);
  expect(inParts(() => "")).toEqual([]);
  expect(inParts(() => "no time at all")).toEqual([{ text: "no time at all" }]);
  let other = "";
  inParts((clock) => { other = clock(5000); return other; });
  expect(inParts((clock) => `it printed ${other}, at ${clock(0)}`)).toEqual([{ text: `it printed ${other}, at ` }, { at: "1970-01-01T00:00:00.000Z" }]);
  expect(other).toContain("1970-01-01T00:00:05.000Z");
});

test("the page marks a schedule by the one thing it is doing, and as failing only when it would run and its check or its last wake failed", () => {
  const failing: Kept = { ...KEPT, checkFailing: { since: T0, how: "exited with status 2" } };
  const failed: Kept = { ...KEPT, wakeFailed: { since: T0, at: T0, error: "overloaded" } };
  const states = (kept: Kept): string[] => ([
    { is: "next", at: T0 }, { is: "running", since: T0 }, { is: "paused" }, { is: "off" }, { is: "stopped" }, { is: "dormant" },
    { is: "thread", thread: "garden", state: "on hold" }, { is: "budget", name: "daily" }, { is: "unread", why: "x" }, { is: "behind" },
  ] satisfies Standing[]).map((each) => shownState(each, kept));
  expect(states(KEPT)).toEqual(["next", "running", "paused", "off", "waiting", "waiting", "waiting", "waiting", "waiting", "waiting"]);
  expect(states(failing)).toEqual(["failing", "running", "paused", "off", "waiting", "waiting", "waiting", "waiting", "waiting", "waiting"]);
  expect(states(failed)).toEqual(["failing", "running", "paused", "off", "waiting", "waiting", "waiting", "waiting", "waiting", "waiting"]);
});

const AROUND: PageFacts["around"] = { now: T0, home: "main", stopped: false, wakesOn: true, dormant: false, thread: () => "open", feed: (name) => name === "mail" ? "mail" : undefined, budget: () => undefined };

test("Run once now is refused for the reasons a wake could not start, each as a sentence of its own, and for no other reason", () => {
  const mira = addressed({ her: "Mira" });
  const why = (schedule: Schedule, kept: Kept, around: Partial<PageFacts["around"]>): string | undefined => cantRun(TEXTS, schedule, kept, { ...AROUND, ...around }, mira);
  expect(why(SCHEDULE, KEPT, {})).toBeUndefined();
  expect(why(SCHEDULE, KEPT, { dormant: true })).toBeUndefined();
  expect([
    why(QUIET, KEPT, {}),
    why(SCHEDULE, KEPT, { stopped: true }),
    why(SCHEDULE, KEPT, { wakesOn: false }),
    why(SCHEDULE, { ...KEPT, unread: { why: "permission denied" } }, {}),
    why(SCHEDULE, { ...KEPT, unread: { why: "permission denied", folder: "" } }, {}),
    why(SCHEDULE, KEPT, { thread: (id) => id === "mail" ? "on hold" : "open" }),
    why(SCHEDULE, KEPT, { thread: (id) => id === "mail" ? "archived" : "open" }),
    why({ ...SCHEDULE, name: "fresh" }, KEPT, { thread: () => "archived" }),
    why(SCHEDULE, KEPT, { budget: (schedule) => schedule.name === "mail" ? { name: "daily" } : undefined }),
  ]).toEqual([
    "It never wakes Mira, so there is no wake of it to run.",
    "Shore is stopped.",
    "Mira's wakes are switched off.",
    "Shore can't read its file (permission denied).",
    "Shore can't look in Mira's workspace (permission denied).",
    'Its scheduled conversation "mail" is on hold.',
    'Its scheduled conversation "mail" is archived.',
    undefined,
    'The budget "daily" is used up.',
  ]);
  expect(why(QUIET, { ...KEPT, unread: { why: "x" } }, { stopped: true, wakesOn: false })).toBe("It never wakes Mira, so there is no wake of it to run.");
  expect(why(SCHEDULE, { ...KEPT, unread: { why: "x" } }, { stopped: true, wakesOn: false })).toBe("Shore is stopped.");
  expect(why(SCHEDULE, { ...KEPT, unread: { why: "x" } }, { wakesOn: false, thread: () => "on hold" })).toBe("Mira's wakes are switched off.");
  expect(why(SCHEDULE, { ...KEPT, unread: { why: "x" } }, { thread: () => "on hold" })).toBe("Shore can't read its file (x).");
  expect(why(SCHEDULE, KEPT, { thread: () => "on hold", budget: () => ({ name: "daily" }) })).toBe('Its scheduled conversation "mail" is on hold.');
});

test("a problem that speaks of her is written of her by name on the page, and her workspace is hers there", () => {
  const mira = addressed({ her: "Mira" });
  expect([
    problemInWords(TEXTS, { of: "shut", folder: "", why: "permission denied" }, mira),
    problemInWords(TEXTS, { of: "shut", folder: "/srv/notes", why: "it isn't there" }, mira),
    problemInWords(TEXTS, { of: "unread", why: "permission denied" }, mira),
    problemInWords(TEXTS, { of: "unread", why: "permission denied", folder: "" }, mira),
    problemInWords(TEXTS, { of: "no bash" }, mira),
  ]).toEqual([
    "Shore can't look in Mira's workspace: permission denied.",
    "Shore can't look in /srv/notes: it isn't there.",
    "Shore can't read it (permission denied).",
    "Shore can't look in Mira's workspace (permission denied).",
    "Its `check` can't run, because Mira doesn't have the bash tool.",
  ]);
  expect([
    problemInWords(TEXTS, { of: "shut", folder: "", why: "permission denied" }),
    problemInWords(TEXTS, { of: "unread", why: "permission denied", folder: "" }),
    problemInWords(TEXTS, { of: "no bash" }),
  ]).toEqual([
    "Shore can't look in your workspace: permission denied.",
    "Shore can't look in your workspace (permission denied).",
    "Its `check` can't run, because you don't have the bash tool.",
  ]);
  expect([foldersInWords([], "Mira's"), foldersInWords(["/srv/notes"], "Mira's"), foldersInWords(["/srv/notes", "/srv/more"], "Mira's"), foldersInWords(["/srv/notes"])]).toEqual([
    "Mira's workspace", "Mira's workspace and /srv/notes", "Mira's workspace, /srv/notes and /srv/more", "your workspace and /srv/notes",
  ]);
});

const event = (kind: WakeEvent["kind"], detail: string, minutes: number, more: Partial<WakeEvent> = {}): WakeEvent => ({ timestamp: iso(minutes), kind, detail, ...more });

test("the wakes in the log are told apart by their own lines: what set each off, what it did, and the one way it ended", () => {
  const key = (thread: string, minutes: number): string => `${thread} ${iso(minutes)}`;
  const lines = [
    { event: event("tick_fired", 'Woken in "garden" by trigger "beds"', 0, { set_off: { thread: "garden", schedules: ["beds"] } }), key: undefined },
    { event: event("dormant", "something else that was logged meanwhile", 1), key: undefined },
    { event: event("tool_use", "Tool: read → the log", 6), key: key("garden", 0) },
    { event: event("tool_use", "Tool: bash → ok", 6), key: key("garden", 0) },
    { event: event("message_sent", "Autonomous message sent: Bed 3 is dry.", 6), key: key("garden", 0) },
    { event: event("tick_fired", 'Woken in "attic" by trigger "dust"', 7), key: undefined },
    { event: event("call_failed", 'Wake skipped: "attic" is on hold', 7), key: undefined },
    { event: event("tick_fired", 'Woken in "main" by a hand-off from "main"', 10, { set_off: { thread: "main", schedules: [], asked: 3, asked_from: "main" } }), key: key("main", 10) },
    { event: event("call_failed", "Model call failed on round 2 — the model was overloaded", 11), key: key("main", 10) },
    { event: event("tick_fired", 'Woken in "main" by a start by hand', 20, { set_off: { thread: "main", schedules: ["mail"], by_hand: true } }), key: key("main", 20) },
    { event: event("timeout", 'Wake in "main" reached its limit of 30 minutes and was stopped', 50), key: key("main", 20) },
    { event: event("call_failed", "The push that went with a message was not sent: by then a push was no longer allowed", 50), key: key("main", 20) },
    { event: event("tick_fired", 'Woken in "main" by trigger "mail"', 60), key: key("main", 60) },
    { event: event("wake", 'Wake in "main" stopped by User', 61), key: key("main", 60) },
    { event: event("message_skipped", "Wake completed — no message sent", 61), key: key("main", 60) },
    { event: event("tick_fired", 'Woken in "main" by trigger "mail"', 70), key: key("main", 70) },
    { event: event("wake", 'Wake in "main" stopped for User\'s message', 71), key: key("main", 70) },
    { event: event("tick_fired", 'Woken in "main" by trigger "mail"', 80), key: key("main", 80) },
    { event: event("budget_paused", 'Wake paused before round 0 — the budget "daily" is used up', 80), key: key("main", 80) },
    { event: event("tick_fired", 'Woken in "main" by trigger "mail"', 90), key: key("main", 90) },
    { event: event("call_failed", 'Wake in "main" stopped: the thread was changed while it ran', 91), key: key("main", 90) },
    { event: event("tick_fired", 'Woken in "gift" by its seal coming off', 95), key: key("gift", 95) },
    { event: event("message_sent", "A message was left in a sealed thread", 96), key: key("gift", 95) },
  ];
  expect(wakesIn(lines)).toEqual([
    {
      thread: "garden", at: iso(0), startedAt: iso(0), endedAt: iso(6), setOff: { thread: "garden", schedules: ["beds"] }, woken: 'Woken in "garden" by trigger "beds"',
      toolCalls: 2, tools: ["read", "bash"], sent: ["Bed 3 is dry."], ended: "finished",
    },
    {
      thread: "main", at: iso(10), startedAt: iso(10), endedAt: iso(11), setOff: { thread: "main", schedules: [], asked: 3, asked_from: "main" }, woken: 'Woken in "main" by a hand-off from "main"',
      toolCalls: 0, tools: [], sent: [], ended: "failed", why: "the model was overloaded",
    },
    {
      thread: "main", at: iso(20), startedAt: iso(20), endedAt: iso(50), setOff: { thread: "main", schedules: ["mail"], by_hand: true }, woken: 'Woken in "main" by a start by hand',
      toolCalls: 0, tools: [], sent: [], ended: "limit", why: 'Wake in "main" reached its limit of 30 minutes and was stopped',
    },
    { thread: "main", at: iso(60), startedAt: iso(60), endedAt: iso(61), setOff: undefined, woken: 'Woken in "main" by trigger "mail"', toolCalls: 0, tools: [], sent: [], ended: "stopped" },
    { thread: "main", at: iso(70), startedAt: iso(70), endedAt: iso(71), setOff: undefined, woken: 'Woken in "main" by trigger "mail"', toolCalls: 0, tools: [], sent: [], ended: "interrupted" },
    { thread: "main", at: iso(80), startedAt: iso(80), endedAt: iso(80), setOff: undefined, woken: 'Woken in "main" by trigger "mail"', toolCalls: 0, tools: [], sent: [], ended: "budget", why: 'the budget "daily" is used up' },
    { thread: "main", at: iso(90), startedAt: iso(90), endedAt: iso(91), setOff: undefined, woken: 'Woken in "main" by trigger "mail"', toolCalls: 0, tools: [], sent: [], ended: "failed", why: 'Wake in "main" stopped: the thread was changed while it ran' },
    { thread: "gift", at: iso(95), startedAt: iso(95), endedAt: iso(96), setOff: undefined, woken: 'Woken in "gift" by its seal coming off', toolCalls: 0, tools: [], sent: [""], ended: "finished" },
  ]);
  const busy = [
    { event: event("tick_fired", 'Woken in "main" by trigger "mail"', 0), key: key("main", 0) },
    ...["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((name) => ({ event: event("tool_use", `Tool: ${name} → ok → and more`, 1), key: key("main", 0) })),
    { event: event("tool_use", "Wrap-up nudge on round 6, with 2 minutes left", 1), key: key("main", 0) },
  ];
  expect(wakesIn(busy).map((wake) => [wake.toolCalls, wake.tools])).toEqual([[10, ["a", "b", "c", "d", "e", "f", "g", "h"]]]);
  const two = [
    { event: event("tick_fired", "first", 0), key: undefined },
    { event: event("tool_use", "Tool: a → ok", 1), key: key("main", 0) },
    { event: event("tool_use", "Tool: b → ok", 5), key: key("main", 4) },
    { event: event("tick_fired", "stale", 6), key: undefined },
    { event: event("tick_fired", "own", 7), key: key("main", 7) },
    { event: event("tool_use", "Tool: c → ok", 8), key: key("main", 7) },
  ];
  expect(wakesIn(two).map((wake) => [wake.at, wake.woken, wake.startedAt])).toEqual([[iso(0), "first", iso(0)], [iso(4), "", iso(5)], [iso(7), "own", iso(7)]]);
  expect(wakesIn([{ event: event("tool_use", "Tool: a → ok", 1), key: "nospace" }])).toEqual([]);
});

const FACTS: PageFacts = {
  texts: TEXTS,
  character: "Mira",
  listing: { folders: "your workspace", schedules: [], problems: [], asked: [], pauses: [] },
  around: AROUND,
  folders: "Mira's workspace",
  running: undefined,
  recent: [],
  wakesLeft: 2,
  sealed: () => false,
};

test("of a sealed thread the page shows that a wake was asked for, is running or ran there, and nothing of what it is for", () => {
  const wake = { number: 4, text: "Wrap the present.", thread: "gift", from: "main", askedAt: T0, at: T0 + 60 * MINUTE, fromWake: false, limitMs: 30 * MINUTE };
  const open = { ...wake, number: 5, thread: "garden", at: undefined };
  const once = { ...wake, number: 6, thread: "garden", text: "mail", schedule: "mail" };
  const past = {
    thread: "gift", at: iso(0), startedAt: iso(0), endedAt: iso(3), setOff: { thread: "gift", schedules: [], asked: 2, asked_from: "main" }, woken: 'Woken in "gift" by a hand-off from "main"',
    toolCalls: 0, tools: [], sent: [""], ended: "failed" as const, why: "the model was overloaded",
  };
  const view = wakesPage({
    ...FACTS,
    listing: { ...FACTS.listing, asked: [wake, open, once] },
    running: { startedAt: T0 + 5 * MINUTE, thread: "gift", firings: [{ name: "", asked: 2, from: "main", reason: "Wrap the present.", at: T0 }], stopping: true },
    recent: [past, { ...past, thread: "garden", at: iso(10), sent: ["Bed 3 is dry."], tools: ["read"], toolCalls: 1 }, { ...past, thread: "garden", at: iso(20), setOff: undefined }],
    sealed: (thread) => thread === "gift",
  });
  expect(view.asked).toEqual([
    { number: 4, asked_at: iso(0), at: iso(60), sealed: true },
    { number: 5, asked_at: iso(0), sealed: false, thread: "garden", from: "main", text: "Wrap the present." },
    { number: 6, asked_at: iso(0), at: iso(60), sealed: false, thread: "garden", from: "main", schedule: "mail" },
  ]);
  expect(view.running).toEqual({ since: iso(5), stopping: true, sealed: true, set_off: { schedules: [], by_hand: false } });
  expect(view.recent).toEqual([
    { at: iso(0), started_at: iso(0), ended_at: iso(3), ended: "failed", sealed: true, tool_calls: 0, tools: [], sent: [""] },
    { at: iso(10), started_at: iso(0), ended_at: iso(3), ended: "failed", sealed: false, thread: "garden", set_off: { schedules: [], asked: 2, asked_from: "main", by_hand: false }, tool_calls: 1, tools: ["read"], sent: ["Bed 3 is dry."], why: "the model was overloaded" },
    { at: iso(20), started_at: iso(0), ended_at: iso(3), ended: "failed", sealed: false, thread: "garden", woken: 'Woken in "gift" by a hand-off from "main"', tool_calls: 0, tools: [], sent: [""], why: "the model was overloaded" },
  ]);
  const running = wakesPage({ ...FACTS, running: { startedAt: T0, thread: "garden", firings: [{ name: "beds", file: "beds.md", reason: "", at: T0, byHand: true }] } }).running;
  expect(running).toEqual({ since: iso(0), stopping: false, sealed: false, thread: "garden", set_off: { schedules: ["beds"], by_hand: true } });
  expect(wakesPage({ ...FACTS, running: { startedAt: T0, thread: "garden" } }).running?.set_off).toEqual({ schedules: [], by_hand: false });
  expect(wakesPage(FACTS).running).toBeNull();
});

test("the page gives a schedule that wakes her its own scheduled conversation once it has one, and a chore none", () => {
  const view = wakesPage({ ...FACTS, listing: { ...FACTS.listing, schedules: [{ schedule: SCHEDULE, kept: KEPT }, { schedule: { ...SCHEDULE, name: "fresh" }, kept: KEPT }, { schedule: QUIET, kept: KEPT }] } });
  expect(view.schedules.map((each) => [each.name, each.thread ?? null])).toEqual([["mail", "mail"], ["fresh", null], ["backups", null]]);
});

test("the page gives each schedule the prompt files a thread that answers it starts with: its file, then its files from its folder", () => {
  const view = wakesPage({ ...FACTS, listing: { ...FACTS.listing, schedules: [{ schedule: { ...SCHEDULE, files: ["inbox.md", "../plans/week.md", "../../outside.md", "!ls new", "!echo 'it''s'"] }, kept: KEPT }, { schedule: { ...SCHEDULE, name: "top", file: "top.md", folder: ".", files: ["a.md", "!ls"] }, kept: KEPT }] } });
  expect(view.schedules.map((each) => each.prompt_files)).toEqual([
    ["notes/mail.md", "notes/inbox.md", "plans/week.md", "!cd 'notes' && ls new", "!cd 'notes' && echo 'it''s'"],
    ["top.md", "a.md", "!ls"],
  ]);
});

test("a file or folder that can't run is shown as it reads of her by name, and a folder is marked as one", () => {
  const view = wakesPage({ ...FACTS, listing: { ...FACTS.listing, problems: [
    { file: "", name: "", folder: true, problem: "Shore can't look in your workspace: permission denied.", made: { of: "shut", folder: "", why: "permission denied" } },
    { file: "/srv/notes", name: "", folder: true, problem: "Shore can't look in /srv/notes: it isn't there.", made: { of: "shut", folder: "/srv/notes", why: "it isn't there" } },
    { file: "mail.md", name: "mail", problem: "Its `check` can't run, because you don't have the bash tool.", made: { of: "no bash" } },
    { file: "x.md", name: "x", problem: "`every` is missing." },
  ] } });
  expect(view.problems).toEqual([
    { file: "", problem: "Shore can't look in Mira's workspace: permission denied.", folder: true },
    { file: "/srv/notes", problem: "Shore can't look in /srv/notes: it isn't there.", folder: true },
    { file: "mail.md", problem: "Its `check` can't run, because Mira doesn't have the bash tool.", folder: false },
    { file: "x.md", problem: "`every` is missing.", folder: false },
  ]);
});

test("the dot beside Wakes is for what won't right itself: a failing check or wake, or a file or folder that can't run", () => {
  const one = (kept: Kept, more: Partial<PageFacts> = {}): boolean => wakesPage({ ...FACTS, listing: { ...FACTS.listing, schedules: [{ schedule: SCHEDULE, kept }] }, ...more }).attention;
  expect(wakesPage(FACTS).attention).toBe(false);
  expect(one(KEPT)).toBe(false);
  expect(one({ ...KEPT, checkFailing: { since: T0, how: "exited with status 2" } })).toBe(true);
  expect(one({ ...KEPT, wakeFailed: { since: T0, at: T0, error: "overloaded" } })).toBe(true);
  expect(one({ ...KEPT, unread: { why: "x" } })).toBe(false);
  expect(one(KEPT, { around: { ...AROUND, wakesOn: false } })).toBe(false);
  expect(one(KEPT, { around: { ...AROUND, dormant: true } })).toBe(false);
  expect(one(KEPT, { listing: { ...FACTS.listing, schedules: [{ schedule: SCHEDULE, kept: KEPT }], pauses: [{ name: "mail", file: "notes/mail.md" }] } })).toBe(false);
  expect(wakesPage({ ...FACTS, listing: { ...FACTS.listing, problems: [{ file: "x.md", name: "x", problem: "`every` is missing." }] } }).attention).toBe(true);
});

test("what she is told of a stop or a call-off names the wake as she knows it: by its schedule, by its number, or by its thread", () => {
  const words = { texts: new Texts(), user: "User", clock: (instant: number): string => `<${String((instant - T0) / MINUTE)}>`, length: (ms: number): string => `${String(ms / MINUTE)} minutes` };
  const wake = { number: 3, text: "Ask how it went.", thread: "main", from: "main", askedAt: T0, fromWake: false, limitMs: 30 * MINUTE };
  const told = tell(FACTS.listing, [
    { about: "stopped", thread: "ring", at: T0 + 5 * MINUTE, ranMs: 2 * MINUTE },
    { about: "stopped", thread: "ring", schedule: "mail", at: T0 + 6 * MINUTE, ranMs: 3 * MINUTE },
    { about: "stopped", thread: "ring", schedule: "mail", asked: 2, at: T0 + 7 * MINUTE, ranMs: 4 * MINUTE },
    { about: "called off", wake },
    { about: "called off", wake: { ...wake, number: 4, at: T0 + 60 * MINUTE, schedule: "mail", text: "mail" } },
  ], { "*": "on" }, AROUND, words);
  expect(told.lines).toEqual([
    '[User stopped your wake in "ring" at <5>, after 2 minutes. What it had sent was delivered, and it isn\'t picked up again.]',
    '[User stopped the wake of "mail" at <6>, after 3 minutes. What it had sent was delivered, and it isn\'t picked up again.]',
    "[User stopped wake 2, which you asked for, at <7>, after 4 minutes. What it had sent was delivered, and it isn't picked up again.]",
    "[User called off wake 3. It was: Ask how it went.]",
    '[User called off wake 4, which was to start <60>. It was: your schedule "mail", once]',
  ]);
});

test("what she has yet to be told of a stopped or called-off wake outlives a restart, and a kept line that makes no sense is dropped", async () => {
  const dir = join(await mkdtemp(testTmp("shore-told-")), "data", "ada");
  const wake = { number: 3, text: "Ask how it went.", thread: "main", from: "main", askedAt: T0, fromWake: false, limitMs: 30 * MINUTE };
  const first = new AskedWakes(dir, 30 * MINUTE);
  first.tell({ about: "stopped", thread: "ring", at: T0, ranMs: MINUTE });
  first.tell({ about: "stopped", thread: "ring", schedule: "mail", asked: 2, at: T0, ranMs: MINUTE });
  first.tell({ about: "called off", wake });
  const again = new AskedWakes(dir, 30 * MINUTE);
  expect(again.takeNews()).toEqual([
    { about: "stopped", thread: "ring", at: T0, ranMs: MINUTE },
    { about: "stopped", thread: "ring", schedule: "mail", asked: 2, at: T0, ranMs: MINUTE },
    { about: "called off", wake },
  ]);
  expect(new AskedWakes(dir, 30 * MINUTE).takeNews()).toEqual([]);
  writeDocument(join(dir, ASKED_STATE), JSON.stringify({ waiting: [], news: [
    { about: "stopped", thread: "ring", at: T0 },
    { about: "stopped", thread: "ring", ranMs: MINUTE },
    { about: "stopped", at: T0, ranMs: MINUTE },
    { about: "stopped", thread: "ring", at: T0, ranMs: MINUTE, schedule: 7, asked: "2" },
    { about: "called off" },
    { about: "called off", wake: { number: 3 } },
    { about: "made up", wake },
  ] }));
  expect(new AskedWakes(dir, 30 * MINUTE).takeNews()).toEqual([{ about: "stopped", thread: "ring", at: T0, ranMs: MINUTE }]);
});

test("a chore shows what its last check printed, nothing when it stayed quiet, and a schedule that wakes her shows none", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say } = h;
    await put(workspace, "sweep.md", ["every: 1h", "check: echo swept", "wake: false"], "");
    await put(workspace, "hush.md", ["every: 1h", "check: \"true\"", "wake: false"], "");
    await put(workspace, "lamp.md", ["every: 1h", "cooldown: 0s", "check: echo low"], "Trim the lamp.");
    await say("hello");
    const before = await page(h);
    expect(before.schedules.map((each) => [each.name, each.last_printed])).toEqual([["hush", undefined], ["lamp", undefined], ["sweep", undefined]]);
    await fires(runtime, 60);
    const after = await page(h);
    expect(after.schedules.map((each) => [each.name, each.last_printed])).toEqual([["hush", ""], ["lamp", undefined], ["sweep", "swept"]]);
    await put(workspace, "sweep.md", ["every: 1h", "check: echo swept"], "Sweep up.");
    expect((await page(h)).schedules.find((each) => each.name === "sweep")?.last_printed, "once it wakes her, what it printed as a chore isn't shown").toBeUndefined();
  }, named);
});

test("the page lists her schedules with what each does and how it stands, the files that can't run, and the folders Shore looks in", async () => {
  await withCharacter(async (h) => {
    const { workspace, say } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await put(workspace, "notes/sweep.md", ["every: 1h", "check: echo swept", "wake: false"], "");
    await put(workspace, "broken.md", ["every: soon"], "Never mind.");
    await say("hello");
    const view = await page(h);
    expect(view).toEqual({
      character: "ada", home: "main", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: true, running: null,
      schedules: [
        {
          name: "lamp", file: "lamp.md", when: "every 10m, if `echo the lamp is low` prints, with no cooldown", does: 'every 10m, if `echo the lamp is low` prints, with no cooldown, posts in its own scheduled conversation, "lamp"', wakes: true,
          status: [{ text: "next check " }, { at: iso(10) }, { text: ", hasn't woken ada yet" }], state: "next", paused: false, text: "Trim the lamp.", prompt_files: ["lamp.md"],
        },
        {
          name: "sweep", file: "notes/sweep.md", when: "every 1h, runs `echo swept`", does: "every 1h, runs `echo swept`, never wakes ada", wakes: false,
          status: [{ text: "next run " }, { at: iso(60) }], state: "next", paused: false, text: "", prompt_files: [], cant_run: "It never wakes ada, so there is no wake of it to run.",
        },
      ],
      problems: [{ file: "broken.md", problem: "`every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`.", folder: false }],
      asked: [],
      recent: [],
    });
  }, named);
});

test("pausing from the page holds a schedule until it is resumed or until a time, and tells her once", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect(await asked(h, "schedule_pause", { name: "LAMP" })).toEqual({ name: "lamp" });
    let view = await page(h);
    expect([view.schedules[0]?.paused, view.schedules[0]?.paused_until, view.schedules[0]?.state, status(view, "lamp"), view.attention]).toEqual([true, undefined, "paused", "paused by you", false]);
    at(1);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[User paused your schedule "lamp".]', "one"]);

    expect(await asked(h, "schedule_pause", { name: "lamp", until: iso(90) })).toEqual({ name: "lamp", until: iso(90) });
    view = await page(h);
    expect([view.schedules[0]?.paused, view.schedules[0]?.paused_until, view.schedules[0]?.state, status(view, "lamp")]).toEqual([true, iso(90), "paused", "paused by you until <90>"]);
    expect(await refused(h, "schedule_pause", { name: "lamp", until: iso(1) })).toEqual(["invalid_request", "A pause ends at a time still to come"]);
    expect(await refused(h, "schedule_pause", { name: "lamp", until: iso(0) })).toEqual(["invalid_request", "A pause ends at a time still to come"]);
    expect(await refused(h, "schedule_pause", { name: "lamp", until: "soon" })).toEqual(["invalid_request", '"soon" is not a time']);
    expect(await refused(h, "schedule_pause", { name: "lantern" })).toEqual(["not_found", 'ada has no schedule "lantern"']);
    expect((await page(h)).schedules[0]?.paused_until).toBe(iso(90));

    expect(await asked(h, "schedule_resume", { name: "lamp" })).toEqual({ done: true });
    view = await page(h);
    expect([view.schedules[0]?.paused, view.schedules[0]?.state, status(view, "lamp")]).toEqual([false, "next", "next check <10>, hasn't woken ada yet"]);
    expect(await refused(h, "schedule_resume", { name: "lamp" })).toEqual(["not_found", '"lamp" is not paused']);

  }, named);
});

test("a wake she asked for is listed with its number, and calling it off from the page tells her once what it was", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script, runtime } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "--when", "2026-10-30 14:00", "Ask how the interview went.") } };
    await say("hello");
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "--when", "2026-10-30 15:00", "See to the lamp.") } };
    at(1);
    await say("and the lamp");
    const view = await page(h);
    expect(view.asked).toEqual([
      { number: 1, asked_at: iso(0), at: iso(120), sealed: false, thread: "one-offs", from: "main", text: "Ask how the interview went." },
      { number: 2, asked_at: iso(1), at: iso(180), sealed: false, thread: "one-offs", from: "main", text: "See to the lamp." },
    ]);

    expect(await asked(h, "wake_call_off", { number: 1 })).toEqual({ done: true });
    expect((await page(h)).asked.map((each) => each.number)).toEqual([2]);
    expect(await asked(h, "wake_call_off", { number: 2 })).toEqual({ done: true });
    expect((await page(h)).asked).toEqual([]);
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    expect(await refused(h, "wake_call_off", { number: 1 })).toEqual(["not_found", "ada has no wake 1 waiting"]);
    expect(runtime.autonomy.log("ada", 10).filter((each) => each.kind === "wake").map((each) => each.detail)).toEqual(["Wake 1 called off by the user", "Wake 2 called off by the user"]);

    at(2);
    await say("anything?");
    expect(shown(script.replies.at(-1))).toEqual([
      "[User called off wake 1, which was to start Friday 2026-10-30 · 2:00 PM. It was: Ask how the interview went.]\n[User called off wake 2, which was to start Friday 2026-10-30 · 3:00 PM. It was: See to the lamp.]",
      "anything?",
    ]);
    at(3);
    await say("and now?");
    expect(shown(script.replies.at(-1))).toEqual(["and now?"]);
    at(200);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
  }, named);
});

test("Run once now starts one wake of the schedule whether or not it is due, paused or she is dormant, and the wake is told the user started it", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script, runtime, command } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await put(workspace, "notes/sweep.md", ["every: 1h", "check: echo swept", "wake: false"], "");
    await say("hello");
    await command("schedule_pause", { name: "lamp" });
    await command("set_dormant", {});
    at(1);
    expect((await page(h)).schedules.map((each) => [each.name, each.cant_run])).toEqual([["lamp", undefined], ["sweep", "It never wakes ada, so there is no wake of it to run."]]);
    expect(await asked(h, "schedule_run", { name: "Lamp" })).toEqual({ started: "queued" });
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => !resultsIn(request)).map((request) => textOf(request).split("\n").filter((each) => each.startsWith("[Your schedule")))).toEqual([
      ['[Your schedule "lamp" was started by hand at Friday 2026-10-30 · 12:01 PM, from the Scheduled page, and its check printed: the lamp is low]'],
    ]);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain("Trim the lamp.");
    const view = await page(h);
    expect(view.recent.map((wake) => [wake.thread, wake.set_off, wake.ended, wake.sent.length, wake.tool_calls])).toEqual([["lamp", { schedules: ["lamp"], by_hand: true }, "finished", 1, 2]]);
    expect(view.schedules[0]?.paused).toBe(true);
    at(2);
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => !resultsIn(request))).toHaveLength(1);

    expect(await refused(h, "schedule_run", { name: "sweep" })).toEqual(["invalid_request", "It never wakes ada, so there is no wake of it to run."]);
    expect(await refused(h, "schedule_run", { name: "lantern" })).toEqual(["invalid_request", 'ada has no schedule "lantern".']);
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => !resultsIn(request))).toHaveLength(1);
  }, named);
});

test("a schedule the user runs by hand is not counted among her wakes without the user, so running one never makes her dormant, and a wake by the clock still counts", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script, runtime } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect((await page(h)).wakes_left).toBe(3);
    for (const minute of [1, 2, 3, 4]) {
      at(minute);
      expect(await asked(h, "schedule_run", { name: "lamp" })).toEqual({ started: "queued" });
      await runtime.autonomy.runDue();
    }
    expect(script.wakes.filter((request) => !resultsIn(request))).toHaveLength(4);
    let view = await page(h);
    expect([view.dormant, view.wakes_left]).toEqual([false, 3]);
    expect(status(view, "lamp")).toBe("next check <10>, last woke ada <4>");

    at(10);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => !resultsIn(request))).toHaveLength(5);
    view = await page(h);
    expect([view.dormant, view.wakes_left]).toEqual([false, 2]);

    for (const minute of [20, 30]) {
      at(minute);
      await runtime.triggers.tick();
      await runtime.autonomy.runDue();
    }
    view = await page(h);
    expect([view.dormant, view.wakes_left]).toEqual([true, 0]);
  }, named);
});

test("a schedule the page shows before the clock has looked at it keeps the time the page showed, and a run of it by hand straight away is remembered", async () => {
  await withCharacter(async (h) => {
    const { workspace, script, runtime, say } = h;
    await say("hello");
    at(1);
    await put(workspace, "lamp.md", ["every: 6h"], "Trim the lamp.");
    expect(status(await page(h), "lamp")).toBe("next wake <361>, hasn't woken ada yet");
    at(5);
    expect(status(await page(h), "lamp"), "its time does not slide while the page is looked at again").toBe("next wake <361>, hasn't woken ada yet");
    expect(await asked(h, "schedule_run", { name: "lamp" })).toEqual({ started: "queued" });
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => !resultsIn(request))).toHaveLength(1);
    expect(status(await page(h), "lamp")).toBe("next wake <361>, last woke ada <5>");
    at(6);
    await runtime.triggers.tick();
    expect(status(await page(h), "lamp"), "and the clock keeps the time the page showed").toBe("next wake <361>, last woke ada <5>");
  }, named);
});

test("a schedule the page shows while wakes are switched off is not given its time then: its time counts from when they are back on", async () => {
  let settings: AppConfig | undefined;
  await withCharacter(async (h) => {
    const app = settings as AppConfig;
    await h.say("hello");
    await put(h.workspace, "lamp.md", ["every: 6h"], "Trim the lamp.");
    const off = await page(h);
    expect([off.wakes_on, off.schedules.map((each) => [each.name, each.state])]).toEqual([false, [["lamp", "off"]]]);
    at(60);
    app.wakes.enabled = true;
    await h.reload();
    expect(status(await page(h), "lamp")).toBe("next wake <420>, hasn't woken ada yet");
  }, (app) => { named(app); app.wakes.enabled = false; settings = app; });
});

test("a schedule run by hand while its own wake runs gets a wake of its own once that one is over, and another schedule waits its turn in its own scheduled conversation", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script, runtime } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await put(workspace, "oil.md", ["every: 1h"], "Fetch the oil.");
    await say("hello");
    const beat = hold();
    script.beatHeld = beat;
    at(1);
    expect(await asked(h, "schedule_run", { name: "lamp" })).toEqual({ started: "queued" });
    const running = runtime.autonomy.runDue();
    await beat.started.promise;
    expect(await asked(h, "schedule_run", { name: "lamp" })).toEqual({ started: "queued" });
    expect(await asked(h, "schedule_run", { name: "oil" })).toEqual({ started: "queued" });
    beat.release.resolve();
    await running;
    await runtime.autonomy.runDue();
    const openings = script.wakes.map((request) => textOf(request).split("\n").filter((each) => each.startsWith("[Your schedule")).map((each) => each.slice(0, each.indexOf(" was started"))));
    expect(openings.map((each) => each.join(" + "))).toEqual(["lamp", "lamp", "lamp", "lamp", "oil", "oil"].map((name) => `[Your schedule "${name}"`));
    expect((await page(h)).recent.map((wake) => wake.thread ?? "").sort((a, b) => a.localeCompare(b))).toEqual(["lamp", "oil"]);
  }, named);
});

test("the page shows the last forty wakes", async () => {
  await withCharacter(async (h) => {
    await h.say("hello");
    const limits: number[] = [];
    const pastWakes = h.runtime.autonomy.pastWakes.bind(h.runtime.autonomy);
    const spy = spyOn(h.runtime.autonomy, "pastWakes").mockImplementation((character, limit) => { limits.push(limit); return pastWakes(character, limit); });
    try {
      await page(h);
    } finally {
      spy.mockRestore();
    }
    expect(limits).toEqual([40]);
  }, named);
});

test("a stop that comes while a round is under way lets that round finish and starts no other", async () => {
  await withCharacter(async (h) => {
    const { workspace, script, runtime, say } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    const beat = hold();
    script.beatHeld = beat;
    script.beatTool = { name: "read", input: { file_path: "SOUL.md" } };
    at(10);
    await runtime.triggers.tick();
    const running = runtime.autonomy.runDue();
    await beat.started.promise;
    expect(await asked(h, "wake_stop")).toEqual({ done: true });
    const rounds = script.wakes.length;
    beat.release.resolve();
    await running;
    expect(script.wakes).toHaveLength(rounds);
    expect((await page(h)).recent.map((wake) => [wake.ended, wake.tool_calls])).toEqual([["stopped", 2]]);
  }, named);
});

test("Stop ends the running wake where it is: what it had sent is delivered, it is not picked up again, it did not fail, and she is told once", async () => {
  await withCharacter(async (h) => {
    const { workspace, say, script, runtime, thread } = h;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect(await refused(h, "wake_stop")).toEqual(["not_found", "No wake of ada's is running"]);
    const end = hold();
    script.endHeld = end;
    script.cutOff = true;
    at(10);
    await runtime.triggers.tick();
    const running = runtime.autonomy.runDue();
    await end.started.promise;
    let view = await page(h);
    expect(view.running).toEqual({ since: iso(10), stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } });
    expect([view.schedules[0]?.state, status(view, "lamp")]).toEqual(["running", "running since <10>"]);

    const letGo = Promise.withResolvers<void>();
    script.cutLate = letGo;
    at(13);
    expect(await asked(h, "wake_stop")).toEqual({ done: true });
    expect((await page(h)).running?.stopping).toBe(true);
    expect(await asked(h, "wake_stop")).toEqual({ done: true });
    letGo.resolve();
    await running;

    view = await page(h);
    expect(view.running).toBeNull();
    expect(view.recent.map((wake) => [wake.thread, wake.set_off, wake.ended, wake.why, wake.sent])).toEqual([["lamp", { schedules: ["lamp"], by_hand: false }, "stopped", undefined, ["I found the keeper's log."]]]);
    expect([view.schedules[0]?.state, view.attention]).toEqual(["next", false]);
    expect(status(view, "lamp")).not.toContain("failed");
    const log = runtime.autonomy.log("ada", 20).map((each) => [each.kind, each.detail]);
    expect(log).toContainEqual(["wake", 'Wake in "lamp" stopped by User']);
    expect(log.filter(([kind]) => kind === "call_failed")).toEqual([]);
    const feed = stored(await thread("lamp")).map(([, , content]) => content);
    expect(feed.filter((content) => content === "I found the keeper's log.")).toHaveLength(1);
    expect(feed).toContain("[User stopped this wake here. What it had already sent was delivered, and Shore does not pick it up again.]");
    expect(stored(await thread("main")).map(([, , content]) => content)).not.toContain("I found the keeper's log.");

    const before = script.wakes.length;
    at(14);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(before);
    await say("what happened?");
    expect(shown(script.replies.at(-1))[0]).toBe('[User stopped the wake of "lamp" at Friday 2026-10-30 · 12:13 PM, after 3 minutes. What it had sent was delivered, and it isn\'t picked up again.]');
    at(15);
    await say("and now?");
    expect(shown(script.replies.at(-1))).toEqual(["and now?"]);

    script.sends = undefined;
    at(20);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    const next = script.wakes.findLast((request) => !resultsIn(request));
    expect(textOf(next as SidecarRequest)).toContain("[User stopped your last wake here at Friday 2026-10-30 · 12:13 PM, after 1 round, before it had finished. The message it had already written was still sent to User.");
  }, named);
});

test("a stop cuts off the call in flight, and a wake she asked for that is stopped is told by its number and not as failed", async () => {
  await withCharacter(async (h) => {
    const { say, script, runtime } = h;
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "Look at the lamp.") } };
    const beat = hold();
    script.beatHeld = beat;
    script.cutOff = true;
    await say("hello");
    at(1);
    const running = runtime.autonomy.runDue();
    await beat.started.promise;
    expect((await page(h)).running?.set_off).toEqual({ schedules: [], asked: 1, asked_from: "main", by_hand: false });
    at(5);
    expect(await asked(h, "wake_stop")).toEqual({ done: true });
    await running;
    const view = await page(h);
    expect(view.recent.map((wake) => [wake.ended, wake.why, wake.tool_calls, wake.sent])).toEqual([["stopped", undefined, 0, []]]);
    expect(runtime.autonomy.log("ada", 20).filter((each) => each.kind === "call_failed")).toEqual([]);
    at(6);
    await say("what happened?");
    expect(shown(script.replies.at(-1))[0]).toBe("[User stopped wake 1, which you asked for, at Friday 2026-10-30 · 12:05 PM, after 4 minutes. What it had sent was delivered, and it isn't picked up again.]");
  }, named);
});
