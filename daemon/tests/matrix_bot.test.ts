import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ClientEvent, SyncState, type MatrixClient, type SyncStateData } from "matrix-js-sdk";

import {
  awaitInitialSync,
  isTerminalMatrixError,
  MatrixBot,
  readMediaResponse,
  watchForSyncDeath,
  type BotConfig,
} from "../src/connections/matrix/bot.ts";
import type { MatrixEvent } from "../src/connections/matrix/events.ts";
import { MAX_ATTACHMENT_BYTES } from "../src/swp/limits.ts";
import {
  CLIENT,
  closeHomeservers,
  fakeHomeserver,
  type FakeHomeserver,
  type HomeserverRequest,
  nextTurn,
  settled,
  type SyncRooms,
  turnsUntil,
  within,
} from "./support/matrix_homeserver.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const BOT = "@shore:example.org";
const HUMAN = "@human:example.org";
const ROOM = "!room:example.org";
const SYNC = `${CLIENT}/sync`;

interface Logged {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly fields: Record<string, unknown> | undefined;
}

const bots: MatrixBot[] = [];
let logged: Logged[] = [];

const log = {
  info: (message: string, fields?: Record<string, unknown>) => {
    logged.push({ level: "info", message, fields });
  },
  warn: (message: string, fields?: Record<string, unknown>) => {
    logged.push({ level: "warn", message, fields });
  },
};

beforeEach(() => {
  logged = [];
  for (const level of ["debug", "info", "warn", "error", "log"] as const) {
    spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(async () => {
  jest.useRealTimers();
  for (const bot of bots.splice(0)) bot.stop();
  mock.restore();
  await closeHomeservers();
});

function said(message: string): string[] {
  return logged.filter((l) => l.message === message).map((l) => `${l.level}: ${l.message}`);
}

function warned(): Logged[] {
  return logged.filter((l) => l.level === "warn");
}

async function loginAt(homeserver: FakeHomeserver, config: Partial<BotConfig> = {}): Promise<MatrixBot> {
  const bot = await MatrixBot.login({
    homeserver: homeserver.url,
    userId: BOT,
    accessToken: "bot-token",
    log,
    ...config,
  });
  bots.push(bot);
  return bot;
}

async function startedAt(homeserver: FakeHomeserver, config: Partial<BotConfig> = {}): Promise<MatrixBot> {
  const bot = await loginAt(homeserver, config);
  await bot.start();
  await until(() => homeserver.waitingSyncs > 0, "the bot's long poll", 2_000);
  return bot;
}

async function deliver(homeserver: FakeHomeserver, rooms: SyncRooms): Promise<void> {
  const polls = homeserver.asked("GET", SYNC).length;
  homeserver.sync(rooms);
  await until(
    () => homeserver.asked("GET", SYNC).length > polls && homeserver.waitingSyncs > 0,
    "the bot taking in the sync",
    2_000,
  );
}


function chat(body: string, eventId: string, sender = HUMAN): Record<string, unknown> {
  return {
    type: "m.room.message",
    event_id: eventId,
    sender,
    origin_server_ts: 1,
    content: { msgtype: "m.text", body },
  };
}

function inRoom(roomId: string, ...events: readonly Record<string, unknown>[]): SyncRooms {
  return { join: { [roomId]: { timeline: { events, prev_batch: "earlier" } } } };
}

function membership(roomId: string, userId: string, state: string): SyncRooms {
  const event = { type: "m.room.member", state_key: userId, sender: HUMAN, content: { membership: state } };
  return state === "invite"
    ? { invite: { [roomId]: { invite_state: { events: [event] } } } }
    : inRoom(roomId, { ...event, event_id: `$${state}`, origin_server_ts: 1 });
}

function picture(name = "picture.png", bytes = new Uint8Array([137, 80, 78, 71])): string {
  const path = join(mkdtempSync(testTmp("shore-matrix-bot-")), name);
  writeFileSync(path, bytes);
  return path;
}

function sent(homeserver: FakeHomeserver, kind: string): HomeserverRequest[] {
  return homeserver.requests.filter((r) => r.method === "PUT" && r.path.includes(`/${kind}/`));
}

describe("signing in", () => {
  test("a bot with an access token signs every request with it and never logs in", async () => {
    const homeserver = await fakeHomeserver();
    await startedAt(homeserver);
    expect(homeserver.requests.length).toBeGreaterThan(3);
    expect(new Set(homeserver.requests.map((r) => r.authorization))).toEqual(new Set(["Bearer bot-token"]));
    expect(homeserver.asked("POST", `${CLIENT}/login`)).toEqual([]);
  });

  test("a bot with only a password logs in as its user, then signs everything with the token it was given", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path === `${CLIENT}/login`
        ? { status: 200, body: { access_token: "fresh-token", user_id: BOT, device_id: "GIVEN" } }
        : undefined;
    await startedAt(homeserver, { accessToken: undefined, password: "hunter2" });
    const [login, ...after] = homeserver.requests;
    expect([login?.path, login?.authorization, login?.json]).toEqual([
      `${CLIENT}/login`,
      undefined,
      {
        type: "m.login.password",
        identifier: { type: "m.id.user", user: BOT },
        password: "hunter2",
        initial_device_display_name: "Shore Matrix Bridge",
      },
    ]);
    expect(new Set(after.map((r) => r.authorization))).toEqual(new Set(["Bearer fresh-token"]));
    expect(said("logged in with a password")).toEqual(["info: logged in with a password"]);
  });

  test("a password login asks for the configured device", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path === `${CLIENT}/login`
        ? { status: 200, body: { access_token: "fresh-token", user_id: BOT, device_id: "DEV1" } }
        : undefined;
    await loginAt(homeserver, { accessToken: undefined, password: "hunter2", deviceId: "DEV1" });
    expect(homeserver.asked("POST", `${CLIENT}/login`).map((r) => (r.json as { device_id?: string }).device_id)).toEqual([
      "DEV1",
    ]);
  });

  test("a password the homeserver refuses fails the login", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path === `${CLIENT}/login` ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "Invalid password" } } : undefined;
    expect(await rejectionOf(loginAt(homeserver, { accessToken: undefined, password: "wrong" }))).toMatchObject({
      errcode: "M_FORBIDDEN",
    });
  });

  test("a bot with neither an access token nor a password is refused before it asks anything", async () => {
    const homeserver = await fakeHomeserver();
    expect(await rejectionOf(loginAt(homeserver, { accessToken: undefined }))).toMatchObject({
      message: "the Matrix bridge needs either an access token or a password",
    });
    expect(homeserver.requests).toEqual([]);
  });

  test("a signal that has already aborted refuses the login", async () => {
    const homeserver = await fakeHomeserver();
    const login = loginAt(homeserver, { signal: AbortSignal.abort() });
    expect(await rejectionOf(login)).toMatchObject({ name: "AbortError" });
    expect(homeserver.requests).toEqual([]);
  });

  test("a password login still in flight is given up when the signal aborts", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) => (r.path === `${CLIENT}/login` ? "never" : undefined);
    const stop = new AbortController();
    const login = loginAt(homeserver, { accessToken: undefined, password: "hunter2", signal: stop.signal });
    await until(() => homeserver.requests.length > 0, "the login reaching the homeserver");
    stop.abort();
    expect(await rejectionOf(login)).toMatchObject({ name: "AbortError" });
    await until(() => homeserver.hungUpOnEverything, "the bot hanging up");
  });
});

