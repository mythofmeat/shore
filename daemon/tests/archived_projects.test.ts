import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { archiveKey } from "../src/config/dirs.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { changeProjects, readProjects, withNewProject, withProjectEdit } from "../src/engine/projects.ts";
import { markThreadRead, threadActivityNow, type ThreadRecord } from "../src/engine/threads.ts";
import { historyIndexPath, withHistoryIndexLock } from "../src/memory/history_index.ts";
import type { ProjectEdited, ThreadListing } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { T0, at, hold, withCharacter } from "./support/character_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const minute = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

function dataOf<T>(message: ServerMessage): T {
  if (message.type !== "command_output") throw new Error(`no data in ${JSON.stringify(message)}`);
  return message.data as T;
}

function shelved(runtime: ShoreRuntime): [id: string, archived: string | null][] {
  return runtime.registry.listThreads("ada").map((thread) => [thread.id, thread.archived ?? null]);
}

function segments(data: string, thread: string): [label: string | null, said: string[]][] {
  const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
  const key = archiveKey("ada", thread);
  try {
    return store.entries(key).map((entry) => [entry.label ?? null, store.readSegment(key, entry.idx).map((message) => message.content)]);
  } finally {
    store.close();
  }
}

function wrote(data: string, thread: string, text: string): void {
  writeConversation(conversationOf(data, "ada", thread), `${JSON.stringify({ msg_id: crypto.randomUUID(), role: "assistant", timestamp: minute(0), content_blocks: [{ type: "text", text }], images: [], alternatives: [] })}\n`);
}

