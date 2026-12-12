import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { FEED_PAGE, runsIn, scheduledFeed, type FeedSource } from "../src/autonomy/scheduled_feed.ts";
import { scheduledFeedPage } from "../src/commands/wakes.ts";
import { markThreadRead, type ThreadRecord } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import type { ScheduledFeed } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { restoreTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { fires, withCharacter, type Harness } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

async function feed(h: Pick<Harness, "command">, args: Record<string, unknown> = {}): Promise<ScheduledFeed> {
  const answer: ServerMessage = await h.command("scheduled_feed", args);
  if (answer.type !== "command_output") throw new Error(JSON.stringify(answer));
  return answer.data as ScheduledFeed;
}

const said = (page: ScheduledFeed): string[] => page.runs.map((run) => `${run.thread}: ${run.sent.map((message) => message.content).join(" + ")}`);

test("the feed lists the runs of every scheduled conversation newest first, each with what set it off, its working folded apart and what it sent, and pages back from the last run shown", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, command } = h;
    await writeFile(join(workspace, "lamp.md"), "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n---\nTrim the lamp.\n");
    await writeFile(join(workspace, "oil.md"), "---\nscheduled:\n  every: 15m\n  cooldown: 0s\n---\nFetch the oil.\n");
    await say("hello");
    expect(await feed(h)).toEqual({ runs: [], more: false });
    script.sends = "One.";
    await fires(runtime, 10);
    script.sends = "Two.";
    await fires(runtime, 15);
    script.sends = "Three.";
    await fires(runtime, 20);

    const page = await feed(h);
    expect([said(page), page.more]).toEqual([["lamp: Three.", "oil: Two.", "lamp: One."], false]);
    const [latest] = page.runs;
    expect(latest?.opener.content).toContain("Trim the lamp.");
    expect([latest?.opener.role, latest?.opener.origin]).toEqual(["user", "autonomous"]);
    expect(latest?.working.map((message) => [message.role, message.content_blocks.some((block) => block.type === "tool_use")])).toEqual([["assistant", true]]);
    expect(latest?.sent.map((message) => [message.role, message.origin])).toEqual([["assistant", "autonomous"]]);
    expect(page.runs.map((run) => run.unread)).toEqual([true, true, true]);

    const lamp = await feed(h, { thread: "lamp" });
    expect([said(lamp), lamp.more], "asked for one conversation, only its runs").toEqual([["lamp: Three.", "lamp: One."], false]);
    const newest = await feed(h, { thread: "lamp", count: 1 });
    expect([said(newest), newest.more]).toEqual([["lamp: Three."], true]);
    expect(said(await feed(h, { thread: "lamp", before: newest.runs[0]?.opener.msg_id })), "and it pages back within it").toEqual(["lamp: One."]);
    expect(said(await feed(h, { thread: "main" })), "a chat thread has no runs").toEqual([]);

    const first = await feed(h, { count: 2 });
    expect([said(first), first.more]).toEqual([["lamp: Three.", "oil: Two."], true]);
    const rest = await feed(h, { before: first.runs.at(-1)?.opener.msg_id, count: 2 });
    expect([said(rest), rest.more]).toEqual([["lamp: One."], false]);

    markThreadRead(h.data, "ada", "lamp", Date.parse(page.runs[0]?.sent[0]?.timestamp ?? ""));
    expect((await feed(h)).runs.map((run) => `${run.thread} ${String(run.unread)}`)).toEqual(["lamp false", "oil true", "lamp false"]);
    await command("archive_thread", { name: "oil" });
    expect(said(await feed(h))).toEqual(["lamp: Three.", "lamp: One."]);
  });
});

const message = (msg_id: string, role: Message["role"], origin: Message["origin"], timestamp: string): Message =>
  ({ msg_id, role, content: msg_id, timestamp, images: [], content_blocks: [], ...(origin === undefined ? {} : { origin }) });

