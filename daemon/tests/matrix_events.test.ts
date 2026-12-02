import { describe, expect, test } from "bun:test";

import { normalizeEvent, sanitizeFilename, type RawEvent } from "../src/connections/matrix/events.ts";

const ROOM = "!room:example.org";
const BOT = "@shore:example.org";
const HUMAN = "@human:example.org";

function seen(raw: RawEvent) {
  return normalizeEvent(raw, ROOM, BOT);
}

function message(content: Record<string, unknown>, extra: RawEvent = {}): RawEvent {
  return { type: "m.room.message", event_id: "$ev", sender: HUMAN, content, ...extra };
}

function edit(fresh: unknown): RawEvent {
  return message({
    msgtype: "m.text",
    body: "* fixed",
    "m.new_content": fresh,
    "m.relates_to": { rel_type: "m.replace", event_id: "$original" },
  });
}

function reaction(relates: unknown): RawEvent {
  return { type: "m.reaction", event_id: "$ev", sender: HUMAN, content: { "m.relates_to": relates } };
}

describe("Matrix events the bridge listens to", () => {
  test("a text message becomes a message from its sender", () => {
    expect([seen(message({ msgtype: "m.text", body: "hi" })), seen(message({ msgtype: "m.text" }))]).toEqual([
      { kind: "message", roomId: ROOM, sender: HUMAN, eventId: "$ev", text: "hi" },
      { kind: "message", roomId: ROOM, sender: HUMAN, eventId: "$ev", text: "" },
    ]);
  });

  test("the bot's own events, and events without a sender, are ignored", () => {
    const text = { msgtype: "m.text", body: "hi" };
    expect([seen(message(text, { sender: BOT })), seen({ type: "m.room.message", event_id: "$ev", content: text })]).toEqual([
      undefined,
      undefined,
    ]);
  });

  test("messages that are neither text nor pictures, and events of other types, are ignored", () => {
    expect([
      seen(message({ msgtype: "m.notice", body: "hi" })),
      seen(message({ msgtype: "m.emote", body: "waves" })),
      seen(message({ body: "hi" })),
      seen({ type: "m.room.member", sender: HUMAN, content: { membership: "join" } }),
      seen({ sender: HUMAN }),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("a message without an event id is ignored", () => {
    expect(seen({ type: "m.room.message", sender: HUMAN, content: { msgtype: "m.text", body: "hi" } })).toBeUndefined();
  });

  test("a picture becomes an image with its address, its file name and its type", () => {
    expect([
      seen(message({ msgtype: "m.image", body: "cat.png", url: "mxc://example.org/cat", info: { mimetype: "image/png" } })),
      seen(message({ msgtype: "m.image", body: "cat.png", url: "mxc://example.org/cat" })),
      seen(message({ msgtype: "m.image", body: "cat.png" })),
    ]).toEqual([
      {
        kind: "image",
        roomId: ROOM,
        sender: HUMAN,
        eventId: "$ev",
        url: "mxc://example.org/cat",
        body: "cat.png",
        mimeType: "image/png",
      },
      {
        kind: "image",
        roomId: ROOM,
        sender: HUMAN,
        eventId: "$ev",
        url: "mxc://example.org/cat",
        body: "cat.png",
        mimeType: undefined,
      },
      undefined,
    ]);
  });

  test("an edit becomes an edit of the original event carrying the new text", () => {
    expect(seen(edit({ msgtype: "m.text", body: "fixed" }))).toEqual({
      kind: "edit",
      roomId: ROOM,
      sender: HUMAN,
      targetEventId: "$original",
      newText: "fixed",
    });
  });

  test("edits without new text, or whose new content isn't text, are ignored", () => {
    expect([
      seen(edit(undefined)),
      seen(edit("fixed")),
      seen(edit({ msgtype: "m.text" })),
      seen(edit({ msgtype: "m.notice", body: "fixed" })),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("a message related to another in some other way than a replacement is an ordinary message", () => {
    const related = (relates: unknown) => seen(message({ msgtype: "m.text", body: "hi", "m.relates_to": relates }));
    const ordinary = { kind: "message", roomId: ROOM, sender: HUMAN, eventId: "$ev", text: "hi" } as const;
    expect([
      related({ rel_type: "m.thread", event_id: "$root" }),
      related({ "m.in_reply_to": { event_id: "$earlier" } }),
      related({ rel_type: "m.replace" }),
      related(null),
      related(["m.replace"]),
    ]).toEqual([ordinary, ordinary, ordinary, ordinary, ordinary]);
  });

  test("a reaction becomes a reaction to its target with its key", () => {
    expect(seen(reaction({ rel_type: "m.annotation", event_id: "$target", key: "🔁" }))).toEqual({
      kind: "reaction",
      roomId: ROOM,
      sender: HUMAN,
      targetEventId: "$target",
      key: "🔁",
    });
  });

  test("a reaction without a target or a key is ignored", () => {
    expect([
      seen(reaction(undefined)),
      seen(reaction(null)),
      seen(reaction({ rel_type: "m.annotation", key: "🔁" })),
      seen(reaction({ rel_type: "m.annotation", event_id: "$target" })),
      seen(reaction({ rel_type: "m.annotation", event_id: "$target", key: 5 })),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("a redaction names the event it removes, whether that is given on the event or in its content", () => {
    expect([
      seen({ type: "m.room.redaction", sender: HUMAN, redacts: "$old" }),
      seen({ type: "m.room.redaction", sender: HUMAN, content: { redacts: "$older" } }),
      seen({ type: "m.room.redaction", sender: HUMAN, content: {} }),
    ]).toEqual([
      { kind: "redaction", roomId: ROOM, sender: HUMAN, redacts: "$old" },
      { kind: "redaction", roomId: ROOM, sender: HUMAN, redacts: "$older" },
      undefined,
    ]);
  });
});

describe("file names for pictures sent from Matrix", () => {
  test("a picture's file name is the last part of its path, trimmed", () => {
    expect(["cat.png", "holiday/dog.jpg", "C:\\pics\\fox.gif", "  owl.webp  ", "..."].map(sanitizeFilename)).toEqual([
      "cat.png",
      "dog.jpg",
      "fox.gif",
      "owl.webp",
      "...",
    ]);
  });

  test("a picture whose path leaves no usable name is called image", () => {
    expect(["", "   ", ".", "..", "pics/", "pics/.."].map(sanitizeFilename)).toEqual([
      "image",
      "image",
      "image",
      "image",
      "image",
      "image",
    ]);
  });
});
