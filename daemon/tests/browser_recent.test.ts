import { expect, test } from "bun:test";

import type { ThreadView } from "../src/protocol/operations.ts";

type Recent = typeof import("../src/browser/app/recent.ts");
let copies = 0;
async function fresh(): Promise<Recent> {
  copies += 1;
  return await import(`../src/browser/app/recent.ts?copy=${String(copies)}`) as Recent;
}

const thread = (id: string, overrides: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: "2026-11-01T00:00:00Z", current: false, ...overrides });

test("the visit before this one is the last other thread opened, on any character, and staying put changes nothing", async () => {
  const { noteVisit, previousVisit } = await fresh();
  expect(previousVisit("ada", "main")).toBeUndefined();
  noteVisit("ada", "main");
  expect(previousVisit("ada", "main"), "the open thread is no visit before itself").toBeUndefined();
  expect(previousVisit("ada", "side")).toEqual({ character: "ada", thread: "main" });
  expect(previousVisit("bo", "main")).toEqual({ character: "ada", thread: "main" });
  noteVisit("ada", "side");
  expect(previousVisit("ada", "side")).toEqual({ character: "ada", thread: "main" });
  noteVisit("ada", "side");
  expect(previousVisit("ada", "side"), "seeing the same thread again is no new visit").toEqual({ character: "ada", thread: "main" });
  noteVisit("bo", "side");
  expect([previousVisit("bo", "side"), previousVisit("ada", "elsewhere"), previousVisit(null, null)]).toEqual([
    { character: "ada", thread: "side" }, { character: "bo", thread: "side" }, { character: "bo", thread: "side" },
  ]);
});

test("the switcher lists every character's threads, the visit before first, then newest first, never the open one or an archived one", async () => {
  const { switcherThreads } = await fresh();
  const ada = [
    thread("shelved", { archived: "2026-11-10T00:00:00Z", last_active: "2026-11-19T00:00:00Z" }),
    thread("open", { last_active: "2026-11-20T00:00:00Z" }),
    thread("old", { last_active: "2026-11-02T00:00:00Z" }),
    thread("new", { last_active: "2026-11-09T00:00:00Z" }),
    thread("never"),
    thread("dusty", { archived: "2026-11-10T00:00:00Z", last_active: "2026-11-01T12:00:00Z" }),
  ];
  const bo = [thread("open", { last_active: "2026-11-05T00:00:00Z" }), thread("rowing", { archived: "2026-11-11T00:00:00Z" })];
  const groups = [{ character: "ada", threads: ada }, { character: "bo", threads: bo }];
  const here = { character: "ada", thread: "open" };
  const ids = (from: ReturnType<typeof switcherThreads>) => from.map((each) => `${each.character}/${each.thread.id}`);
  const newest = ["ada/new", "bo/open", "ada/old", "ada/never"];
  expect(ids(switcherThreads(groups, here, undefined))).toEqual(newest);
  expect(ids(switcherThreads([...groups].reverse().map((group) => ({ ...group, threads: [...group.threads].reverse() })), here, undefined))).toEqual(newest);
  expect(ids(switcherThreads(groups, here, { character: "ada", thread: "old" }))).toEqual(["ada/old", "ada/new", "bo/open", "ada/never"]);
  expect(ids(switcherThreads(groups, here, { character: "bo", thread: "rowing" })), "not even the visit before").toEqual(newest);
  expect(ids(switcherThreads(groups, here, { character: "bo", thread: "old" })), "a visit names its character as well as its thread").toEqual(newest);
  expect(ids(switcherThreads(groups, here, { character: "ada", thread: "gone" }))).toEqual(newest);
  expect(ids(switcherThreads(groups, { character: null, thread: null }, { character: "ada", thread: "open" })).slice(0, 2)).toEqual(["ada/open", "ada/new"]);
});

test("the recent threads are the first few of those, without the quiet wakes, but with the one just visited", async () => {
  const { recentThreads } = await fresh();
  const threads = [["ada", "a", true], ["ada", "b", false], ["bo", "a", true], ["bo", "c", false], ["bo", "d", false]] as const;
  const listed = threads.map(([character, id, quiet]) => ({ character, thread: thread(id, quiet ? { quiet } : {}) }));
  const ids = (previous: Parameters<typeof recentThreads>[1], most: number) => recentThreads(listed, previous, most).map((each) => `${each.character}/${each.thread.id}`);
  expect([ids(undefined, 9), ids(undefined, 2), ids({ character: "bo", thread: "a" }, 9), ids({ character: "bo", thread: "b" }, 2)]).toEqual([
    ["ada/b", "bo/c", "bo/d"], ["ada/b", "bo/c"], ["ada/b", "bo/a", "bo/c", "bo/d"], ["ada/b", "bo/c"],
  ]);
});