test("a scheduled conversation's runs start at each wake's opening: what comes before the first is left out, everything it didn't send is its working, and a run is unread when something it sent is", () => {
  const messages = [
    message("stray", "assistant", "autonomous", "2026-12-01T09:00:00Z"),
    message("open-1", "user", "autonomous", "2026-12-01T10:00:00Z"),
    message("think-1", "assistant", undefined, "2026-12-01T10:00:01Z"),
    message("note-1", "system", "autonomous", "2026-12-01T10:00:02Z"),
    message("sent-1", "assistant", "autonomous", "2026-12-01T10:00:03Z"),
    message("open-2", "user", "autonomous", "2026-12-01T11:00:00Z"),
    message("sent-2a", "assistant", "autonomous", "2026-12-01T11:00:01Z"),
    message("sent-2b", "assistant", "autonomous", "2026-12-01T11:00:02Z"),
  ];
  const ids = (runs: ReturnType<typeof runsIn>) => runs.map((run) => [run.at, run.opener.msg_id, run.working.map((each) => each.msg_id), run.sent.map((each) => each.msg_id), run.unread]);
  expect(ids(runsIn("lamp", messages, undefined))).toEqual([
    ["2026-12-01T10:00:00Z", "open-1", ["think-1", "note-1"], ["sent-1"], false],
    ["2026-12-01T11:00:00Z", "open-2", [], ["sent-2a", "sent-2b"], false],
  ]);
  expect(ids(runsIn("lamp", messages, 4)).map((run) => run[4])).toEqual([true, true]);
  expect(ids(runsIn("lamp", messages, 5)).map((run) => run[4])).toEqual([false, true]);
  expect(ids(runsIn("lamp", messages, 7)).map((run) => run[4])).toEqual([false, true]);
  expect(ids(runsIn("lamp", messages, 8)).map((run) => run[4])).toEqual([false, false]);
});

test("runs at the same moment are kept in order by their conversation's name and, within one, newest first, so a page boundary between them loses none", async () => {
  const at = "2026-12-01T10:00:00Z";
  const threads: Record<string, Message[]> = {
    oil: [message("oil-1", "user", "autonomous", at), message("oil-2", "user", "autonomous", at)],
    lamp: [message("lamp-1", "user", "autonomous", at)],
    gone: [message("gone-1", "user", "autonomous", at)],
    chat: [message("chat-1", "user", "autonomous", at)],
  };
  const records: ThreadRecord[] = [
    { id: "oil", created_at: at, compaction: false, feed: true },
    { id: "lamp", created_at: at, compaction: false, feed: true },
    { id: "gone", created_at: at, compaction: false, feed: true, archived: at },
    { id: "chat", created_at: at, compaction: true },
  ];
  const source: FeedSource = { threads: () => records, messages: async (_, thread) => await Promise.resolve(threads[thread] ?? []), firstUnread: () => undefined };
  const order = async (before?: string, count = 10) => (await scheduledFeed(source, "ada", before, count)).runs.map((run) => run.opener.msg_id);
  expect(await order()).toEqual(["lamp-1", "oil-2", "oil-1"]);
  expect(await order(undefined, 2)).toEqual(["lamp-1", "oil-2"]);
  expect(await order("oil-2", 2)).toEqual(["oil-1"]);
  expect(await order("lamp-1", 1)).toEqual(["oil-2"]);
  expect([(await scheduledFeed(source, "ada", undefined, 3)).more, (await scheduledFeed(source, "ada", undefined, 2)).more], "a page that holds the last run says there are no more").toEqual([false, true]);
});

test("a page holds twenty runs unless asked for another count, a picture a run sent comes with its data while the record keeps none, and without a character registry there is no feed", async () => {
  const folder = mkdtempSync(testTmp("shore-feed-picture-"));
  const picture = join(folder, "flame.png");
  writeFileSync(picture, Buffer.from("89504e470d0a1a0a", "hex"));
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
  const sent: Message = { ...message("sent-0", "assistant", "autonomous", at(0)), images: [{ path: picture }] };
  const messages = [...Array.from({ length: 21 }, (_, minute) => message(`open-${String(minute)}`, "user", "autonomous", at(minute))), sent];
  const source: FeedSource = { threads: () => [{ id: "lamp", created_at: at(0), compaction: false, feed: true }], messages: async () => await Promise.resolve(messages), firstUnread: () => undefined };
  const page = await scheduledFeedPage(source, "ada", {});
  expect([FEED_PAGE, page.runs.length, page.more, (await scheduledFeedPage(source, "ada", { count: 21 })).more]).toEqual([20, 20, true, false]);
  expect([page.runs[0]?.sent[0]?.images[0]?.data, sent.images[0]?.data]).toEqual([Buffer.from("89504e470d0a1a0a", "hex").toString("base64"), undefined]);
  expect(await outcomeOf(scheduledFeedPage(undefined, "ada", {}))).toThrow("the scheduled feed needs a character registry, and this one has none");
});
