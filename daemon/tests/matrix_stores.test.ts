import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { EventMap, type MappedEvent } from "../src/connections/matrix/event_map.ts";
import { ViewPrefs } from "../src/connections/matrix/prefs.ts";
import { RoomBindings } from "../src/connections/matrix/rooms.ts";
import { jsonSidecar } from "../src/connections/matrix/store.ts";
import { shoreLog } from "../src/log.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  mock.restore();
  setSystemTime();
});

function dataDir(): string {
  return testTmp(`matrix-${crypto.randomUUID()}`);
}

function warnings(): string[] {
  const said: string[] = [];
  spyOn(shoreLog, "warn").mockImplementation((message: unknown) => {
    said.push(String(message));
  });
  return said;
}

function unopenable(): string {
  const blocker = dataDir();
  mkdirSync(testTmp(""), { recursive: true });
  writeFileSync(blocker, "");
  return join(blocker, "data");
}

function vanished(): string {
  const link = dataDir();
  mkdirSync(testTmp(""), { recursive: true });
  symlinkSync(dataDir(), link);
  return join(link, "data");
}

function mapped(msgId: string, eventId: string, roomId = "!a", origin: MappedEvent["origin"] = "assistant"): MappedEvent {
  return { msgId, roomId, eventId, origin, content: `content of ${msgId}` };
}

describe("room bindings", () => {
  test("a room bound to a character can be looked up both ways, and bindings list in character order", () => {
    const rooms = new RoomBindings();
    rooms.bind("!c", "cat");
    rooms.bind("!a", "ada");
    rooms.bind("!b", "bee");
    expect([rooms.characterForRoom("!a"), rooms.isBound("!a"), rooms.isBound("!z"), rooms.entries()]).toEqual([
      "ada",
      true,
      false,
      [
        ["ada", "!a"],
        ["bee", "!b"],
        ["cat", "!c"],
      ],
    ]);
  });

  test("binding a character to a new room frees its old room", () => {
    const rooms = new RoomBindings();
    rooms.bind("!a", "ada");
    rooms.bind("!b", "ada");
    expect([rooms.characterForRoom("!a"), rooms.isBound("!a"), rooms.entries()]).toEqual([undefined, false, [["ada", "!b"]]]);
  });

  test("binding a room to a new character frees the old character", () => {
    const rooms = new RoomBindings();
    rooms.bind("!a", "ada");
    rooms.bind("!a", "bee");
    expect([rooms.characterForRoom("!a"), rooms.entries()]).toEqual(["bee", [["bee", "!a"]]]);
  });

  test("unbinding a room frees both the room and its character", () => {
    const rooms = new RoomBindings();
    rooms.bind("!a", "ada");
    rooms.bind("!b", "bee");
    rooms.unbindRoom("!a");
    expect([rooms.characterForRoom("!a"), rooms.isBound("!a"), rooms.entries()]).toEqual([undefined, false, [["bee", "!b"]]]);
  });

  test("bindings are kept in a file in the data directory and survive a restart", () => {
    const data = dataDir();
    const path = join(data, "matrix", "rooms.json");
    const rooms = new RoomBindings(path);
    rooms.bind("!a", "ada");
    rooms.bind("!b", "bee");
    rooms.unbindRoom("!b");
    expect(new RoomBindings(path).entries()).toEqual([["ada", "!a"]]);
    expect(JSON.parse(readDocument(join(data, "matrix", "rooms.json")) ?? "null")).toEqual({ bindings: [["ada", "!a"]] });
  });

  test("stored bindings that aren't a character and a room are skipped", () => {
    const data = dataDir();
    const bindings = [["ada", "!a"], ["bee", 5], [7, "!c"], "junk", ["cat"]];
    writeDocument(join(data, "matrix", "rooms.json"), JSON.stringify({ bindings }));
    expect(new RoomBindings(join(data, "matrix", "rooms.json")).entries()).toEqual([["ada", "!a"]]);
  });

  test("unbinding a room that isn't bound leaves the store alone", () => {
    warnings();
    const rooms = new RoomBindings(join(unopenable(), "matrix", "rooms.json"));
    expect(() => rooms.unbindRoom("!a")).not.toThrow();
    expect(() => rooms.bind("!a", "ada")).toThrow(/ENOTDIR/);
  });
});

