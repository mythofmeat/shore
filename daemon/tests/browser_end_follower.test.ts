import { describe, expect, test } from "bun:test";
import { EndFollower } from "../src/browser/chat/end_follower.ts";
import { replyKeys } from "../src/browser/chat/transcript.ts";
import type { Message } from "../src/protocol/types.ts";

const at = (top: number, scrollHeight = 1000, clientHeight = 400) => ({
  scrollHeight, clientHeight,
  get scrollTop() { return top; },
  set scrollTop(next: number) { top = Math.min(next, scrollHeight - clientHeight); },
});

function atEnd(): EndFollower {
  const end = new EndFollower();
  end.keep(at(600));
  end.scrolled(at(600));
  return end;
}

describe("following the end of a thread", () => {
  test("it keeps to the end as the thread grows and as the room for it changes", () => {
    const end = atEnd();
    for (const box of [at(600, 1300), at(900, 1300, 200), at(800, 1000, 200)]) {
      end.keep(box);
      expect([box.scrollTop, end.away(box)]).toEqual([box.scrollHeight - box.clientHeight, false]);
    }
  });

  test("any scroll up lets go, even one seen only as the thread grows, and coming back down near the end takes hold again", () => {
    const end = atEnd();
    end.scrolled(at(590));
    expect(end.following).toBe(false);
    end.scrolled(at(560));
    end.scrolled(at(570));
    expect(end.following, "down to within 80 pixels").toBe(true);
    const missed = atEnd();
    const grown = at(580, 1200);
    missed.keep(grown);
    expect([grown.scrollTop, missed.following, missed.away(grown)]).toEqual([580, false, true]);
    missed.scrolled(at(700, 1200));
    expect(missed.following).toBe(false);
  });

  test("the thread or the room for it changing size isn't the user scrolling", () => {
    const shrunk = atEnd();
    shrunk.scrolled(at(500, 900));
    const roomier = atEnd();
    roomier.scrolled(at(400, 1000, 600));
    const grew = atEnd();
    grew.scrolled(at(600, 1600));
    expect([shrunk.following, roomier.following, grew.following]).toEqual([true, true, true]);
  });

  test("opening something tall lets go, and something short doesn't", () => {
    const end = atEnd();
    end.opened(at(600, 1079));
    expect(end.following).toBe(true);
    end.opened(at(600, 1080));
    expect(end.following).toBe(false);
  });
});

describe("the row a reply keeps", () => {
  const message = (msg_id: string, role: "user" | "assistant" = "assistant"): Message => ({ msg_id, role, content: msg_id, content_blocks: [], images: [], timestamp: "" });
  const stream = (key: string, msgId: string | null, after?: string) => ({ key, msgId, after });

  test("a saved reply has its stream's key, once it is saved", () => {
    const asked = [message("u1", "user")];
    expect([...replyKeys(new Map(), [stream("s1", null, "u1")], asked)]).toEqual([]);
    expect([...replyKeys(new Map(), [stream("s1", null, "u1")], [...asked, message("a1")])]).toEqual([["a1", "s1"]]);
  });

  test("a reply written again takes the newer stream's key and keeps it, and no two replies share one", () => {
    const talk = [message("u1", "user"), message("a1")];
    const streams = [stream("s1", "a1", "u1"), stream("s2", "a1", "a1")];
    const once = replyKeys(new Map([["a1", "s1"]]), streams, talk);
    const twice = replyKeys(once, streams, talk);
    expect([[...once], [...twice]]).toEqual([[["a1", "s2"]], [["a1", "s2"]]]);
    expect([...replyKeys(new Map([["a1", "s1"]]), [stream("s1", null, "u1")], [...talk, message("a2")])], "a stream already placed isn't given to a later reply").toEqual([["a1", "s1"]]);
  });
});
