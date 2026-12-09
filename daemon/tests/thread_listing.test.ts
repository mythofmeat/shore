import { expect, test } from "bun:test";

import { listThreads, type ThreadRegistry } from "../src/commands/threads.ts";
import type { ThreadRecord, ThreadsIndex } from "../src/engine/threads.ts";

const record = (id: string): ThreadRecord => ({ id, created_at: "2026-11-24T00:00:00Z", compaction: id === "story" });
const RECORDS = [record("story"), record("side"), record("notes")];

function registry(index?: Partial<ThreadsIndex>): ThreadRegistry {
  const known: ThreadsIndex | undefined = index === undefined ? undefined : { version: 1, home: "story", threads: RECORDS, ...index };
  return {
    listThreads: () => RECORDS,
    homeThread: () => "side",
    ...(known === undefined ? {} : { threads: () => known }),
  } as unknown as ThreadRegistry;
}

const listed = (from: ThreadRegistry, current = "notes"): ReturnType<typeof listThreads> => listThreads({ registry: from, character: "ada", current });
const shape = (listing: ReturnType<typeof listThreads>) => ({ ...listing, threads: listing.threads.map((thread) => [thread.id, thread.home, thread.current]) });

test("without a saved thread index the registry names home, and home leads the threads", () => {
  expect(shape(listed(registry()))).toEqual({
    character: "ada", home: "side", current: "notes",
    threads: [["side", true, false], ["story", false, false], ["notes", false, true]],
  });
});

test("home leads, then the favorites in the order they were made favorites, then the others by last message, then the archived ones latest first", () => {
  const records = [
    { ...record("old"), created_at: "2026-10-01T00:00:00Z" },
    { ...record("busy"), created_at: "2026-09-01T00:00:00Z" },
    { ...record("later-star"), favorite: "2026-11-25T00:00:00Z", tags: ["work"] },
    { ...record("first-star"), favorite: "2026-11-20T00:00:00Z" },
    record("story"),
    { ...record("gone"), archived: "2026-11-02T00:00:00Z" },
    { ...record("long-gone"), archived: "2026-11-01T00:00:00Z" },
  ];
  const activity = new Map([["busy", { turns: 1, user_turns: 1, unread: 0, last_active: "2026-11-25T00:00:00Z" }]]);
  const listing = listThreads({ registry: registry({ threads: records }), character: "ada", current: "story", activity });
  expect(listing.threads.map((thread) => thread.id)).toEqual(["story", "first-star", "later-star", "busy", "old", "gone", "long-gone"]);
  expect(listing.threads[2]).toMatchObject({ favorite: "2026-11-25T00:00:00Z", tags: ["work"] });
  expect(Object.keys(listing)).toEqual(["character", "threads", "home", "current"]);
});

test("each thread carries its activity: turns and unread wherever activity was read, a thread missing from it at none, its last message when it has one, and the warm thread says so", () => {
  const activity = new Map([
    ["story", { turns: 3, user_turns: 2, unread: 1, last_active: "2026-11-25T00:00:00Z" }],
    ["side", { turns: 0, user_turns: 0, unread: 0 }],
  ]);
  const listing = listThreads({ registry: registry({}), character: "ada", current: "story", activity, warm: "side" });
  expect(listing.threads.map(({ id, turns, unread, last_active, warm }) => ({ id, turns, unread, last_active, warm }))).toEqual([
    { id: "story", turns: 3, unread: 1, last_active: "2026-11-25T00:00:00Z", warm: undefined },
    { id: "side", turns: 0, unread: 0, last_active: undefined, warm: true },
    { id: "notes", turns: 0, unread: 0, last_active: undefined, warm: undefined },
  ]);
  expect(Object.keys(listing.threads[1] ?? {})).not.toContain("last_active");
  expect(listed(registry({})).threads.map((thread) => [thread.turns, thread.unread]), "without activity there are no counts").toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]]);
});

test("a current thread that no longer exists is shown as home", () => {
  expect(listed(registry({}), "gone").current).toBe("story");
  expect(listed(registry(), "gone").current).toBe("side");
});
