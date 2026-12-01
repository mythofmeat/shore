import { afterEach, describe, expect, test } from "bun:test";

import type { ServerMessage } from "../src/protocol/ServerMessage";
import { renderCommandOutput } from "../src/connections/matrix/render.ts";
import { imageEvent, prompt, reply, startBridge, stopStartedBridges, textEvent } from "./support/matrix.ts";

const ROOM = "!room:example.org";
const OTHER = "!other:example.org";

afterEach(stopStartedBridges);

async function boundToAda(mirrorAll = true) {
  const started = await startBridge({ bound: [[ROOM, "ada"]], mirrorAll });
  return { ...started, ada: started.daemon.session("ada") };
}

describe("replies from the daemon", () => {
  test("a reply is posted to the room and remembered against its message id", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "hello" }));
    expect(bot.posted).toEqual([{ kind: "text", room: ROOM, id: "$posted1", body: "hello" }]);
    expect(events.byMsgId("m1")).toEqual({
      msgId: "m1",
      roomId: ROOM,
      eventId: "$posted1",
      origin: "assistant",
      content: "hello",
    });
  });

  test("a reply without a message id, or one the homeserver refused, is not remembered", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "", content: "anonymous" }));
    bot.refusesSends = true;
    await ada.say(reply({ msg_id: "m2", content: "refused" }));
    expect([bot.texts(ROOM), events.latestReplyInRoom(ROOM), events.byMsgId("m2")]).toEqual([
      ["anonymous"],
      undefined,
      undefined,
    ]);
  });

  test("each character's replies go to the room bound to it", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"], [OTHER, "bee"]] });
    await daemon.session("bee").say(reply({ character: "bee", content: "from bee" }));
    expect(bot.posted).toEqual([{ kind: "text", room: OTHER, id: "$posted1", body: "from bee" }]);
  });

  test("a regenerated reply replaces the previous one in place", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "first try" }));
    await ada.say(reply({ msg_id: "m1", content: "second try", alt_count: 2 }));
    expect(bot.posted).toEqual([
      { kind: "text", room: ROOM, id: "$posted1", body: "first try" },
      { kind: "edit", room: ROOM, of: "$posted1", body: "second try" },
    ]);
    expect(events.byMsgId("m1")).toEqual({
      msgId: "m1",
      roomId: ROOM,
      eventId: "$posted1",
      origin: "assistant",
      content: "second try",
    });
  });

  test("a reply with a single alternative is posted as a new message", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "one" }));
    await ada.say(reply({ msg_id: "m2", content: "two", alt_count: 1 }));
    expect(bot.texts(ROOM)).toEqual(["one", "two"]);
  });

  test("an autonomous message is always posted as a new message", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "one" }));
    await ada.say(reply({ msg_id: "m2", content: "unprompted", alt_count: 2, origin: "autonomous" }));
    expect(bot.texts(ROOM)).toEqual(["one", "unprompted"]);
  });

  test("a regenerated reply replaces the message with its id, not just the latest one", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "one" }));
    await ada.say(reply({ msg_id: "m2", content: "two" }));
    await ada.say(reply({ msg_id: "m1", content: "one again", alt_count: 2 }));
    expect(bot.posted.at(-1)).toEqual({ kind: "edit", room: ROOM, of: "$posted1", body: "one again" });
  });

  test("a regenerated reply with an unknown id replaces the room's latest reply and takes over its event", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "draft" }));
    await ada.say(reply({ msg_id: "m9", content: "final", alt_count: 3 }));
    expect(bot.posted.at(-1)).toEqual({ kind: "edit", room: ROOM, of: "$posted1", body: "final" });
    expect([events.byMsgId("m9")?.eventId, events.byMsgId("m1")]).toEqual(["$posted1", undefined]);
  });

  test("a regenerated reply without an id still replaces the room's latest reply", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "draft" }));
    await ada.say(reply({ msg_id: "", content: "final", alt_count: 2 }));
    expect(bot.posted.at(-1)).toEqual({ kind: "edit", room: ROOM, of: "$posted1", body: "final" });
    expect(events.byMsgId("m1")?.content).toBe("draft");
  });

  test("a regenerated reply with nothing to replace is posted as a new message", async () => {
    const { bot, failures, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "fresh", alt_count: 2 }));
    expect([bot.posted, failures()]).toEqual([[{ kind: "text", room: ROOM, id: "$posted1", body: "fresh" }], []]);
  });

  test("a regenerated reply whose edit the homeserver refuses is posted as a new message", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "one" }));
    bot.refusesEdits = true;
    await ada.say(reply({ msg_id: "m1", content: "two", alt_count: 2 }));
    expect(bot.texts(ROOM)).toEqual(["one", "two"]);
    expect(events.byMsgId("m1")?.eventId).toBe("$posted2");
  });

  test("pictures attached to a reply follow it, captioned by their caption or else their name", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(
      reply({
        content: "look",
        images: [{ path: "/pics/a.png", caption: "a cat" }, { path: "/pics/b.png", name: "b.png" }, { path: "" }],
      }),
    );
    expect(bot.posted).toEqual([
      { kind: "text", room: ROOM, id: "$posted1", body: "look" },
      { kind: "image", room: ROOM, id: "$posted2", path: "/pics/a.png", caption: "a cat" },
      { kind: "image", room: ROOM, id: "$posted3", path: "/pics/b.png", caption: "b.png" },
    ]);
  });

  test("pictures attached to a regenerated reply follow the edit", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(reply({ msg_id: "m1", content: "one" }));
    await ada.say(reply({ msg_id: "m1", content: "two", alt_count: 2, images: [{ path: "/pics/c.png" }] }));
    expect(bot.posted).toEqual([
      { kind: "text", room: ROOM, id: "$posted1", body: "one" },
      { kind: "edit", room: ROOM, of: "$posted1", body: "two" },
      { kind: "image", room: ROOM, id: "$posted2", path: "/pics/c.png", caption: undefined },
    ]);
  });

  test("thinking is quoted above the reply when the room shows it", async () => {
    const { bot, prefs, ada } = await boundToAda();
    prefs.set(ROOM, "thinking", true);
    await ada.say(
      reply({
        content: "answer",
        content_blocks: [
          { type: "thinking", thinking: "first\nsecond" },
          { type: "text", text: "answer" },
          { type: "thinking", thinking: "  " },
          { type: "thinking", thinking: "third" },
        ],
      }),
    );
    await ada.say(reply({ content: "plain" }));
    await ada.say(reply({ content: "one thought", content_blocks: [{ type: "thinking", thinking: "only" }] }));
    expect(bot.texts(ROOM)).toEqual(["> first\n> second\n> \n> third\n\nanswer", "plain", "> only\n\none thought"]);
  });

  test("thinking stays hidden when the room doesn't show it", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(reply({ content: "answer", content_blocks: [{ type: "thinking", thinking: "hmm" }] }));
    expect(bot.texts(ROOM)).toEqual(["answer"]);
  });
});