describe("archiving a project", () => {
  test("archives every live thread in it, dated as the project is and kept under its own name, and leaves the rest alone", async () => {
    await withCharacter(async ({ runtime, data, say, command, script, events }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden", label: "Broad beans" });
      await runtime.registry.createThread("ada", "pond", { project: "garden" });
      await runtime.registry.createThread("ada", "empty", { project: "garden" });
      await runtime.registry.createThread("ada", "shed", { project: "garden" });
      await runtime.registry.createThread("ada", "side");
      await say("the beans are up", "beans");
      await say("there are frogs", "pond");
      at(5);
      await command("archive_thread", { name: "shed" });
      at(9);
      const called = script.calls.length;
      events.length = 0;

      const edited = dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: true }));

      expect([edited.projects[0]?.archived, edited.threads]).toEqual([minute(9), ["beans", "pond", "empty"]]);
      expect(shelved(runtime)).toEqual([["main", null], ["beans", minute(9)], ["pond", minute(9)], ["empty", minute(9)], ["shed", minute(5)], ["side", null]]);
      expect([segments(data, "beans"), segments(data, "pond"), segments(data, "empty")]).toEqual([
        [["Broad beans", ["the beans are up", "reply to: the beans are up"]]],
        [["pond", ["there are frogs", "reply to: there are frogs"]]],
        [],
      ]);
      expect(script.calls.length, "no model is asked to name what it put away").toBe(called);
      expect(events.filter((event) => event.type === "projects_changed" || event.type === "threads_changed").map((event) => event.type)).toEqual(["projects_changed", "threads_changed"]);
    });
  });

  test("and unarchiving it brings back the threads that went with it, with what was said in them, with nothing unread; one archived on its own stays archived", async () => {
    await withCharacter(async ({ runtime, data, say, thread, command }) => {
      await command("create_project", { name: "Garden" });
      for (const id of ["beans", "pond", "shed"]) await runtime.registry.createThread("ada", id, { project: "garden" });
      await runtime.registry.createThread("ada", "watering", { project: "garden", wake: { reminder: 1, note: "Water the beds.", at: minute(0) } });
      await say("the beans are up", "beans");
      wrote(data, "pond", "The frogs are back.");
      markThreadRead(data, "ada", "pond", Date.parse(minute(0)) - 1);
      expect(threadActivityNow(data, "ada", "pond")).toMatchObject({ unread: 1 });
      at(5);
      await command("archive_thread", { name: "shed" });
      await command("thread_pin", { name: "beans", pinned: true });
      at(9);
      await command("edit_project", { id: "garden", archived: true });
      expect(await thread("beans")).toEqual([]);

      at(20);
      const edited = dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false }));

      expect([edited.projects[0]?.archived, edited.threads]).toEqual([undefined, ["beans", "pond", "watering"]]);
      expect(shelved(runtime)).toEqual([["main", null], ["beans", null], ["pond", null], ["shed", minute(5)], ["watering", null]]);
      expect(runtime.registry.listThreads("ada").filter((each) => each.pinned !== undefined || each.quiet === true).map((each) => [each.id, each.pinned, each.quiet]), "a pin stays, and a wake that wrote nothing stays out of the way").toEqual([["beans", minute(5), undefined], ["watering", undefined, true]]);
      expect((await thread("beans")).map((message) => message.content)).toEqual(["the beans are up", "reply to: the beans are up"]);
      expect([segments(data, "beans"), segments(data, "pond")], "nothing is left twice").toEqual([[], []]);
      expect(threadActivityNow(data, "ada", "pond")).toEqual({ turns: 0, user_turns: 0, unread: 0, last_active: minute(0) });

      await say("and the peas", "beans");
      expect((await thread("beans")).map((message) => message.content)).toEqual(["the beans are up", "reply to: the beans are up", "and the peas", "reply to: and the peas"]);
    });
  });

  test("twice brings back only what went with it the last time", async () => {
    await withCharacter(async ({ runtime, command }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      at(1);
      await command("edit_project", { id: "garden", archived: true });
      at(2);
      await command("edit_project", { id: "garden", archived: false });
      at(3);
      await command("archive_thread", { name: "beans" });
      await runtime.registry.createThread("ada", "pond", { project: "garden" });
      at(4);
      await command("edit_project", { id: "garden", archived: true });
      const edited = dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false }));
      expect([edited.threads, shelved(runtime)]).toEqual([["pond"], [["main", null], ["beans", minute(3)], ["pond", null]]]);
    });
  });

  test("stops a reply being written in one of its threads", async () => {
    await withCharacter(async ({ runtime, command, say, script, data }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      const held = hold();
      script.held = held;
      script.cutOff = true;
      let stopped = false;
      const replying = say("the beans are up", "beans").catch((error: unknown) => error).finally(() => { stopped = true; });
      await held.started.promise;
      const archiving = command("edit_project", { id: "garden", archived: true });
      try {
        await until(() => stopped, "the reply being stopped", 2_000);
      } finally {
        held.release.resolve();
      }
      await replying;
      expect(dataOf<ProjectEdited>(await archiving).threads).toEqual(["beans"]);
      expect(segments(data, "beans").flatMap(([, said]) => said)).toEqual(["the beans are up"]);
    });
  });

  test("takes a thread along that is being made in it just then", async () => {
    await withCharacter(async ({ runtime, command }) => {
      await command("create_project", { name: "Garden" });
      const making = outcomeOf(runtime.registry.createThread("ada", "beans", { project: "garden" }));
      await command("edit_project", { id: "garden", archived: true });
      await making;
      expect(runtime.registry.listThreads("ada").filter((thread) => thread.archived === undefined).map((thread) => thread.id)).toEqual(["main"]);
    });
  });

  test("waits with its threads until the search index is free, and so does unarchiving it", async () => {
    await withCharacter(async ({ runtime, command }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      for (const archived of [true, false]) {
        const before = shelved(runtime);
        const free = Promise.withResolvers<void>();
        const building = withHistoryIndexLock(historyIndexPath(runtime.config.dirs.cache, "ada"), () => free.promise);
        const editing = command("edit_project", { id: "garden", archived });
        await Bun.sleep(60);
        expect([archived, shelved(runtime)]).toEqual([archived, before]);
        free.resolve();
        await building;
        expect(dataOf<ProjectEdited>(await editing).threads).toEqual(["beans"]);
      }
    });
  });

  test("brings a thread back empty when what was said in it has been kept from the character since, and never takes the place of words that are there", async () => {
    await withCharacter(async ({ runtime, data, command, say, thread }) => {
      await command("create_project", { name: "Garden" });
      for (const id of ["beans", "pond"]) {
        await runtime.registry.createThread("ada", id, { project: "garden" });
        await say("there are frogs", id);
      }
      await command("edit_project", { id: "garden", archived: true });
      await command("segments", { action: "exclude", index: 0, thread: "beans" });
      wrote(data, "pond", "A late word.");
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false })).threads).toEqual(["beans", "pond"]);
      expect([(await thread("beans")).map((message) => message.content), (await thread("pond")).map((message) => message.content)]).toEqual([[], ["A late word."]]);
      const said = ["there are frogs", "reply to: there are frogs"];
      expect([segments(data, "beans"), segments(data, "pond")]).toEqual([[["beans", said]], [["pond", said]]]);
    });
  });

  test("is refused when every thread the character has is in it, and nothing is archived", async () => {
    await withCharacter(async ({ runtime, command }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      await runtime.registry.setThreadProject("ada", "main", "garden");
      expect(await command("edit_project", { id: "garden", archived: true })).toMatchObject({ type: "error", code: "invalid_request", message: 'Every thread ada has is in "Garden", so it can\'t be archived. Start another thread first.' });
      expect([dataOf<{ projects: { archived?: string }[] }>(await command("list_projects", {})).projects[0]?.archived, shelved(runtime)]).toEqual([undefined, [["main", null], ["beans", null]]]);
    });
  });

  test("with no threads in it says nothing about threads", async () => {
    await withCharacter(async ({ command, events }) => {
      await command("create_project", { name: "Garden" });
      events.length = 0;
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: true }))).not.toHaveProperty("threads");
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false }))).not.toHaveProperty("threads");
      expect(events.map((event) => event.type)).toEqual(["projects_changed", "projects_changed"]);
    });
  });
});

