import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { HELP } from "../src/connections/matrix/commands.ts";
import { renderCommandOutput } from "../src/connections/matrix/render.ts";
import { RoomBindings } from "../src/connections/matrix/rooms.ts";
import { shoreLog } from "../src/log.ts";
import {
  editEvent,
  imageEvent,
  reactionEvent,
  redactionEvent,
  reply,
  startBridge,
  stopStartedBridges,
  textEvent,
} from "./support/matrix.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const ROOM = "!room:example.org";
const OTHER = "!other:example.org";
const NOT_BOUND = "This room is not bound. Use `!bind <character>`.";

afterEach(async () => {
  jest.useRealTimers();
  await stopStartedBridges();
  mock.restore();
});

function unwritableRooms(): RoomBindings {
  spyOn(shoreLog, "warn").mockImplementation(() => {});
  const blocker = testTmp(`matrix-blocker-${crypto.randomUUID()}`);
  mkdirSync(dirname(blocker), { recursive: true });
  writeFileSync(blocker, "");
  return new RoomBindings(join(blocker, "data", "matrix", "rooms.json"));
}

function tracked(roomId: string, msgId: string, eventId: string) {
  return { msgId, roomId, eventId, origin: "assistant" as const, content: `reply ${msgId}` };
}

describe("binding rooms to characters", () => {
  test("!bind on its own lists the characters and says the room is not bound yet", async () => {
    const { bot } = await startBridge({ characters: ["ada", "bee"] });
    await bot.hear(textEvent(ROOM, "!bind"));
    expect(bot.notices(ROOM)).toEqual([
      "This room is not bound.\n\nAvailable:\n- `ada`\n- `bee`\n\nBind with `!bind <character>`.",
    ]);
  });

  test("!bind on its own in a bound room names the character it is bound to", async () => {
    const { bot } = await startBridge({ characters: ["ada"], bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!bind"));
    expect(bot.notices(ROOM)).toEqual([
      "This room is bound to **ada**.\n\nAvailable:\n- `ada`\n\nBind with `!bind <character>`.",
    ]);
  });

  test("!bind on its own with no characters at all says none are available", async () => {
    const { bot } = await startBridge({ characters: [] });
    await bot.hear(textEvent(ROOM, "!bind"));
    expect(bot.notices(ROOM)).toEqual([
      "This room is not bound.\n\n_No characters available._\n\nBind with `!bind <character>`.",
    ]);
  });

  test("binding a room attaches a session for that character and sends the room's messages to it", async () => {
    const { bot, daemon, rooms } = await startBridge();
    await bot.hear(textEvent(ROOM, "!bind bee"));
    await bot.hear(textEvent(ROOM, "hello there"));
    await bot.hear(textEvent(ROOM, "  still here  "));
    expect(bot.notices(ROOM)).toEqual(["This room is now bound to **bee**."]);
    expect(rooms.characterForRoom(ROOM)).toBe("bee");
    expect(daemon.sessions.map((s) => [s.character, s.received])).toEqual([
      [
        "bee",
        [
          { type: "message", text: "hello there", stream: true, images: [], image_data: [] },
          { type: "message", text: "  still here  ", stream: true, images: [], image_data: [] },
        ],
      ],
    ]);
  });

  test("binding a room to a character nobody has is refused and leaves the room unbound", async () => {
    const { bot, daemon, rooms } = await startBridge();
    await bot.hear(textEvent(ROOM, "!bind zed"));
    expect(bot.notices(ROOM)).toEqual(["No such character: `zed`."]);
    expect([rooms.isBound(ROOM), daemon.sessions]).toEqual([false, []]);
  });

  test("rebinding a room to another character lets go of the first character's session", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!bind bee"));
    await bot.hear(textEvent(ROOM, "hi"));
    expect(daemon.sessions.map((s) => [s.character, s.detached, s.received.length])).toEqual([
      ["ada", true, 0],
      ["bee", false, 1],
    ]);
  });

  test("!unbind releases the room and its session", async () => {
    const { bot, daemon, rooms, failures } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!unbind"));
    await bot.hear(textEvent(ROOM, "anyone there?"));
    expect(bot.notices(ROOM)).toEqual(["This room is no longer bound to a character.", NOT_BOUND]);
    expect([rooms.isBound(ROOM), daemon.sessions.map((s) => s.detached), failures()]).toEqual([false, [true], []]);
  });

  test("a room bound again after !unbind gets a fresh session", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!unbind"));
    await bot.hear(textEvent(ROOM, "!bind ada"));
    await bot.hear(textEvent(ROOM, "back again"));
    expect(daemon.sessions.map((s) => [s.detached, s.received.length])).toEqual([
      [true, 0],
      [false, 1],
    ]);
  });

  test("a binding that cannot be saved is reported, and the room is not announced as bound", async () => {
    const { bot, daemon } = await startBridge({ rooms: unwritableRooms() });
    await bot.hear(textEvent(ROOM, "!bind ada"));
    expect([bot.notices(ROOM).length, daemon.sessions]).toEqual([1, []]);
    expect(bot.notices(ROOM)[0]).toStartWith("Could not save that binding, so it would not survive a restart: Error: ENOTDIR");
  });

  test("the room named in the config is bound to the only character there is", async () => {
    const { bot, daemon, rooms } = await startBridge({ characters: ["ada"], initialRoomId: ROOM });
    expect(bot.notices(ROOM)).toEqual(["This room is now bound to **ada**."]);
    expect([rooms.characterForRoom(ROOM), daemon.sessions.map((s) => s.character)]).toEqual(["ada", ["ada"]]);
  });

  test("the room named in the config asks for a !bind when there is more than one character", async () => {
    const { bot, rooms } = await startBridge({ characters: ["ada", "bee"], initialRoomId: ROOM });
    expect(bot.notices(ROOM)).toEqual([
      "This room is not bound to a character yet. Use `!bind <character>` — `!bind` on its own lists them.",
    ]);
    expect(rooms.isBound(ROOM)).toBe(false);
  });

  test("the room named in the config keeps the character it is already bound to", async () => {
    const { bot, rooms } = await startBridge({ characters: ["ada"], bound: [[ROOM, "bee"]], initialRoomId: ROOM });
    expect([bot.posted, rooms.characterForRoom(ROOM)]).toEqual([[], "bee"]);
  });

  test("without a room in the config, or with an empty one, nothing is posted at start", async () => {
    const unnamed = await startBridge({ characters: ["ada"] });
    const empty = await startBridge({ characters: ["ada"], initialRoomId: "" });
    expect([unnamed.bot.posted, empty.bot.posted]).toEqual([[], []]);
  });

  test("the room named in the config is not announced as bound when the binding cannot be saved", async () => {
    const { bot } = await startBridge({ characters: ["ada"], initialRoomId: ROOM, rooms: unwritableRooms() });
    expect(bot.notices(ROOM).length).toBe(1);
    expect(bot.notices(ROOM)[0]).toStartWith("Could not save that binding, so it would not survive a restart: ");
  });
});