describe("the map from daemon messages to Matrix events", () => {
  test("a recorded event can be found by its message id and by its event id", () => {
    const events = new EventMap();
    events.record(mapped("m1", "$e1"));
    events.record(mapped("m2", "$e2"));
    events.record(mapped("m3", "$e3"));
    expect([
      events.byMsgId("m1")?.eventId,
      events.byMsgId("m2")?.eventId,
      events.byMsgId("m3")?.eventId,
      events.byEventId("$e1")?.msgId,
      events.byEventId("$e2")?.msgId,
      events.byEventId("$e3")?.msgId,
      events.byMsgId("m4"),
      events.byEventId("$e4"),
    ]).toEqual(["$e1", "$e2", "$e3", "m1", "m2", "m3", undefined, undefined]);
  });

  test("recording a message id or an event id again replaces its old mapping", () => {
    const events = new EventMap();
    events.record(mapped("m1", "$e1"));
    events.record(mapped("m1", "$e2"));
    const moved = [events.byEventId("$e1"), events.byMsgId("m1")?.eventId];
    events.record(mapped("m2", "$e2"));
    expect([...moved, events.byMsgId("m1"), events.byEventId("$e2")?.msgId]).toEqual([undefined, "$e2", undefined, "m2"]);
  });

  test("a room's latest reply is the newest assistant message in that room", () => {
    const events = new EventMap();
    events.record(mapped("m0", "$a0", "!a"));
    events.record(mapped("m1", "$a1", "!a"));
    events.record(mapped("u1", "$a2", "!a", "mirrored_user"));
    events.record(mapped("m2", "$b1", "!b"));
    events.record(mapped("u2", "$a3", "!a", "matrix_user"));
    expect([events.latestReplyInRoom("!a")?.eventId, events.latestReplyInRoom("!c")]).toEqual(["$a1", undefined]);
  });

  test("updating a message's content changes only that message", () => {
    const events = new EventMap();
    events.record(mapped("m1", "$e1"));
    events.record(mapped("m2", "$e2"));
    events.updateContent("m1", "edited");
    events.updateContent("m9", "nobody");
    expect([events.byMsgId("m1")?.content, events.byMsgId("m2")?.content]).toEqual(["edited", "content of m2"]);
  });

  test("removing an event forgets only that event and hands it back", () => {
    const events = new EventMap();
    events.record(mapped("m1", "$e1"));
    events.record(mapped("m2", "$e2"));
    events.record(mapped("m3", "$e3"));
    expect([events.removeEvent("$e1"), events.removeEvent("$e9")]).toEqual([mapped("m1", "$e1"), undefined]);
    expect([events.byEventId("$e1"), events.byEventId("$e2")?.msgId, events.byEventId("$e3")?.msgId]).toEqual([
      undefined,
      "m2",
      "m3",
    ]);
  });

  test("only the newest 2000 events are kept", () => {
    const events = new EventMap();
    for (let i = 0; i <= 2000; i += 1) events.record(mapped(`m${i}`, `$e${i}`));
    expect([events.byMsgId("m0"), events.byMsgId("m1")?.eventId, events.byMsgId("m2000")?.eventId]).toEqual([
      undefined,
      "$e1",
      "$e2000",
    ]);
  });

  test("each change to the events is kept in the data directory's database and survives a restart", () => {
    const data = dataDir();
    const path = join(data, "matrix", "events.json");
    const events = new EventMap(path);
    const restarted = () => {
      const again = new EventMap(path);
      return [again.byMsgId("m1")?.content, again.byMsgId("m2")?.content];
    };
    events.record(mapped("m1", "$e1"));
    events.record(mapped("m2", "$e2"));
    const recorded = restarted();
    events.updateContent("m2", "edited");
    const updated = restarted();
    events.removeEvent("$e1");
    expect([recorded, updated, restarted()]).toEqual([
      ["content of m1", "content of m2"],
      ["content of m1", "edited"],
      [undefined, "edited"],
    ]);
    expect(JSON.parse(readDocument(join(data, "matrix", "events.json")) ?? "null")).toEqual({
      entries: [{ ...mapped("m2", "$e2"), content: "edited" }],
    });
  });

  test("stored events that don't describe a mapping are skipped", () => {
    const data = dataDir();
    const entries = [
      mapped("m1", "$e1"),
      mapped("m2", "$e2", "!a", "mirrored_user"),
      mapped("m3", "$e3", "!a", "matrix_user"),
      null,
      "junk",
      { ...mapped("m6", "$e6"), origin: "bot" },
      { ...mapped("m7", "$e7"), content: 7 },
    ];
    writeDocument(join(data, "matrix", "events.json"), JSON.stringify({ entries }));
    const events = new EventMap(join(data, "matrix", "events.json"));
    expect(["$e1", "$e2", "$e3", "$e6", "$e7"].map((id) => events.byEventId(id)?.msgId)).toEqual([
      "m1",
      "m2",
      "m3",
      undefined,
      undefined,
    ]);
  });
});