describe("archiving some of a project's threads together", () => {
  test("puts them away at one time under one change, and they stay archived when their project is archived and brought back", async () => {
    await withCharacter(async ({ runtime, data, say, command, events }) => {
      await command("create_project", { name: "Garden" });
      for (const id of ["beans", "pond", "shed"]) await runtime.registry.createThread("ada", id, { project: "garden" });
      await say("the beans are up", "beans");
      at(5);
      events.length = 0;
      const listing = dataOf<ThreadListing>(await command("archive_thread", { name: ["beans", "pond"] }));
      expect(new Map(listing.threads.map((each) => [each.id, each.archived]))).toEqual(new Map([["main", undefined], ["beans", minute(5)], ["pond", minute(5)], ["shed", undefined]]));
      expect([segments(data, "beans").map(([, said]) => said), events.map((event) => event.type).filter((type) => type.endsWith("s_changed"))]).toEqual([[["the beans are up", "reply to: the beans are up"]], ["threads_changed"]]);
      at(9);
      await command("edit_project", { id: "garden", archived: true });
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false })).threads).toEqual(["shed"]);
      expect(shelved(runtime)).toEqual([["main", null], ["beans", minute(5)], ["pond", minute(5)], ["shed", null]]);
    });
  });
});

describe("a thread of an archived project", () => {
  test("brings its project back when it is unarchived, and the project's other threads stay archived", async () => {
    await withCharacter(async ({ runtime, command, thread, say, events }) => {
      await command("create_project", { name: "Garden" });
      for (const id of ["beans", "pond"]) await runtime.registry.createThread("ada", id, { project: "garden" });
      await say("the beans are up", "beans");
      at(3);
      await command("edit_project", { id: "garden", archived: true });
      events.length = 0;

      const listing = dataOf<ThreadListing>(await command("unarchive_thread", { name: "beans" }));

      expect(listing.threads.find((each) => each.id === "beans")).toMatchObject({ project: "garden", turns: 1 });
      expect(shelved(runtime)).toEqual([["main", null], ["beans", null], ["pond", minute(3)]]);
      expect(dataOf<{ projects: { archived?: string }[] }>(await command("list_projects", {})).projects[0]).not.toHaveProperty("archived");
      expect((await thread("beans")).map((message) => message.content)).toEqual(["the beans are up", "reply to: the beans are up"]);
      expect(events.map((event) => event.type).filter((type) => type.endsWith("s_changed"))).toEqual(["projects_changed", "threads_changed"]);
    });
  });

  test("that is a wake which wrote nothing is listed with the threads to open once it is unarchived on its own", async () => {
    await withCharacter(async ({ runtime, command }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "watering", { project: "garden", wake: { reminder: 1, note: "Water the beds.", at: minute(0) } });
      const quiet = () => runtime.registry.listThreads("ada").find((each) => each.id === "watering")?.quiet;
      expect(quiet()).toBe(true);
      await command("edit_project", { id: "garden", archived: true });
      expect(quiet()).toBe(true);
      await command("unarchive_thread", { name: "watering" });
      expect([shelved(runtime), quiet()]).toEqual([[["main", null], ["watering", null]], undefined]);
    });
  });

  test("whose project is open again leaves the project as it is when it is unarchived", async () => {
    await withCharacter(async ({ runtime, data, command, events }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      await command("archive_thread", { name: "beans" });
      const before = readProjects(data, "ada");
      events.length = 0;
      await command("unarchive_thread", { name: "beans" });
      expect([shelved(runtime), events.map((event) => event.type).filter((type) => type.endsWith("s_changed")), readProjects(data, "ada")]).toEqual([[["main", null], ["beans", null]], ["threads_changed"], before]);
    });
  });

  test("that isn't archived itself doesn't bring the project back when it is asked to be unarchived", async () => {
    await withCharacter(async ({ command, data }) => {
      await command("create_project", { name: "Garden" });
      await command("thread_project", { name: "main", project: "garden" });
      await changeProjects(data, "ada", (index) => ({ index: withProjectEdit(index, "garden", { archived: true }, "user", minute(1)).index, value: undefined }));
      expect(await command("unarchive_thread", { name: "main" })).toMatchObject({ type: "error", message: 'thread "main" for ada isn\'t archived' });
      expect(dataOf<{ projects: { archived?: string }[] }>(await command("list_projects", {})).projects[0]?.archived).toBe(minute(1));
    });
  });

  test("can't be made, moved there or unarchived while the project is archived, and a fork of one is in no project", async () => {
    await withCharacter(async ({ runtime, say, command }) => {
      await command("create_project", { name: "Garden" });
      await runtime.registry.createThread("ada", "beans", { project: "garden" });
      await say("the beans are up", "beans");
      await command("edit_project", { id: "garden", archived: true });
      const refused = async (run: Promise<unknown>) => String(await rejectionOf(run));
      expect([
        await refused(runtime.registry.createThread("ada", "peas", { project: "garden" })),
        await refused(runtime.registry.setThreadProject("ada", "main", "garden")),
        await refused(runtime.registry.unarchiveThread("ada", "beans")),
      ]).toEqual(["peas", "main", "beans"].map((id) => `ThreadError: project "garden" for ada is archived, so it can't hold thread "${id}"; unarchive it first`));
      expect(runtime.registry.listThreads("ada").map((thread) => thread.id)).toEqual(["main", "beans"]);

      await command("fork_thread", { name: "again", from: "beans" });
      const fork = runtime.registry.listThreads("ada").find((thread) => thread.id === "again");
      expect([fork?.forked_from?.source, fork?.project]).toEqual(["beans", undefined]);
    });
  });
});