describe("prompts the daemon echoes", () => {
  test("a message sent from the room is not echoed back, and is remembered against its message id", async () => {
    const { bot, events, ada } = await boundToAda();
    await bot.hear(textEvent(ROOM, "hello", "$hello"));
    await ada.say(prompt("hello", "u1"));
    expect([bot.posted, events.byMsgId("u1")]).toEqual([
      [],
      { msgId: "u1", roomId: ROOM, eventId: "$hello", origin: "matrix_user", content: "hello" },
    ]);
  });

  test("an echo without a message id is still swallowed but not remembered", async () => {
    const { bot, events, ada } = await boundToAda();
    await bot.hear(textEvent(ROOM, "hello", "$hello"));
    await ada.say(prompt("hello", ""));
    expect([bot.posted, events.byEventId("$hello")]).toEqual([[], undefined]);
  });

  test("a prompt typed in another client is quoted in the room and remembered", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(prompt("from the terminal\nsecond line\n", "u1"));
    expect(bot.posted).toEqual([
      { kind: "notice", room: ROOM, id: "$posted1", body: "> 👤 from the terminal\n> second line" },
    ]);
    expect(events.byMsgId("u1")).toEqual({
      msgId: "u1",
      roomId: ROOM,
      eventId: "$posted1",
      origin: "mirrored_user",
      content: "from the terminal\nsecond line\n",
    });
  });

  test("an empty prompt typed elsewhere is quoted as just the speaker", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say(prompt("", "u1"));
    await ada.say(prompt("\n", "u2"));
    expect(bot.notices(ROOM)).toEqual(["> 👤", "> 👤"]);
  });

  test("a mirrored prompt without a message id, or that the homeserver refused, is not remembered", async () => {
    const { bot, events, ada } = await boundToAda();
    await ada.say(prompt("no id", ""));
    bot.refusesSends = true;
    await ada.say(prompt("refused", "u2"));
    expect([bot.notices(ROOM), events.byEventId("$posted1"), events.byMsgId("u2")]).toEqual([
      ["> 👤 no id"],
      undefined,
      undefined,
    ]);
  });

  test("prompts typed elsewhere are not mirrored when mirroring is off", async () => {
    const { bot, ada } = await boundToAda(false);
    await ada.say(prompt("from the terminal", "u1"));
    expect(bot.posted).toEqual([]);
  });

  test("an echo is matched only in its own room and only by its exact text", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"], [OTHER, "bee"]] });
    await bot.hear(textEvent(ROOM, "same words", "$same"));
    await daemon.session("bee").say(prompt("same words", "u1"));
    await daemon.session("ada").say(prompt("other words", "u2"));
    await daemon.session("ada").say(prompt("same words", "u3"));
    expect(bot.posted).toEqual([
      { kind: "notice", room: OTHER, id: "$posted1", body: "> 👤 same words" },
      { kind: "notice", room: ROOM, id: "$posted2", body: "> 👤 other words" },
    ]);
  });

  test("each message sent from the room swallows one echo", async () => {
    const { bot, ada } = await boundToAda();
    await bot.hear(textEvent(ROOM, "a", "$a"));
    await bot.hear(textEvent(ROOM, "b", "$b"));
    await ada.say(prompt("a", "u1"));
    await ada.say(prompt("b", "u2"));
    await ada.say(prompt("a", "u3"));
    expect(bot.notices(ROOM)).toEqual(["> 👤 a"]);
  });

  test("only the last 32 messages sent from the room wait for their echo", async () => {
    const { bot, ada } = await boundToAda();
    for (let i = 0; i < 33; i += 1) await bot.hear(textEvent(ROOM, `message ${i}`, `$m${i}`));
    await ada.say(prompt("message 0", "u0"));
    await ada.say(prompt("message 1", "u1"));
    expect(bot.notices(ROOM)).toEqual(["> 👤 message 0"]);
  });

  test("a picture's caption is matched to its echo like a message", async () => {
    const { bot, events, ada } = await boundToAda();
    bot.media.set("mxc://example.org/dog", { ok: true, bytes: new Uint8Array([4]) });
    await bot.hear(imageEvent(ROOM, { url: "mxc://example.org/dog", body: "holiday/dog.jpg", eventId: "$dog" }));
    await ada.say(prompt("holiday/dog.jpg", "u1"));
    expect([bot.posted, events.byMsgId("u1")?.eventId]).toEqual([[], "$dog"]);
  });
});