describe("commands typed in a room", () => {
  test("!help is answered in the room without bothering the daemon", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!help"));
    expect(bot.notices(ROOM)).toEqual([HELP]);
    expect(daemon.session("ada").received).toEqual([]);
  });

  test("!cancel, !regen and daemon commands go to the room's character, each command with its own request id", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!cancel"));
    await bot.hear(textEvent(ROOM, "!regen"));
    await bot.hear(textEvent(ROOM, "!status"));
    await bot.hear(textEvent(ROOM, "!usage"));
    expect(daemon.session("ada").received).toEqual([
      { type: "cancel" },
      { type: "regen", stream: true },
      { type: "command", rid: "matrix-1", name: "status", args: {} },
      { type: "command", rid: "matrix-2", name: "usage", args: {} },
    ]);
  });

  test("the daemon's answer to a command typed in the room is shown there", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!status"));
    const data = { character: "ada", active_model: "test:model" };
    await daemon.session("ada").say({ type: "command_output", rid: "matrix-1", name: "status", data });
    expect(bot.notices(ROOM)).toEqual([renderCommandOutput("status", data)]);
  });

  test("commands and messages in a room that isn't bound ask for a !bind and reach no daemon", async () => {
    const { bot, daemon, failures } = await startBridge();
    for (const text of ["!cancel", "!regen", "!status", "hello"]) await bot.hear(textEvent(ROOM, text));
    expect(bot.notices(ROOM)).toEqual([NOT_BOUND, NOT_BOUND, NOT_BOUND, NOT_BOUND]);
    expect([daemon.sessions, failures()]).toEqual([[], []]);
  });

  test("a room whose character cannot be reached says so, and tries again on the next message", async () => {
    const { bot, daemon, failures } = await startBridge();
    daemon.unreachable.add("ada");
    await bot.hear(textEvent(ROOM, "!bind ada"));
    await bot.hear(textEvent(ROOM, "!cancel"));
    daemon.unreachable.delete("ada");
    await bot.hear(textEvent(ROOM, "!cancel"));
    expect(bot.notices(ROOM)).toEqual(["This room is now bound to **ada**.", "Could not reach the daemon for **ada**."]);
    expect([daemon.session("ada").received, failures()]).toEqual([[{ type: "cancel" }], []]);
  });

  test("!view lists what the room shows alongside replies, and !view <key> [on|off] changes it", async () => {
    const { bot, prefs } = await startBridge();
    await bot.hear(textEvent(ROOM, "!view thinking on"));
    await bot.hear(textEvent(ROOM, "!view tools"));
    await bot.hear(textEvent(ROOM, "!view tools"));
    await bot.hear(textEvent(ROOM, "!view"));
    await bot.hear(textEvent(ROOM, "!view colour on"));
    expect(bot.notices(ROOM)).toEqual([
      "`thinking` is now on.",
      "`tools` is now on.",
      "`tools` is now off.",
      "**This room shows**\n- thinking: on\n- tools: off\n- usage: off",
      "Unknown view key: `colour`.",
    ]);
    expect([prefs.room(ROOM), prefs.room(OTHER)]).toEqual([
      { thinking: true, tools: false, usage: false },
      { thinking: false, tools: false, usage: false },
    ]);
  });
});

