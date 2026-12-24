import { describe, expect, test, afterEach } from "bun:test";
import type { ClientMessage } from "../src/protocol/client";
import type { ServerMessage } from "../src/protocol/server";
import { decodeClientMessage, rustTrim, WireError } from "../src/swp/framing";
import { type ClientInfo, type RoutedMessage, sessionMetaOf, SessionRouter } from "../src/swp/session";
import { Server } from "../src/swp/server.ts";
import { eventMatchesSession, resolveHandshakeCharacter, routeClientMessage } from "../src/swp/routing.ts";
import { MAX_TOTAL_ATTACHMENT_BYTES, AdmissionError, admitCapabilities, admitClientMessage, sanitiseRid } from "../src/swp/admission.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(characters: string[] = ["ada", "bee"]) {
  const server = new Server({
    handshake: {
      hello: () => Promise.resolve({ characters: characters.map((name) => ({ name })) }),
      select: (character) => Promise.resolve({ character, thread: null }),
      history: (selected) =>
        Promise.resolve({
          messages: [],
          previousSegment: null,
          handover: null,
          config: { active_model: "test:model" },
          selectedCharacter: selected,
          selectedThread: null,
          revision: 3,
        }),
    },
  });

  const routed: RoutedMessage[] = [];
  const routing = (async () => {
    for await (const message of server.routes()) if (message.kind !== "session_connected") routed.push(message);
  })();

  cleanups.push(async () => {
    server.stop();
    await routing;
  });

  return { server, routed };
}

describe("what the peer sends", () => {

  test("a connector cannot bypass aggregate attachment admission", async () => {
    const { server, routed } = await fixture();
    const peer = await server.attachLocal({ clientType: "bridge", clientName: "shore-bridge" });
    const events = peer.events();
    await events.next();
    const data = Buffer.alloc(MAX_TOTAL_ATTACHMENT_BYTES / 4).toString("base64");

    await peer.send({
      type: "message",
      text: "",
      stream: true,
      images: [],
      image_data: Array.from({ length: 5 }, (_, i) => ({
        filename: `${String(i)}.png`,
        data,
      })),
    });

    const rejection = await events.next();
    if (rejection.done || rejection.value.type !== "error") throw new Error("expected an error frame");
    expect(rejection.value).toMatchObject({ type: "error", code: "invalid_request" });
    expect(rejection.value.message).toContain("total");
    expect(routed).toHaveLength(0);
  });
});

const upload = (filename: string, data: string) => ({ filename, data, mime_type: "image/png" });

const message = <T,>(imageData: T[] = []) => ({
  type: "message" as const,
  text: "hello",
  stream: true,
  images: [],
  image_data: imageData,
});