describe("what else the daemon says", () => {
  test("typing shows while a reply streams and stops when it ends", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say({ type: "stream_start", regen: false });
    await ada.say({ type: "stream_chunk", text: "he", content_type: "text" });
    await ada.say({
      type: "stream_end",
      content: "hello",
      metadata: {
        tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 },
        timing: { total_ms: 1, ttft_ms: 1 },
        model: "test:model",
      },
      is_final: true,
    });
    expect(bot.posted).toEqual([
      { kind: "typing", room: ROOM, typing: true },
      { kind: "typing", room: ROOM, typing: true },
      { kind: "typing", room: ROOM, typing: false },
    ]);
  });

  test("errors and warnings are posted as notices", async () => {
    const { bot, ada } = await boundToAda();
    const frames: ServerMessage[] = [
      { type: "error", code: "busy", message: "try later" },
      {
        type: "usage_warning",
        budget: "daily",
        message: "Spending is high",
        current_cost: 1.234,
        cost_limit: 5,
        percent_used: 0.9,
        crossed_warn_at: [0.8],
        period: "day",
        period_start: "2026-08-08T00:00:00Z",
        reset_at: "2026-08-09T00:00:00Z",
        reset_at_display: "tomorrow",
      },
      {
        type: "plan_limit_warning",
        window: "five_hour",
        limit: "five_hour",
        message: "Plan limit near",
        percent_used: 0.9,
        crossed_warn_at: [0.9],
        limit_at: 1,
        over_limit: false,
        resets_at: "2026-08-08T05:00:00Z",
        resets_at_display: "at five",
      },
      { type: "provider_warning", message: "Provider is slow" },
      { type: "cache_warning", expected_tokens: 100, message: "cache missed" },
      {
        type: "provider_fallback_warning",
        provider: "anthropic",
        from_key: "main",
        to_key: "spare",
        kind: "rate_limit",
        status: 429,
        message: "rate limited",
      },
      {
        type: "provider_fallback_warning",
        provider: "anthropic",
        from_key: "main",
        to_key: "spare",
        kind: "network",
        status: null,
        message: "offline",
      },
      {
        type: "provider_fallback_warning",
        provider: "anthropic",
        from_key: "main",
        to_key: "spare",
        kind: "network",
        message: "offline",
      },
    ];
    for (const frame of frames) await ada.say(frame);
    expect(bot.notices(ROOM)).toEqual([
      "busy: try later",
      "⚠️ Spending is high — $1.23 of $5.00 (90%) this day",
      "⚠️ Plan limit near",
      "⚠️ Provider is slow",
      "⚠️ cache: cache missed",
      "⚠️ provider `anthropic`: key **main** failed (rate_limit, HTTP 429) — now using **spare**",
      "⚠️ provider `anthropic`: key **main** failed (network) — now using **spare**",
      "⚠️ provider `anthropic`: key **main** failed (network) — now using **spare**",
    ]);
  });

  test("a command's answer that nobody in the room asked for is still shown", async () => {
    const { bot, ada } = await boundToAda();
    await ada.say({ type: "command_output", name: "usage", data: { total: 1 } });
    expect(bot.notices(ROOM)).toEqual([renderCommandOutput("usage", { total: 1 })]);
  });

  test("frames the room has no use for post nothing", async () => {
    const { bot, failures, ada } = await boundToAda();
    await ada.say({ type: "ping" });
    await ada.say({ type: "phase", phase: "thinking" });
    expect([bot.posted, failures()]).toEqual([[], []]);
  });
});