describe("starting", () => {
  test("the first sync asks for no history, so old messages are not taken as new", async () => {
    const homeserver = await fakeHomeserver();
    await startedAt(homeserver);
    const [first] = homeserver.asked("GET", SYNC);
    expect(JSON.parse(first?.query.get("filter") ?? "")).toEqual({ room: { timeline: { limit: 0 } } });
    expect(said("Matrix sync started")).toEqual(["info: Matrix sync started"]);
  });

  test("a start the homeserver refuses fails with the refusal and leaves the bot stopped", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path === SYNC ? { status: 401, body: { errcode: "M_UNKNOWN_TOKEN", error: "Invalid token" } } : undefined;
    const bot = await loginAt(homeserver);
    const failure = await rejectionOf(bot.start());
    expect(failure).toMatchObject({
      message: "the homeserver rejected the Matrix credential (M_UNKNOWN_TOKEN)",
      errcode: "M_UNKNOWN_TOKEN",
    });
    expect(await within(bot.events().next(), "the events ending")).toEqual({ value: undefined, done: true });
    expect(said("Matrix sync started")).toEqual([]);
  });

  test("a sync that has not started when the default minute is up gives up", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) => (r.path === SYNC ? "never" : undefined);
    const bot = await loginAt(homeserver);
    jest.useFakeTimers();
    const starting = bot.start();
    const ended = settled(starting);
    await turnsUntil(() => homeserver.asked("GET", SYNC).length > 0, "the first sync");
    jest.advanceTimersByTime(59_999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await rejectionOf(within(starting, "the start giving up"))).toMatchObject({
      message: "the Matrix sync did not start within 60000ms",
    });
    await turnsUntil(() => homeserver.hungUpOnEverything, "the bot hanging up");
  });

  test("stopping a start still waiting for the homeserver fails it and hangs up", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => "never";
    const bot = await loginAt(homeserver);
    const starting = bot.start();
    await until(() => homeserver.requests.length > 0, "the bot's first request");
    bot.stop();
    expect(await rejectionOf(within(starting, "the start failing"))).toMatchObject({ name: "AbortError" });
    await until(() => homeserver.hungUpOnEverything, "the bot hanging up");
  });
});