describe("what a client may send", () => {
  const over = (limit: number) => "é".repeat(Math.floor(limit / 2) + 1);
  const at = (limit: number) => "x".repeat(limit);
  const hello = (capability: string) => ({ type: "hello", client_type: "tui", client_name: "t", capabilities: [capability] });
  const regen = (reason: string) => ({ type: "regen", stream: true, reason });
  const oldRegen = (guidance: string) => ({ type: "regen", stream: true, guidance });
  const tagged = (tag: string) => ({ type: "regen", stream: true, tags: [tag] });
  const withText = (text: string) => ({ ...message(), text });
  const withImage = (path: string) => ({ ...message(), images: [path] });
  const withFile = (filename: string) => message([upload(filename, "AQIDBA==")]);
  const withMime = (mime_type: string) => message([{ ...upload("a.png", "AQIDBA=="), mime_type }]);

  test.each([
    ["message text", withText, 1024 * 1024],
    ["image path", withImage, 4096],
    ["capability", hello, 128],
    ["regeneration reason", regen, 1024 * 1024],
    ["regeneration guidance from an older client", oldRegen, 1024 * 1024],
    ["regeneration tag", tagged, 256],
    ["attachment filename", withFile, 255],
    ["attachment mime type", withMime, 255],
  ] as const)("%s is held to its byte limit, counted in bytes", (_name, build, limit) => {
    expect(() => admitClientMessage(build(at(limit)))).not.toThrow();
    expect(() => admitClientMessage(build(at(limit + 1)))).toThrow(AdmissionError);
    expect(() => admitClientMessage(build(over(limit)))).toThrow(AdmissionError);
  });

  test("a field of the wrong type is refused by name, and a list's bad element by its place counting from one", () => {
    expect(() => admitClientMessage({ ...message(), images: "shot.png" })).toThrow('Request field "images" is not an array');
    expect(() => admitClientMessage({ ...message(), images: ["a.png", 42] })).toThrow('Request field "images" element 2 is not a string');
    expect(() => admitClientMessage({ ...message(), stream: "yes" })).toThrow('Request field "stream" is not a boolean');
    expect(() => admitClientMessage({ ...message(), rid: 42 })).toThrow('Request field "rid" is not a string');
  });

  test("time away is kept when it is a finite number of seconds, none or more, left out when absent, and refused otherwise", () => {
    const away = (absence_seconds: unknown) => admitClientMessage({ ...message(), absence_seconds });
    expect([away(0), away(0.5), away(30)].map((admitted) => "absence_seconds" in admitted ? admitted.absence_seconds : "none")).toEqual([0, 0.5, 30]);
    expect([away(null), away(undefined)].map((admitted) => "absence_seconds" in admitted)).toEqual([false, false]);
    for (const refused of [-1, -0.5, Infinity, Number.NaN, "30", true]) {
      expect(() => away(refused)).toThrow('Request field "absence_seconds" is not a non-negative finite number');
    }
  });

  test("a request id is kept only when it is plain ASCII without a NUL", () => {
    expect([sanitiseRid("r-1"), sanitiseRid("\u0001"), sanitiseRid("del\u007F")]).toEqual(["r-1", "\u0001", "del\u007F"]);
    expect([sanitiseRid("a\u0000b"), sanitiseRid("\u0080"), sanitiseRid("é"), sanitiseRid("🙂"), sanitiseRid(null), sanitiseRid(undefined)]).toEqual([null, null, null, null, null, null]);
  });

  test("a message type the daemon does not know is refused", () => {
    expect(() => admitClientMessage({ type: "shell", command: "rm -rf /" })).toThrow("Unknown client message type");
  });

  test("optional fields stay absent rather than arriving as something else", () => {
    expect(admitClientMessage({ type: "regen", stream: false })).toEqual({ type: "regen", stream: false });
    expect(admitClientMessage({ type: "regen", stream: false, reason: "shorter", tags: ["too long"], another_take: false })).toEqual({ type: "regen", stream: false, reason: "shorter", tags: ["too long"], another_take: false });
    expect(admitClientMessage({ type: "regen", stream: false, guidance: "shorter" }), "an older client's guidance is the reason").toEqual({ type: "regen", stream: false, reason: "shorter" });
    expect(admitClientMessage({ type: "command", name: "status" })).toEqual({ type: "command", name: "status", args: null });
    expect(admitClientMessage({ type: "command", name: "log", args: { turns: 2 } })).toEqual({ type: "command", name: "log", args: { turns: 2 } });
  });
});

describe("a message from a client that still links it to a scheduled conversation", () => {
  test("is taken without the link", () => {
    const linked = { type: "message", text: "Buy oil.", stream: false, images: [], image_data: [], responds_to: { thread: "lamp", msg_id: "m_1" } };
    const plain = { type: "message" as const, text: "Buy oil.", stream: false, images: [], image_data: [] };
    expect([decodeClientMessage(linked), admitClientMessage(linked)]).toEqual([plain, plain]);
  });
});