describe("pictures sent in a room", () => {
  test("a picture reaches the daemon as an attachment named after its file, captioned only when the name says more", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    bot.media.set("mxc://example.org/cat", { ok: true, bytes: new Uint8Array([1, 2, 3]) });
    bot.media.set("mxc://example.org/dog", { ok: true, bytes: new Uint8Array([4]) });
    await bot.hear(imageEvent(ROOM, { url: "mxc://example.org/cat", body: "cat.png", mimeType: "image/png" }));
    await bot.hear(imageEvent(ROOM, { url: "mxc://example.org/dog", body: "holiday/dog.jpg" }));
    expect(daemon.session("ada").received).toEqual([
      {
        type: "message",
        text: "",
        stream: true,
        images: [],
        image_data: [{ filename: "cat.png", data: "AQID", mime_type: "image/png" }],
      },
      { type: "message", text: "holiday/dog.jpg", stream: true, images: [], image_data: [{ filename: "dog.jpg", data: "BA==" }] },
    ]);
  });

  test("a picture that cannot be fetched is explained in the room and not sent on", async () => {
    const { bot, daemon, failures } = await startBridge({ bound: [[ROOM, "ada"]] });
    bot.media.set("mxc://example.org/big", { ok: false, reason: "too_large" });
    bot.media.set("mxc://example.org/slow", { ok: false, reason: "timed_out" });
    for (const url of ["mxc://example.org/big", "mxc://example.org/slow", "mxc://example.org/gone"]) {
      await bot.hear(imageEvent(ROOM, { url, body: "pic.png" }));
    }
    expect(bot.notices(ROOM)).toEqual([
      "That image is larger than Shore's 5 MiB attachment limit.",
      "That image download timed out.",
      "That image could not be downloaded.",
    ]);
    expect([daemon.session("ada").received, failures()]).toEqual([[], []]);
  });

  test("a picture in a room that isn't bound asks for a !bind", async () => {
    const { bot, failures } = await startBridge();
    bot.media.set("mxc://example.org/cat", { ok: true, bytes: new Uint8Array([1]) });
    await bot.hear(imageEvent(ROOM, { url: "mxc://example.org/cat", body: "cat.png" }));
    expect([bot.notices(ROOM), failures()]).toEqual([[NOT_BOUND], []]);
  });
});