describe("a running bot", () => {
  test("a credential the homeserver revokes is reported as a fault, and the bot stops", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const listening = bot.events().next();
    homeserver.answer = (r) =>
      r.path === SYNC && r.query.get("since") === "batch2"
        ? { status: 401, body: { errcode: "M_UNKNOWN_TOKEN", error: "Token revoked" } }
        : undefined;
    homeserver.sync({});
    await until(() => said("Matrix sync ended").length > 0, "the sync ending", 2_000);
    const fault = await Promise.race([bot.faulted, Promise.resolve(undefined)]);
    expect(fault).toMatchObject({
      message: "the homeserver rejected the Matrix credential (M_UNKNOWN_TOKEN)",
      errcode: "M_UNKNOWN_TOKEN",
    });
    expect(warned()).toEqual([
      {
        level: "warn",
        message: "Matrix sync ended",
        fields: { error: "Error: the homeserver rejected the Matrix credential (M_UNKNOWN_TOKEN)" },
      },
    ]);
    expect(await within(listening, "the events ending")).toEqual({ value: undefined, done: true });
  });

  test("stopping a running bot is not a fault", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    bot.stop();
    await until(() => homeserver.hungUpOnEverything, "the bot hanging up");
    expect(await Promise.race([bot.faulted, Promise.resolve("no fault")])).toBe("no fault");
    expect(warned()).toEqual([]);
  });

  test("stopping while a sync is being taken in is not a fault either", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const heard = bot.events().next().then(() => bot.stop());
    homeserver.sync(inRoom(ROOM, chat("last words", "$last")));
    await within(heard, "the message arriving");
    await nextTurn();
    await nextTurn();
    expect([await Promise.race([bot.faulted, Promise.resolve("no fault")]), warned()]).toEqual(["no fault", []]);
  });

  test("a stopped bot leaves no timer behind to keep the process alive", async () => {
    const homeserver = await fakeHomeserver();
    jest.useFakeTimers();
    const bot = await loginAt(homeserver);
    await bot.start();
    await turnsUntil(() => homeserver.waitingSyncs > 0, "the bot's long poll");
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    bot.stop();
    await turnsUntil(() => homeserver.hungUpOnEverything, "the bot hanging up");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("the signal it was given stops it, ending its events", async () => {
    const homeserver = await fakeHomeserver();
    const stop = new AbortController();
    const bot = await startedAt(homeserver, { signal: stop.signal });
    const next = bot.events().next();
    stop.abort();
    expect(await within(next, "the events ending")).toEqual({ value: undefined, done: true });
    await until(() => homeserver.hungUpOnEverything, "the bot hanging up");
  });
});

describe("hearing rooms", () => {
  test("messages from others arrive in order, and its own and unreadable ones are skipped", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const heard = bot.events();
    const first = heard.next();
    await deliver(
      homeserver,
      inRoom(
        ROOM,
        { type: "m.room.topic", event_id: "$topic", sender: HUMAN, origin_server_ts: 1, state_key: "", content: { topic: "t" } },
        chat("hello", "$one"),
        chat("from the bot", "$own", BOT),
        chat("again", "$two"),
      ),
    );
    const events: MatrixEvent[] = [];
    for (const next of [await first, await heard.next()]) if (!next.done) events.push(next.value);
    expect(events).toEqual([
      { kind: "message", roomId: ROOM, sender: HUMAN, eventId: "$one", text: "hello" },
      { kind: "message", roomId: ROOM, sender: HUMAN, eventId: "$two", text: "again" },
    ]);
  });

  test("a reader waiting for the next event is woken when one arrives", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const next = bot.events().next();
    const arrived = settled(next);
    await deliver(homeserver, inRoom(ROOM, chat("wake up", "$wake")));
    await until(() => arrived(), "the reader waking", 1_000);
    expect((await next).value).toMatchObject({ text: "wake up" });
  });

  test("events heard before a stop are still handed over, then the events end", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await deliver(homeserver, inRoom(ROOM, chat("one", "$1"), chat("two", "$2")));
    bot.stop();
    const texts: string[] = [];
    for await (const event of bot.events()) if (event.kind === "message") texts.push(event.text);
    expect(texts).toEqual(["one", "two"]);
  });

  test("it joins the rooms it is invited to, and no others", async () => {
    const homeserver = await fakeHomeserver();
    await startedAt(homeserver);
    await deliver(homeserver, membership("!other:example.org", "@someone:example.org", "invite"));
    await deliver(homeserver, membership(ROOM, BOT, "join"));
    await deliver(homeserver, membership("!invited:example.org", BOT, "invite"));
    await until(() => homeserver.asked("POST", `${CLIENT}/join/`).length > 0, "the bot joining");
    expect(homeserver.asked("POST", `${CLIENT}/join/`).map((r) => r.path)).toEqual([
      `${CLIENT}/join/!invited:example.org`,
    ]);
    expect(said("auto-joining room")).toEqual(["info: auto-joining room"]);
  });

  test("a join the homeserver refuses is reported", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path.startsWith(`${CLIENT}/join/`) ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "banned" } } : undefined;
    await startedAt(homeserver);
    await deliver(homeserver, membership("!invited:example.org", BOT, "invite"));
    await until(() => warned().length > 0, "the refusal being reported");
    expect(warned().map((w) => [w.message, w.fields?.["room_id"]])).toEqual([
      ["failed to auto-join", "!invited:example.org"],
    ]);
  });
});