describe("which events a session receives", () => {
  const history = (character: string, thread: string | null) => ({ type: "history", selected_character: character, selected_thread: thread, messages: [], revision: 1 }) as unknown as ServerMessage;
  const newMessage = (character: string, thread?: string) => ({ type: "new_message", character, ...(thread === undefined ? {} : { thread }), message: {} }) as unknown as ServerMessage;
  const status = { type: "command_output", name: "status", success: true, data: null } as unknown as ServerMessage;

  test("a conversation reaches only the sessions viewing that character and thread", () => {
    expect(eventMatchesSession(history("ada", "main"), "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(history("ada", "main"), "bea", true, false, "main")).toBe(false);
    expect(eventMatchesSession(history("ada", "side"), "ada", true, false, "main")).toBe(false);
    expect(eventMatchesSession(history("ada", null), "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(history("ada", "side"), "ada", true, false, null)).toBe(true);
    expect(eventMatchesSession(newMessage("ada"), "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(newMessage("ada"), "ada", true, false, "side")).toBe(false);
    expect(eventMatchesSession(newMessage("ada", "side"), "ada", true, false, "side")).toBe(true);
    expect(eventMatchesSession(newMessage("bea", "main"), "ada", true, false, "main")).toBe(false);
  });

  test("a thread's unread count reaches every registered session, whatever character or thread it is on", () => {
    const unread = (character: string) => ({ type: "thread_unread", character, thread: "side", unread: 1 }) as unknown as ServerMessage;
    expect(eventMatchesSession(unread("ada"), "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(unread("bea"), "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(unread("bea"), null, true)).toBe(true);
    expect(eventMatchesSession(unread("bea"), "ada", false)).toBe(false);
  });

  test("what is running reaches every registered session, whatever character it is on", () => {
    const running = { type: "running_changed", work: [] } as ServerMessage;
    expect(eventMatchesSession(running, "ada", true, false, "main")).toBe(true);
    expect(eventMatchesSession(running, null, true)).toBe(true);
    expect(eventMatchesSession(running, "ada", false)).toBe(false);
  });

  test("a thread is being viewed while a session is on it, and a session on no thread is on the main one", () => {
    const router = new SessionRouter();
    const on = (id: number, character: string | null, thread: string | null) => router.registerSession({ id, character, thread, capabilities: new Set() } as unknown as Parameters<SessionRouter["registerSession"]>[0], async () => {});
    expect(router.viewing("ada", "main")).toBe(false);
    on(1, "ada", "garden");
    on(2, "bea", null);
    expect([router.viewing("ada", "garden"), router.viewing("ada", "main"), router.viewing("bea", "main"), router.viewing("bea", "garden")]).toEqual([true, false, true, false]);
    router.unregisterSession(1);
    expect(router.viewing("ada", "garden")).toBe(false);
  });

  test("an unregistered or characterless session hears only what everyone hears", () => {
    expect(eventMatchesSession({ type: "ping" }, null, false)).toBe(true);
    expect(eventMatchesSession(newMessage("ada"), "ada", false)).toBe(false);
    expect(eventMatchesSession(newMessage("ada"), null, true)).toBe(false);
    expect(eventMatchesSession(status, null, true)).toBe(false);
    expect(eventMatchesSession(status, "ada", true)).toBe(true);
    expect(eventMatchesSession(newMessage("bea"), null, true, true)).toBe(true);
    expect(eventMatchesSession({ type: "request_finished", rid: "r", outcome: "completed" } as unknown as ServerMessage, "ada", true, true)).toBe(false);
  });
});

describe("client request admission", () => {
  test("accepts and preserves a well-formed attachment", () => {
    expect(admitClientMessage(message([upload("shot.png", "AQIDBA==")]))).toEqual(
      message([upload("shot.png", "AQIDBA==")]),
    );
  });

  test("checks attachment objects even when a connector constructed the typed value", () => {
    expect(() => admitClientMessage(message([null]))).toThrow(AdmissionError);
    expect(() => admitClientMessage(message([{ filename: "x.png", data: 42 }]))).toThrow(
      /data.*is not a string/,
    );
    expect(() => admitClientMessage(message([upload("x.png", "not base64")]))).toThrow(
      /not valid base64/,
    );
    expect(() => admitClientMessage({ ...message(), image_data: "x.png" })).toThrow(AdmissionError);
    expect(() => admitClientMessage(message([upload("", "AQIDBA==")]))).toThrow(/empty filename/);
    expect(() => admitClientMessage(message([upload("x", "AQIDBA==")]))).not.toThrow();
  });

  test("an attachment sent apart is named by its upload instead of its data, never both and never neither, and has no size to check", () => {
    const id = crypto.randomUUID();
    const apart = { filename: "film.mkv", upload: id, mime_type: "video/x-matroska" };
    expect(admitClientMessage(message<unknown>([apart, { filename: "a.txt", upload: id, data: null }]))).toStrictEqual(message<unknown>([apart, { filename: "a.txt", upload: id }]) as ClientMessage);
    for (const wrong of [{ filename: "a.txt" }, { filename: "a.txt", data: null, upload: null }, { filename: "a.txt", data: "", upload: id }]) {
      expect(() => admitClientMessage(message<unknown>([wrong]))).toThrow(new AdmissionError('Attachment "a.txt" needs either its data or an upload id'));
    }
    for (const wrong of ["", "../../etc/passwd", id.toUpperCase().replace(/[0-9]/g, "A"), `${id}0`, id.slice(1), ` ${id.slice(1)}`]) {
      expect(() => admitClientMessage(message<unknown>([{ filename: "a.txt", upload: wrong }]))).toThrow(new AdmissionError('Attachment "a.txt" has an invalid upload id'));
    }
    expect(() => admitClientMessage(message<unknown>([{ filename: "a.txt", upload: 5 }]))).toThrow(/upload.*is not a string/);
  });

  test("a refused attachment is named by its place in the list, counting from one", () => {
    const fine = upload("a.png", "AQIDBA==");
    expect(() => admitClientMessage(message([fine, null]))).toThrow("Attachment 2 is not an object");
    expect(() => admitClientMessage(message([fine, upload("é".repeat(128), "AQIDBA==")]))).toThrow(/^Attachment 2 filename /);
    expect(() => admitClientMessage(message([fine, fine, upload("", "AQIDBA==")]))).toThrow("Attachment 3 has an empty filename");
  });

  test("caps attachment and capability counts", () => {
    expect(() =>
      admitClientMessage(message(Array.from({ length: 16 }, (_, i) => upload(`${String(i)}.png`, "")))),
    ).not.toThrow();
    expect(() =>
      admitClientMessage(
        message(Array.from({ length: 17 }, (_, i) => upload(`${String(i)}.png`, ""))),
      ),
    ).toThrow("Request has 17 attachments; the maximum is 16");
    expect(() => admitCapabilities(Array.from({ length: 32 }, () => "streaming"))).not.toThrow();
    expect(() => admitCapabilities(Array.from({ length: 33 }, () => "streaming"))).toThrow('Request field "capabilities" has 33 elements; the maximum is 32');
    expect(() => admitClientMessage({ type: "regen", stream: true, tags: Array.from({ length: 32 }, (_, i) => String(i)) })).not.toThrow();
    expect(() => admitClientMessage({ type: "regen", stream: true, tags: Array.from({ length: 33 }, (_, i) => String(i)) })).toThrow('Request field "tags" has 33 elements; the maximum is 32');
  });

  test("caps each decoded attachment rather than trusting base64 length vaguely", () => {
    const exact = Buffer.alloc(20 * 1024 * 1024).toString("base64");
    const over = Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64");

    expect(() => admitClientMessage(message([upload("exact.wav", exact)]))).not.toThrow();
    expect(() => admitClientMessage(message([upload("over.wav", over)]))).toThrow(
      "Attachment \"over.wav\" is 20971521 bytes; the maximum is 20971520",
    );
  });

  test("caps aggregate decoded bytes across otherwise valid attachments", () => {
    const eachBytes = MAX_TOTAL_ATTACHMENT_BYTES / 4;
    const data = Buffer.alloc(eachBytes).toString("base64");
    const four = Array.from({ length: 4 }, (_, i) => upload(`${String(i)}.png`, data));

    expect(() => admitClientMessage(message(four))).not.toThrow();
    expect(() => admitClientMessage(message([...four, upload("extra.png", "AAAA")]))).toThrow(
      /Attachments total/,
    );
  });
});

describe("wire array decoding", () => {
  const decode = (value: unknown): ClientMessage => decodeClientMessage(value);

  const shot = { filename: "shot.png", data: "AAAA" };
  for (const [label, value, refusal] of [
    ["non-array images", { ...message(), images: "shot.png" }, 'Frame field "images" is not an array'],
    ["non-string image path", { ...message(), images: ["a.png", 42] }, 'Frame field "images" element 2 is not a string'],
    ["non-boolean stream flag", { ...message(), stream: "yes" }, 'Frame field "stream" is not a boolean'],
    ["upload that is a string", message([shot, "base64"]), "Frame attachment 2 is not an object"],
    ["upload that is a number", message([shot, 5]), "Frame attachment 2 is not an object"],
    ["upload that is null", message([shot, null]), "Frame attachment 2 is not an object"],
    ["upload that is a list", message([shot, []]), "Frame attachment 2 is not an object"],
    ["upload without a filename", message([shot, { data: "AAAA" }]), "Frame attachment 2 filename is not a string"],
    ["non-string upload data", message([shot, { filename: "shot.png", data: 42 }]), "Frame attachment 2 data is not a string"],
    ["non-string upload id", message([shot, { filename: "shot.png", upload: 42 }]), "Frame attachment 2 upload is not a string"],
    ["non-string MIME type", message([shot, { ...shot, mime_type: 42 }]), "Frame attachment 2 mime_type is not a string"],
    ["non-string capability", { type: "hello", client_type: "tui", client_name: "t", capabilities: ["a", 42] }, 'Frame field "capabilities" element 2 is not a string'],
    ["hello without a client type", { type: "hello", client_name: "t" }, 'Frame is missing required field "client_type"'],
    ["hello without a client name", { type: "hello", client_type: "tui" }, 'Frame is missing required field "client_name"'],
    ["command without a name", { type: "command", rid: "r" }, 'Frame is missing required field "name"'],
    ["non-string regeneration tag", { type: "regen", stream: true, tags: [42] }, 'Frame field "tags" element 1 is not a string'],
    ["non-boolean another take", { type: "regen", stream: true, another_take: "yes" }, 'Frame field "another_take" is not a boolean'],
  ] as const) {
    test(`rejects ${label}, and says why`, () => {
      expect(() => decode(value)).toThrow(new WireError(refusal));
    });
  }

  test("a hello needs no character or thread, and an upload keeps its MIME type only when it has one", () => {
    expect(decode({ type: "hello", client_type: "web", client_name: "tab" })).toEqual({ type: "hello", client_type: "web", client_name: "tab", capabilities: [] });
    expect(decode(message([{ ...shot, mime_type: "image/png" }, { ...shot, mime_type: null }])))
      .toStrictEqual(message([{ ...shot, mime_type: "image/png" }, shot]));
  });

  test("an attachment sent apart is named by its upload, without data", () => {
    const apart = { filename: "film.mkv", upload: crypto.randomUUID() };
    expect(decode(message([{ ...apart, data: null }, { ...shot, upload: null }]))).toStrictEqual(message<unknown>([apart, shot]) as ClientMessage);
  });

  test("a stream flag sent as null is off", () => {
    expect(decode({ ...message(), stream: null })).toMatchObject({ stream: false });
  });

  test("a regeneration keeps what it was given and nothing it wasn't, and an older client's guidance is its reason", () => {
    expect(decode({ type: "regen", stream: true })).toEqual({ type: "regen", stream: true });
    expect(decode({ type: "regen", stream: true, another_take: true, reason: "shorter", tags: ["too long"] }))
      .toEqual({ type: "regen", stream: true, another_take: true, reason: "shorter", tags: ["too long"] });
    expect(decode({ type: "regen", stream: false, guidance: "warmer" })).toEqual({ type: "regen", stream: false, reason: "warmer" });
  });

  test("a message keeps its fields and fills its defaults, and fields the daemon doesn't know are ignored", () => {
    expect(decode({ type: "message", rid: "r1", text: "hi", stream: true })).toEqual({ type: "message", rid: "r1", text: "hi", stream: true, images: [], image_data: [] });
    expect(decode({ type: "message", text: "hi", stream: true, absence_seconds: 30 })).toMatchObject({ absence_seconds: 30 });
    expect(decode({ type: "cancel", extra: 1 })).toEqual({ type: "cancel" });
    expect(decode({ type: "command", rid: "r2", name: "status" })).toEqual({ type: "command", rid: "r2", name: "status", args: null });
  });

  test("anything but an object naming a known message type is refused, and says why", () => {
    expect(() => decode([])).toThrow("Frame is not a JSON object");
    expect(() => decode(null)).toThrow("Frame is not a JSON object");
    expect(() => decode({ type: "nope" })).toThrow('Unknown client message type "nope"');
    expect(() => decode({ type: "message", stream: true })).toThrow('Frame is missing required field "text"');
    expect(() => decode({ type: "message", text: 1, stream: true })).toThrow('Frame field "text" is not a string');
    expect(() => decode({ type: "message", text: "", stream: true, absence_seconds: "1" })).toThrow('Frame field "absence_seconds" is not a number');
  });

  test("text around a frame is trimmed the way the Rust client trims it", () => {
    expect(rustTrim("\u00A0 {\"type\":\"cancel\"}\r\n")).toBe('{"type":"cancel"}');
    expect(rustTrim("a b")).toBe("a b");
  });
});

describe("which character a session starts on", () => {
  test("the one asked for when it exists, else none; with none asked for, the only character there is, else none", () => {
    const two = [{ name: "ada" }, { name: "bo" }];
    expect(resolveHandshakeCharacter("bo", two)).toBe("bo");
    expect(resolveHandshakeCharacter("zed", [{ name: "ada" }])).toBeNull();
    expect(resolveHandshakeCharacter(null, [{ name: "ada" }])).toBe("ada");
    expect(resolveHandshakeCharacter(null, two)).toBeNull();
    expect(resolveHandshakeCharacter(null, [])).toBeNull();
  });
});

describe("routing what a client sends", () => {
  const client: ClientInfo = { id: 4, clientType: "web", clientName: "tab", capabilities: [], character: "ada", thread: "garden" };
  const onBo = { ...sessionMetaOf(client), selectedCharacter: "bo", selectedThread: null };

  test("a message, a regeneration, a command and a cancel go on with the session moved to the character it is on, and a second hello is answered at once", () => {
    const sent: ClientMessage = { type: "message", rid: "r1", text: "hi", stream: true, images: [] };
    expect(routeClientMessage(sent, sessionMetaOf(client), "bo")).toEqual({ action: "route", routed: { kind: "engine", msg: sent, meta: { session: onBo, rid: "r1", kind: "message" } } });
    const regen: ClientMessage = { type: "regen", stream: true };
    expect(routeClientMessage(regen, sessionMetaOf(client), "bo")).toEqual({ action: "route", routed: { kind: "engine", msg: regen, meta: { session: onBo, rid: null, kind: "regen" } } });
    const command: ClientMessage = { type: "command", rid: "r3", name: "status", args: null };
    expect(routeClientMessage(command, sessionMetaOf(client), "ada")).toEqual({ action: "route", routed: { kind: "command", cmd: command, meta: { session: sessionMetaOf(client), rid: "r3", kind: "command" } } });
    expect(routeClientMessage({ type: "cancel" }, sessionMetaOf(client), "ada")).toMatchObject({ routed: { kind: "engine", meta: { rid: null, kind: "cancel" } } });
    expect(routeClientMessage({ type: "hello", client_type: "web", client_name: "tab", capabilities: [] }, sessionMetaOf(client), "ada"))
      .toEqual({ action: "reply", reply: { type: "error", code: "protocol_error", message: "Duplicate hello" } });
  });
});

describe("the session router", () => {
  const client = (id: number, capabilities: string[] = []): ClientInfo => ({ id, clientType: "web", clientName: "tab", capabilities, character: "ada", thread: "main" });

  test("a session hears every character only when it asked to, and a session it doesn't know hears none", () => {
    const router = new SessionRouter();
    router.registerSession(client(1, ["all_characters"]), async () => {});
    router.registerSession(client(2), async () => {});
    expect([router.receivesAllCharacters(1), router.receivesAllCharacters(2), router.receivesAllCharacters(3)]).toEqual([true, false, false]);
  });

  test("an observer of requests hears them until it stops observing", () => {
    const router = new SessionRouter();
    const seen: number[] = [];
    const stop = router.observeRequests((sessionId) => { seen.push(sessionId); });
    router.reportRequest(1, { type: "ping" });
    stop();
    router.reportRequest(2, { type: "ping" });
    expect(seen).toEqual([1]);
  });

  test("selecting for a session that has gone changes nothing", () => {
    const router = new SessionRouter();
    router.setSelectedCharacter(9, "bo");
    router.setSelectedThread(9, "garden");
    expect([router.characterFor(9), router.threadFor(9), router.sessions()]).toEqual([null, null, []]);
  });
});