describe("threads left live in an archived project", () => {
  async function left(threads: readonly Pick<ThreadRecord, "id" | "project">[], archived: readonly string[]): Promise<string> {
    const root = await mkdtemp(testTmp("shore-left-"));
    at(0);
    await withCharacter(async ({ runtime, data, say }) => {
      await changeProjects(data, "ada", (index) => {
        const garden = withNewProject(index, { name: "Garden", by: "user" }, minute(0)).index;
        return { index: withNewProject(garden, { name: "Kitchen", by: "user" }, minute(0)).index, value: undefined };
      });
      for (const { id, project } of threads) {
        if (id === "main") await runtime.registry.setThreadProject("ada", id, project);
        else await runtime.registry.createThread("ada", id, project === undefined ? {} : { project });
      }
      if (threads.some((thread) => thread.id === "beans")) await say("the beans are up", "beans");
      for (const project of archived) await changeProjects(data, "ada", (index) => ({ index: withProjectEdit(index, project, { archived: true }, "user", minute(2)).index, value: undefined }));
    }, undefined, root);
    return root;
  }

  test("are archived when the daemon starts, dated as their project is, so they come back with it", async () => {
    const root = await left([{ id: "beans", project: "garden" }, { id: "soup", project: "kitchen" }], ["garden"]);
    at(60);
    await withCharacter(async ({ runtime, command, thread }) => {
      expect(shelved(runtime)).toEqual([["main", null], ["beans", minute(2)], ["soup", null]]);
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "garden", archived: false })).threads).toEqual(["beans"]);
      expect((await thread("beans")).map((message) => message.content)).toEqual(["the beans are up", "reply to: the beans are up"]);
    }, undefined, root);
  });

  test("keep one when the character would be left with none, and another project archived later takes only its own along", async () => {
    const root = await left([{ id: "main", project: "garden" }, { id: "soup", project: "kitchen" }], ["garden", "kitchen"]);
    at(60);
    await withCharacter(async ({ runtime, command }) => {
      expect(shelved(runtime)).toEqual([["main", minute(2)], ["soup", null]]);
      await command("create_project", { name: "Pond" });
      await runtime.registry.createThread("ada", "frogs", { project: "pond" });
      expect(dataOf<ProjectEdited>(await command("edit_project", { id: "pond", archived: true })).threads).toEqual(["frogs"]);
      expect(shelved(runtime)).toEqual([["main", minute(2)], ["soup", null], ["frogs", minute(60)]]);
    }, undefined, root);
  });
});