describe("posting", () => {
  test("text goes out as markdown with its HTML rendering, and its event id comes back", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    expect(await bot.sendText(ROOM, "a **bold** `step`\n_next_")).toBe("$sent1");
    expect(sent(homeserver, "send").map((r) => [r.path.startsWith(`${CLIENT}/rooms/${ROOM}/send/m.room.message/`), r.json])).toEqual([
      [
        true,
        {
          msgtype: "m.text",
          body: "a **bold** `step`\n_next_",
          format: "org.matrix.custom.html",
          formatted_body: "a <strong>bold</strong> <code>step</code><br/><em>next</em>",
        },
      ],
    ]);
  });

  test("a notice goes out as a notice", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    expect(await bot.sendNotice(ROOM, "bound")).toBe("$sent1");
    expect(sent(homeserver, "send").map((r) => r.json)).toEqual([
      { msgtype: "m.notice", body: "bound", format: "org.matrix.custom.html", formatted_body: "bound" },
    ]);
  });

  test("an edit replaces the earlier event with the new text", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    expect(await bot.editText(ROOM, "$earlier", "*better*")).toBe(true);
    const fresh = { msgtype: "m.text", body: "*better*", format: "org.matrix.custom.html", formatted_body: "<em>better</em>" };
    expect(sent(homeserver, "send").map((r) => r.json)).toEqual([
      {
        ...fresh,
        body: "* *better*",
        "m.new_content": fresh,
        "m.relates_to": { rel_type: "m.replace", event_id: "$earlier" },
      },
    ]);
  });

  test("a post the homeserver refuses comes back empty and is reported", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.method === "PUT" ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "not in room" } } : undefined;
    const bot = await startedAt(homeserver);
    expect([
      await bot.sendText(ROOM, "hi"),
      await bot.sendNotice(ROOM, "hi"),
      await bot.editText(ROOM, "$earlier", "hi"),
    ]).toEqual([undefined, undefined, false]);
    expect(warned().map((w) => [w.message, w.fields?.["room_id"]])).toEqual([
      ["failed to send", ROOM],
      ["failed to send", ROOM],
      ["failed to send", ROOM],
    ]);
  });

  test("a redaction carries its reason when there is one", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await bot.redact(ROOM, "$gone", "deleted from shore");
    await bot.redact(ROOM, "$also");
    expect(sent(homeserver, "redact").map((r) => [r.path.split("/").at(-2), r.json])).toEqual([
      ["$gone", { reason: "deleted from shore" }],
      ["$also", {}],
    ]);
  });

  test("a redaction the homeserver refuses is reported", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) => (r.method === "PUT" ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "no" } } : undefined);
    const bot = await startedAt(homeserver);
    await bot.redact(ROOM, "$gone");
    expect(warned().map((w) => [w.message, w.fields])).toEqual([
      ["failed to redact", { room_id: ROOM, event_id: "$gone", error: expect.stringContaining("no") }],
    ]);
  });

  test("typing is shown for twenty seconds at most, and cleared", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await bot.setTyping(ROOM, true);
    await bot.setTyping(ROOM, false);
    expect(sent(homeserver, "typing").map((r) => [r.path, r.json])).toEqual([
      [`${CLIENT}/rooms/${ROOM}/typing/${BOT}`, { typing: true, timeout: 20_000 }],
      [`${CLIENT}/rooms/${ROOM}/typing/${BOT}`, { typing: false }],
    ]);
  });

  test("typing the homeserver refuses is reported", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) => (r.method === "PUT" ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "no" } } : undefined);
    const bot = await startedAt(homeserver);
    await bot.setTyping(ROOM, true);
    expect(warned().map((w) => [w.message, w.fields?.["room_id"]])).toEqual([["failed to set typing", ROOM]]);
  });
});

describe("posting pictures", () => {
  test("a picture is uploaded under its name and type, then posted with its caption", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const path = picture("Shot.PNG");
    const id = await bot.sendImage(ROOM, path, "look");
    const [upload] = homeserver.asked("POST", "/_matrix/media/v3/upload");
    expect([upload?.query.get("filename"), upload?.contentType, [...(upload?.body ?? [])]]).toEqual([
      "Shot.PNG",
      "image/png",
      [137, 80, 78, 71],
    ]);
    expect([id, sent(homeserver, "send").map((r) => r.json)]).toEqual([
      "$sent1",
      [{ msgtype: "m.image", body: "look", url: "mxc://example.org/upload1", info: { mimetype: "image/png", size: 4 } }],
    ]);
  });

  test("a video is posted as a video, and a file of unknown type is named by its file name", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await bot.sendImage(ROOM, picture("clip.mp4"));
    await bot.sendImage(ROOM, picture("notes.xyz"));
    expect(homeserver.asked("POST", "/_matrix/media/v3/upload").map((r) => r.contentType)).toEqual([
      "video/mp4",
      "application/octet-stream",
    ]);
    expect(sent(homeserver, "send").map((r) => {
      const content = r.json as { msgtype: string; body: string; info: unknown };
      return [content.msgtype, content.body, content.info];
    })).toEqual([
      ["m.video", "clip.mp4", { mimetype: "video/mp4", size: 4 }],
      ["m.image", "notes.xyz", { mimetype: "application/octet-stream", size: 4 }],
    ]);
  });

  test("a picture that cannot be read is reported and nothing is uploaded", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    const missing = join(mkdtempSync(testTmp("shore-matrix-bot-")), "missing.png");
    expect(await bot.sendImage(ROOM, missing)).toBeUndefined();
    expect(homeserver.asked("POST", "/_matrix/media/v3/upload")).toEqual([]);
    expect(warned().map((w) => [w.message, w.fields?.["path"]])).toEqual([["failed to read image", missing]]);
  });

  test("a picture the homeserver will not take is reported and not posted", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path === "/_matrix/media/v3/upload" ? { status: 413, body: { errcode: "M_TOO_LARGE", error: "too big" } } : undefined;
    const bot = await startedAt(homeserver);
    expect(await bot.sendImage(ROOM, picture())).toBeUndefined();
    expect(sent(homeserver, "send")).toEqual([]);
    expect(warned().map((w) => [w.message, w.fields?.["room_id"]])).toEqual([["failed to send image", ROOM]]);
  });
});