describe("what a room shows alongside replies", () => {
  test("a room shows no thinking, tools or usage until told to", () => {
    expect(new ViewPrefs().room("!a")).toEqual({ thinking: false, tools: false, usage: false });
  });

  test("a view can be turned on, off, or toggled, separately for each room", () => {
    const prefs = new ViewPrefs();
    expect([
      prefs.set("!a", "thinking", true),
      prefs.set("!a", "tools", undefined),
      prefs.set("!a", "usage", undefined),
      prefs.set("!a", "usage", undefined),
      prefs.set("!a", "thinking", false),
      prefs.set("!a", "thinking", true),
    ]).toEqual([true, true, true, false, false, true]);
    expect([prefs.room("!a"), prefs.room("!b")]).toEqual([
      { thinking: true, tools: true, usage: false },
      { thinking: false, tools: false, usage: false },
    ]);
  });

  test("an unknown view changes nothing", () => {
    const prefs = new ViewPrefs();
    expect([prefs.set("!a", "colour", true), prefs.room("!a")]).toEqual([
      undefined,
      { thinking: false, tools: false, usage: false },
    ]);
  });

  test("views are kept in the data directory's database and survive a restart", () => {
    const data = dataDir();
    const path = join(data, "matrix", "prefs.json");
    new ViewPrefs(path).set("!a", "tools", true);
    expect(new ViewPrefs(path).room("!a")).toEqual({ thinking: false, tools: true, usage: false });
    expect(JSON.parse(readDocument(join(data, "matrix", "prefs.json")) ?? "null")).toEqual({
      "!a": { thinking: false, tools: true, usage: false },
    });
  });

  test("stored views that aren't on or off fall back to off", () => {
    const data = dataDir();
    writeDocument(join(data, "matrix", "prefs.json"), JSON.stringify({ "!a": { thinking: true, tools: "yes" }, "!b": null, "!c": 5 }));
    const prefs = new ViewPrefs(join(data, "matrix", "prefs.json"));
    expect([prefs.room("!a"), prefs.room("!b"), prefs.room("!c")]).toEqual([
      { thinking: true, tools: false, usage: false },
      { thinking: false, tools: false, usage: false },
      { thinking: false, tools: false, usage: false },
    ]);
  });
});

describe("where the bridge keeps its state", () => {
  test("state kept in memory reads back what was last written", () => {
    const sidecar = jsonSidecar(undefined, () => ({ count: 0 }));
    const fresh = sidecar.read();
    sidecar.write({ count: 1 });
    expect([fresh, sidecar.read()]).toEqual([{ count: 0 }, { count: 1 }]);
  });

  test("state is kept in the file at its path", () => {
    const data = dataDir();
    jsonSidecar(join(data, "matrix", "rooms.json"), () => ({})).write({ kept: "under matrix" });
    jsonSidecar(join(data, "plain.json"), () => ({})).write({ kept: "plainly" });
    expect([readDocument(join(data, "matrix", "rooms.json")), readDocument(join(data, "plain.json"))]).toEqual([
      '{"kept":"under matrix"}',
      '{"kept":"plainly"}',
    ]);
  });

  test("state that was never written reads as empty without complaint", () => {
    const said = warnings();
    expect([new RoomBindings(join(dataDir(), "matrix", "rooms.json")).entries(), said]).toEqual([[], []]);
  });

  test("state that isn't JSON is set aside, and reads as empty", () => {
    const said = warnings();
    const data = dataDir();
    setSystemTime(new Date("2026-08-08T01:02:03.456Z"));
    writeDocument(join(data, "matrix", "rooms.json"), "{not json");
    const rooms = new RoomBindings(join(data, "matrix", "rooms.json"));
    const path = join(data, "matrix", "rooms.json");
    const aside = `${path}.corrupt.2026-08-08T01-02-03-456Z`;
    expect([rooms.entries(), readDocument(path), readDocument(aside)]).toEqual([[], undefined, "{not json"]);
    expect(said.length).toBe(1);
    expect(said[0]).toStartWith(`shore: ${path} was unreadable (SyntaxError: `);
    expect(said[0]).toEndWith(`); set aside as ${aside}`);
  });

  test("state whose file cannot be read reads as empty, and says it could not be set aside", () => {
    const said = warnings();
    const path = join(unopenable(), "matrix", "rooms.json");
    const rooms = new RoomBindings(path);
    expect(rooms.entries()).toEqual([]);
    expect(said.length).toBe(1);
    expect(said[0]).toStartWith(`shore: could not set ${path} aside: Error: ENOTDIR`);
  });

  test("state whose directory has vanished reads as empty without complaint", () => {
    const said = warnings();
    expect([new RoomBindings(join(vanished(), "matrix", "rooms.json")).entries(), said]).toEqual([[], []]);
  });
});