describe("edits, redactions and reactions in a room", () => {
  test("editing a reply edits that message in the daemon, without posting the daemon's answer", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(editEvent(ROOM, "$e1", "better"));
    const session = daemon.session("ada");
    await session.say({ type: "command_output", rid: "matrix-1", name: "edit", data: { ok: true } });
    expect(session.received).toEqual([
      { type: "command", rid: "matrix-1", name: "edit", args: { ref: "m1", content: "better" } },
    ]);
    expect([bot.posted, events.byMsgId("m1")?.content]).toEqual([[], "better"]);
  });

  test("an edit the daemon refuses is reported in the room", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(editEvent(ROOM, "$e1", "better"));
    await daemon.session("ada").say({ type: "error", rid: "matrix-1", code: "not_found", message: "no such message" });
    expect(bot.notices(ROOM)).toEqual(["⚠️ no such message"]);
  });

  test("editing a message the bridge no longer tracks says the edit was not applied", async () => {
    const { bot, daemon, failures } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(editEvent(ROOM, "$unknown", "better"));
    expect(bot.notices(ROOM)).toEqual(["That message is no longer tracked, so the edit was not applied."]);
    expect([daemon.session("ada").received, failures()]).toEqual([[], []]);
  });

  test("edits, redactions and reactions in a room that is no longer bound ask for a !bind", async () => {
    const { bot, events, failures } = await startBridge();
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(editEvent(ROOM, "$e1", "better"));
    await bot.hear(redactionEvent(ROOM, "$e1"));
    await bot.hear(reactionEvent(ROOM, "$e1", "🔁"));
    expect(bot.notices(ROOM)).toEqual([NOT_BOUND, NOT_BOUND, NOT_BOUND]);
    expect([events.byEventId("$e1")?.content, failures()]).toEqual(["reply m1", []]);
  });

  test("redacting a reply deletes it in the daemon and forgets it, without posting the daemon's answer", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(redactionEvent(ROOM, "$e1"));
    const session = daemon.session("ada");
    await session.say({ type: "command_output", rid: "matrix-1", name: "delete", data: {} });
    expect(session.received).toEqual([{ type: "command", rid: "matrix-1", name: "delete", args: { refs: ["m1"] } }]);
    expect([bot.posted, events.byEventId("$e1")]).toEqual([[], undefined]);
  });

  test("redacting a message the bridge never tracked does nothing", async () => {
    const { bot, daemon, failures } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(redactionEvent(ROOM, "$unknown"));
    expect([bot.posted, daemon.session("ada").received, failures()]).toEqual([[], [], []]);
  });

  test("🔁 on the latest reply regenerates it", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(reactionEvent(ROOM, "$e1", "🔁"));
    expect([bot.posted, daemon.session("ada").received]).toEqual([[], [{ type: "regen", stream: true }]]);
  });

  test("🔁 on an older reply is refused", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    events.record(tracked(ROOM, "m2", "$e2"));
    await bot.hear(reactionEvent(ROOM, "$e1", "🔄"));
    expect([bot.notices(ROOM), daemon.session("ada").received]).toEqual([
      ["Only the most recent reply can be regenerated."],
      [],
    ]);
  });

  test("🗑 deletes the reply in the daemon, forgets it and redacts it from the room", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(reactionEvent(ROOM, "$e1", "🗑️"));
    const session = daemon.session("ada");
    await session.say({ type: "command_output", rid: "matrix-1", name: "delete", data: {} });
    expect(session.received).toEqual([{ type: "command", rid: "matrix-1", name: "delete", args: { refs: ["m1"] } }]);
    expect([bot.posted, events.byEventId("$e1")]).toEqual([
      [{ kind: "redaction", room: ROOM, of: "$e1", reason: "deleted from shore" }],
      undefined,
    ]);
  });

  test("◀ and ▶ walk the reply's alternatives, and the daemon's answer is shown", async () => {
    const { bot, daemon, events } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(reactionEvent(ROOM, "$e1", "◀️"));
    await bot.hear(reactionEvent(ROOM, "$e1", "➡"));
    const session = daemon.session("ada");
    const data = { position: 2, count: 3 };
    await session.say({ type: "command_output", rid: "matrix-2", name: "alt", data });
    expect(session.received).toEqual([
      { type: "command", rid: "matrix-1", name: "alt", args: { ref: "m1", direction: "prev" } },
      { type: "command", rid: "matrix-2", name: "alt", args: { ref: "m1", direction: "next" } },
    ]);
    expect(bot.notices(ROOM)).toEqual([renderCommandOutput("alt", data)]);
  });

  test("reactions the bridge has no use for, or on messages it doesn't track, do nothing", async () => {
    const { bot, daemon, events, failures } = await startBridge();
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(reactionEvent(ROOM, "$e1", "👍"));
    await bot.hear(reactionEvent(ROOM, "$unknown", "🔁"));
    expect([bot.posted, daemon.sessions, failures()]).toEqual([[], [], []]);
  });

  test("an edit the daemon never answers is given up on after 15 seconds, so a late answer is shown", async () => {
    jest.useFakeTimers();
    const { bot, daemon, events, warnings } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(editEvent(ROOM, "$e1", "better"));
    jest.advanceTimersByTime(14_999);
    const before = [...warnings];
    jest.advanceTimersByTime(1);
    await daemon.session("ada").say({ type: "command_output", rid: "matrix-1", name: "edit", data: {} });
    expect(before).toEqual([]);
    expect(warnings).toEqual([{ message: "no answer from the daemon", fields: { rid: "matrix-1" } }]);
    expect(bot.notices(ROOM)).toEqual([renderCommandOutput("edit", {})]);
  });

  test("an edit the daemon answers in time is not reported as unanswered", async () => {
    jest.useFakeTimers();
    const { bot, daemon, events, warnings } = await startBridge({ bound: [[ROOM, "ada"]] });
    events.record(tracked(ROOM, "m1", "$e1"));
    await bot.hear(editEvent(ROOM, "$e1", "better"));
    await daemon.session("ada").say({ type: "command_output", rid: "matrix-1", name: "edit", data: {} });
    jest.advanceTimersByTime(15_000);
    expect([warnings, bot.posted]).toEqual([[], []]);
  });

  test("an unanswered edit doesn't keep the process alive once the bridge has stopped", async () => {
    const started = performance.now();
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "support", "matrix_unanswered_edit.ts")], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    expect([code, out.trim()]).toEqual([0, "stopped"]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("starting and stopping", () => {
  test("rooms bound before the bridge starts get their sessions straight away", async () => {
    const { bot, daemon } = await startBridge({ bound: [[OTHER, "bee"], [ROOM, "ada"]] });
    await daemon.session("ada").say(reply({ content: "made elsewhere" }));
    expect(daemon.sessions.map((s) => s.character)).toEqual(["ada", "bee"]);
    expect(bot.texts(ROOM)).toEqual(["made elsewhere"]);
  });

  test("stopping the bridge detaches every session", async () => {
    const { daemon, stop } = await startBridge({ bound: [[ROOM, "ada"], [OTHER, "bee"]] });
    await stop();
    expect(daemon.sessions.map((s) => s.detached)).toEqual([true, true]);
  });

  test("stopping waits for a reply that is still being posted", async () => {
    const { bot, daemon, done } = await startBridge({ bound: [[ROOM, "ada"]] });
    const session = daemon.session("ada");
    const release = bot.hold();
    const posting = session.say(reply({ content: "slow" }));
    const postedWhenStopped = done.then(() => bot.texts(ROOM));
    bot.stop();
    await until(() => session.detached, "the session detaching");
    release();
    await posting;
    expect(await postedWhenStopped).toEqual(["slow"]);
  });

  test("running a bridge again after it stopped attaches fresh sessions", async () => {
    const { bridge, daemon, stop } = await startBridge({ bound: [[ROOM, "ada"]] });
    await stop();
    await bridge.run();
    expect(daemon.sessions.map((s) => s.detached)).toEqual([true, true]);
  });
});