describe("profiles and rooms", () => {
  test("the profile takes the character's name and avatar", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await bot.setProfile("Ada", { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" });
    const [upload] = homeserver.asked("POST", "/_matrix/media/v3/upload");
    expect([upload?.contentType, [...(upload?.body ?? [])]]).toEqual(["image/webp", [1, 2, 3]]);
    expect(homeserver.asked("PUT", `${CLIENT}/profile/`).map((r) => [r.path, r.json])).toEqual([
      [`${CLIENT}/profile/${BOT}/displayname`, { displayname: "Ada" }],
      [`${CLIENT}/profile/${BOT}/avatar_url`, { avatar_url: "mxc://example.org/upload1" }],
    ]);
  });

  test("a profile without an avatar only changes the name", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    await bot.setProfile("Ada");
    expect(homeserver.asked("POST", "/_matrix/media/v3/upload")).toEqual([]);
    expect(homeserver.asked("PUT", `${CLIENT}/profile/`).map((r) => r.json)).toEqual([{ displayname: "Ada" }]);
    expect(warned()).toEqual([]);
  });

  test("a profile the homeserver refuses is reported, and the avatar is still tried", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = (r) =>
      r.path.startsWith(`${CLIENT}/profile/`) ? { status: 403, body: { errcode: "M_FORBIDDEN", error: "no" } } : undefined;
    const bot = await startedAt(homeserver);
    await bot.setProfile("Ada", { bytes: new Uint8Array([1]), mimeType: "image/png" });
    expect(warned().map((w) => w.message)).toEqual(["failed to set display name", "failed to set avatar"]);
  });

  test("a room id is used as it is, and an alias is looked up", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.aliases.set("#lobby:example.org", "!lobby:example.org");
    const bot = await startedAt(homeserver);
    expect(await bot.resolveRoom("!direct:example.org")).toBe("!direct:example.org");
    expect(homeserver.asked("GET", `${CLIENT}/directory/`)).toEqual([]);
    expect(await bot.resolveRoom("#lobby:example.org")).toBe("!lobby:example.org");
  });

  test("an alias that does not exist resolves to nothing and is reported", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await startedAt(homeserver);
    expect(await bot.resolveRoom("#nowhere:example.org")).toBeUndefined();
    expect(warned().map((w) => [w.message, w.fields?.["alias"]])).toEqual([["failed to resolve room alias", "#nowhere:example.org"]]);
  });
});

describe("downloading media", () => {
  test("media is fetched from the homeserver's authenticated store with the bot's token", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.media.set("mxc://example.org/abc", new Uint8Array([1, 2, 3]));
    const bot = await loginAt(homeserver);
    expect(await bot.downloadMedia("mxc://example.org/abc")).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    expect(homeserver.requests.map((r) => [r.method, r.path, r.query.toString(), r.authorization])).toEqual([
      ["GET", "/_matrix/client/v1/media/download/example.org/abc", "allow_redirect=true", "Bearer bot-token"],
    ]);
    expect(warned()).toEqual([]);
  });

  test("an address that is not on a homeserver is not fetched", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => ({ status: 200, bytes: new Uint8Array([9]) });
    const bot = await loginAt(homeserver);
    expect(await bot.downloadMedia(`${homeserver.url}/elsewhere.png`)).toEqual({ ok: false, reason: "failed" });
    expect(homeserver.requests).toEqual([]);
    expect(warned().map((w) => w.message)).toEqual(["media download failed"]);
  });

  test("media the homeserver refuses fails, and the refusal is reported", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await loginAt(homeserver);
    expect(await bot.downloadMedia("mxc://example.org/missing")).toEqual({ ok: false, reason: "failed" });
    expect(warned().map((w) => [w.message, w.fields])).toEqual([["media download refused", { status: 404 }]]);
  });

  test("media declared larger than an attachment may be is refused without reading it", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => ({
      status: 200,
      bytes: new Uint8Array([1]),
      headers: { "content-length": String(MAX_ATTACHMENT_BYTES + 1) },
      unfinished: true,
    });
    const bot = await loginAt(homeserver);
    expect(await bot.downloadMedia("mxc://example.org/huge")).toEqual({ ok: false, reason: "too_large" });
    expect(warned().map((w) => [w.message, w.fields])).toEqual([
      [
        "media download rejected",
        {
          reason: "too_large",
          error: `declared body is ${String(MAX_ATTACHMENT_BYTES + 1)} bytes; the maximum is ${String(MAX_ATTACHMENT_BYTES)}`,
        },
      ],
    ]);
  });

  test("media the homeserver has not started sending after thirty seconds times out", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => "never";
    const bot = await loginAt(homeserver);
    jest.useFakeTimers();
    const download = bot.downloadMedia("mxc://example.org/slow");
    const ended = settled(download);
    await turnsUntil(() => homeserver.requests.length > 0, "the download reaching the homeserver");
    jest.advanceTimersByTime(29_999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    await turnsUntil(ended, "the download timing out");
    expect(await download).toEqual({ ok: false, reason: "timed_out" });
    expect(warned().map((w) => w.message)).toEqual(["media download timed out"]);
  });

  test("media whose body stops arriving times out when its thirty seconds are up", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => ({ status: 200, bytes: new Uint8Array([1]), unfinished: true });
    const bot = await loginAt(homeserver);
    jest.useFakeTimers();
    const download = bot.downloadMedia("mxc://example.org/stalled");
    await turnsUntil(() => homeserver.requests.length > 0, "the download reaching the homeserver");
    await nextTurn();
    jest.advanceTimersByTime(30_000);
    await turnsUntil(settled(download), "the download timing out");
    expect(await download).toEqual({ ok: false, reason: "timed_out" });
  });

  test("a download cut short by stopping the bot fails rather than timing out", async () => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => "never";
    const bot = await loginAt(homeserver);
    const download = bot.downloadMedia("mxc://example.org/slow");
    await until(() => homeserver.requests.length > 0, "the download reaching the homeserver");
    bot.stop();
    expect(await within(download, "the download ending")).toEqual({ ok: false, reason: "failed" });
    expect(warned().map((w) => w.message)).toEqual(["media download failed"]);
  });

  test("a homeserver that cannot be reached fails the download", async () => {
    const homeserver = await fakeHomeserver();
    const bot = await loginAt(homeserver);
    await homeserver.close();
    expect(await bot.downloadMedia("mxc://example.org/abc")).toEqual({ ok: false, reason: "failed" });
    expect(warned().map((w) => w.message)).toEqual(["media download failed"]);
  });
});

function streamed(chunks: readonly unknown[], headers: Record<string, string> = {}): { response: Response; cancelled: () => boolean } {
  let index = 0;
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      pull(controller) {
        const chunk = chunks[index];
        index += 1;
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers },
  );
  return { response, cancelled: () => cancelled };
}

function stalled(): { response: Response; cancelled: () => boolean } {
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => {}),
      cancel() {
        cancelled = true;
      },
    }),
  );
  return { response, cancelled: () => cancelled };
}

describe("reading a media body", () => {
  test("a body is put back together from its chunks", async () => {
    const { response } = streamed([new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])]);
    expect(await readMediaResponse(response, 5)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  test("a body exactly as long as allowed, declared or not, is read whole", async () => {
    const declared = streamed([new Uint8Array([1, 2, 3, 4])], { "content-length": "4" });
    const undeclared = streamed([new Uint8Array([1, 2]), new Uint8Array([3, 4])]);
    expect([await readMediaResponse(declared.response, 4), await readMediaResponse(undeclared.response, 4)]).toEqual([
      new Uint8Array([1, 2, 3, 4]),
      new Uint8Array([1, 2, 3, 4]),
    ]);
  });

  test("a body declared longer than allowed is refused before it is read", async () => {
    const { response } = streamed([new Uint8Array([1])], { "content-length": "101" });
    expect(await rejectionOf(readMediaResponse(response, 100))).toMatchObject({
      name: "MediaDownloadError",
      reason: "too_large",
      message: "declared body is 101 bytes; the maximum is 100",
    });
  });

  test("a declared length too large to count is refused", async () => {
    const { response } = streamed([], { "content-length": "999999999999999999999999" });
    expect(await rejectionOf(readMediaResponse(response, 100))).toMatchObject({ reason: "too_large" });
  });

  test("a declared length that is not a number is ignored and the body read", async () => {
    const { response } = streamed([new Uint8Array([7])], { "content-length": "seven" });
    expect(await readMediaResponse(response, 100)).toEqual(new Uint8Array([7]));
  });

  test("a body that grows past what is allowed is refused and its stream cancelled", async () => {
    const { response, cancelled } = streamed([new Uint8Array(60), new Uint8Array(41), new Uint8Array(1)]);
    expect(await rejectionOf(readMediaResponse(response, 100))).toMatchObject({
      name: "MediaDownloadError",
      reason: "too_large",
      message: "body exceeded the 100-byte maximum",
    });
    expect(cancelled()).toBe(true);
  });

  test("a response without a body reads as empty", async () => {
    expect(await readMediaResponse(new Response(null), 100)).toEqual(new Uint8Array(0));
  });

  test("a body that yields something other than bytes is refused", async () => {
    const { response } = streamed(["text"]);
    expect(await rejectionOf(readMediaResponse(response, 100))).toMatchObject({
      message: "media response yielded non-byte data",
    });
  });

  test("a body that stalls is cancelled at its deadline", async () => {
    jest.useFakeTimers();
    const { response, cancelled } = stalled();
    const reading = readMediaResponse(response, 100, 1_000);
    const ended = settled(reading);
    jest.advanceTimersByTime(999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await rejectionOf(within(reading, "the read giving up"))).toMatchObject({
      name: "MediaDownloadError",
      reason: "timed_out",
      message: "media body was not received within 1000ms",
    });
    expect(cancelled()).toBe(true);
  });

  test("a body that fails just as its deadline passes still times out, and leaves nothing unhandled", async () => {
    jest.useFakeTimers();
    let fail: (error: Error) => void = () => {};
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          fail = (error) => controller.error(error);
        },
        pull: () => new Promise<void>(() => {}),
      }),
    );
    const reading = readMediaResponse(response, 100, 1_000);
    fail(new Error("connection reset"));
    jest.advanceTimersByTime(1_000);
    expect(await rejectionOf(within(reading, "the read giving up"))).toMatchObject({ reason: "timed_out" });
    await nextTurn();
  });

  test("a body read in time leaves no deadline running", async () => {
    jest.useFakeTimers();
    const { response } = streamed([new Uint8Array([1])]);
    await readMediaResponse(response, 100, 1_000);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("the deadline is thirty seconds unless told otherwise", async () => {
    jest.useFakeTimers();
    const { response } = stalled();
    const reading = readMediaResponse(response);
    const ended = settled(reading);
    jest.advanceTimersByTime(29_999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await rejectionOf(within(reading, "the read giving up"))).toMatchObject({ reason: "timed_out" });
  });
});

const stoppedMidway: readonly (readonly [string, (bot: MatrixBot) => Promise<unknown>, unknown])[] = [
  ["a text message", (bot) => bot.sendText(ROOM, "are you there?"), undefined],
  ["a notice", (bot) => bot.sendNotice(ROOM, "are you there?"), undefined],
  ["an edit", (bot) => bot.editText(ROOM, "$sent", "are you there?"), false],
  ["a redaction", (bot) => bot.redact(ROOM, "$sent"), undefined],
  ["a typing notice", (bot) => bot.setTyping(ROOM, true), undefined],
  ["a picture", (bot) => bot.sendImage(ROOM, picture()), undefined],
  ["a profile change", (bot) => bot.setProfile("Ada", { bytes: new Uint8Array([1]), mimeType: "image/png" }), undefined],
  ["a room alias lookup", (bot) => bot.resolveRoom("#room:example.org"), undefined],
  ["a media download", (bot) => bot.downloadMedia("mxc://example.org/picture"), { ok: false, reason: "failed" }],
];

describe("stopping", () => {
  test.each(stoppedMidway)("ends %s still in flight as failed, and hangs up on the homeserver", async (_what, ask, failure) => {
    const homeserver = await fakeHomeserver();
    homeserver.answer = () => "never";
    const bot = await loginAt(homeserver);
    const asking = ask(bot);
    await until(() => homeserver.requests.length > 0, "the request reaching the homeserver");
    bot.stop();
    expect(await within(asking, "the request ending")).toEqual(failure);
    await until(() => homeserver.hungUpOnEverything, "the bot hanging up");
  });

  test.each(stoppedMidway)("ends %s asked after the stop at once, asking nothing", async (_what, ask, failure) => {
    const homeserver = await fakeHomeserver();
    const bot = await loginAt(homeserver);
    bot.stop();
    expect(await within(ask(bot), "the request ending")).toEqual(failure);
    expect(homeserver.requests).toEqual([]);
  });
});

type SyncListener = (state: SyncState, previous: SyncState | null, data?: SyncStateData) => void;

class FakeClient {
  readonly #listeners = new Set<SyncListener>();

  on(_event: typeof ClientEvent.Sync, listener: SyncListener): void {
    this.#listeners.add(listener);
  }

  off(_event: typeof ClientEvent.Sync, listener: SyncListener): void {
    this.#listeners.delete(listener);
  }

  get listening(): number {
    return this.#listeners.size;
  }

  emit(state: SyncState, data?: SyncStateData): void {
    for (const listener of this.#listeners) listener(state, null, data);
  }

  asClient(): MatrixClient {
    return this as unknown as MatrixClient;
  }
}

function matrixError(errcode: unknown, error = "refused"): SyncStateData {
  return { error: Object.assign(new Error(error), { errcode }) };
}

describe("waiting for the first sync", () => {
  test.each([SyncState.Prepared, SyncState.Syncing])("a %s sync starts it, and nothing is left attached", async (state) => {
    jest.useFakeTimers();
    const client = new FakeClient();
    const stop = new AbortController();
    const waiting = awaitInitialSync(client.asClient(), 10_000, stop.signal);
    const ended = settled(waiting);
    client.emit(SyncState.Reconnecting);
    client.emit(SyncState.Catchup);
    await nextTurn();
    expect(ended()).toBe(false);
    client.emit(state);
    await within(waiting, "the sync starting");
    expect([client.listening, getEventListeners(stop.signal, "abort").length, jest.getTimerCount()]).toEqual([0, 0, 0]);
  });

  test("a rejected credential fails it, naming the errcode, and nothing is left attached", async () => {
    jest.useFakeTimers();
    const client = new FakeClient();
    const stop = new AbortController();
    const waiting = awaitInitialSync(client.asClient(), 10_000, stop.signal);
    client.emit(SyncState.Error, matrixError("M_UNKNOWN_TOKEN"));
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({
      message: "the homeserver rejected the Matrix credential (M_UNKNOWN_TOKEN)",
      errcode: "M_UNKNOWN_TOKEN",
    });
    expect([client.listening, getEventListeners(stop.signal, "abort").length, jest.getTimerCount()]).toEqual([0, 0, 0]);
  });

  test("a sync that stops before it starts fails it", async () => {
    const client = new FakeClient();
    const waiting = awaitInitialSync(client.asClient(), 10_000);
    client.emit(SyncState.Stopped);
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({ message: "the Matrix sync entered STOPPED" });
  });

  test("a sync that never starts gives up at its deadline, and nothing is left attached", async () => {
    jest.useFakeTimers();
    const client = new FakeClient();
    const stop = new AbortController();
    const waiting = awaitInitialSync(client.asClient(), 10_000, stop.signal);
    const ended = settled(waiting);
    jest.advanceTimersByTime(9_999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({ message: "the Matrix sync did not start within 10000ms" });
    expect([client.listening, getEventListeners(stop.signal, "abort").length]).toEqual([0, 0]);
  });

  test("a bot stopped while it waits fails it at once, and nothing is left attached", async () => {
    jest.useFakeTimers();
    const client = new FakeClient();
    const stop = new AbortController();
    const waiting = awaitInitialSync(client.asClient(), 10_000, stop.signal);
    stop.abort();
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({ message: "the Matrix bot was stopped before its sync started" });
    expect([client.listening, jest.getTimerCount()]).toEqual([0, 0]);
  });

  test("a bot already stopped does not wait at all", async () => {
    jest.useFakeTimers();
    const client = new FakeClient();
    const waiting = awaitInitialSync(client.asClient(), 10_000, AbortSignal.abort());
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({ message: "the Matrix bot was stopped before its sync started" });
    expect([client.listening, jest.getTimerCount()]).toEqual([0, 0]);
  });

  test("the deadline is a minute unless told otherwise", async () => {
    jest.useFakeTimers();
    const waiting = awaitInitialSync(new FakeClient().asClient());
    jest.advanceTimersByTime(60_000);
    expect(await rejectionOf(within(waiting, "the wait ending"))).toMatchObject({ message: "the Matrix sync did not start within 60000ms" });
  });
});

describe("watching a sync that has started", () => {
  function watched(): { client: FakeClient; faults: Error[] } {
    const client = new FakeClient();
    const faults: Error[] = [];
    watchForSyncDeath(client.asClient(), (fault) => faults.push(fault));
    return { client, faults };
  }

  test("a sync that stops is a fault with no errcode", () => {
    const { client, faults } = watched();
    client.emit(SyncState.Stopped);
    expect(faults.map((f) => [f.message, Object.hasOwn(f, "errcode"), isTerminalMatrixError(f)])).toEqual([
      ["the Matrix sync entered STOPPED", false, false],
    ]);
  });

  test("a revoked or refused credential is a terminal fault that names its errcode", () => {
    const { client, faults } = watched();
    client.emit(SyncState.Error, matrixError("M_UNKNOWN_TOKEN"));
    client.emit(SyncState.Error, matrixError("M_MISSING_TOKEN", "no token"));
    client.emit(SyncState.Error, matrixError("M_FORBIDDEN", "banned"));
    expect(faults.map((f) => [f.message, (f as { errcode?: unknown }).errcode, isTerminalMatrixError(f)])).toEqual([
      ["the homeserver rejected the Matrix credential (M_UNKNOWN_TOKEN)", "M_UNKNOWN_TOKEN", true],
      ["the Matrix sync entered ERROR: Error: no token", "M_MISSING_TOKEN", true],
      ["the Matrix sync entered ERROR: Error: banned", "M_FORBIDDEN", true],
    ]);
  });

  test("the sdk's own reconnecting is left alone, so a blip does not restart the bridge", () => {
    const { client, faults } = watched();
    client.emit(SyncState.Reconnecting);
    client.emit(SyncState.Error, { error: new Error("connection reset") });
    client.emit(SyncState.Error, matrixError("M_LIMIT_EXCEEDED"));
    client.emit(SyncState.Error, matrixError(429));
    client.emit(SyncState.Error);
    client.emit(SyncState.Catchup);
    client.emit(SyncState.Syncing);
    expect(faults).toEqual([]);
  });
});

describe("terminal Matrix errors", () => {
  test("only a missing, unknown or refused credential is terminal", () => {
    const errors = [
      Object.assign(new Error("x"), { errcode: "M_UNKNOWN_TOKEN" }),
      { errcode: "M_MISSING_TOKEN" },
      { errcode: "M_FORBIDDEN" },
      { errcode: "M_LIMIT_EXCEEDED" },
      { errcode: 401 },
      new Error("connection refused"),
      null,
      undefined,
    ];
    expect(errors.map(isTerminalMatrixError)).toEqual([true, true, true, false, false, false, false, false]);
  });
});
