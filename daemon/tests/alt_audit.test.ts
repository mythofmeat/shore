import { describe, expect, test } from "bun:test";

import { auditAlternatives, describeAlternativeDefects } from "../src/engine/alt_audit.ts";
import type { ContentBlock, Message, MessageAlternative } from "../src/engine/types.ts";

const AT = "2026-10-30T12:00:00.000Z";
const text = (value: string): ContentBlock => ({ type: "text", text: value });
const thought = (signed: Partial<Extract<ContentBlock, { type: "thinking" }>> = {}): ContentBlock => ({ type: "thinking", thinking: "hmm", ...signed });
const redacted: ContentBlock = { type: "redacted_thinking", data: "sealed" };
const use: ContentBlock = { type: "tool_use", id: "t1", name: "activity", input: {} };

const alt = (blocks: ContentBlock[], content = ""): MessageAlternative => ({ content, images: [], content_blocks: blocks, timestamp: AT });

function reply(id: string, alternatives: MessageAlternative[], shown: ContentBlock[] = [text("shown")]): Message {
  return { msg_id: id, role: "assistant", content: "shown", images: [], content_blocks: shown, alternatives, timestamp: AT };
}

const kinds = (messages: Message[]): string[] => auditAlternatives(messages).map((defect) => `${defect.msg_id}#${String(defect.alt_index)} ${defect.kind}`);

describe("checking a reply's stored alternatives", () => {
  test("thinking that can be sent back, whether signed, carrying its details or its reasoning, or redacted, is sound", () => {
    expect(kinds([reply("a", [
      alt([thought({ signature: "sig" }), text("one")]),
      alt([thought({ reasoning_details: [] }), text("two")]),
      alt([thought({ reasoning_content: "because" }), text("three")]),
      alt([redacted, text("four")]),
      alt([thought(), thought({ signature: "sig" }), text("five")]),
    ])])).toEqual([]);
  });

  test("an alternative whose only thinking can't be sent back is reported, and so is one that lost the thinking its siblings have", () => {
    expect(kinds([reply("a", [alt([thought(), text("one")]), alt([text("two")])])])).toEqual(["a#0 thinking_without_signature", "a#1 thinking_lost"]);
    expect(kinds([reply("b", [alt([redacted, text("one")]), alt([text("two")])])])).toEqual(["b#1 thinking_lost"]);
    expect(kinds([reply("c", [alt([text("one")])], [thought({ signature: "sig" }), text("shown")])])).toEqual(["c#0 thinking_lost"]);
    expect(kinds([reply("d", [alt([text("one")]), alt([use])])])).toEqual([]);
  });

  test("an alternative with nothing in it is reported as empty and nothing else, while one with only a call or only text kept outside blocks is not", () => {
    expect(kinds([reply("a", [alt([]), alt([thought({ signature: "sig" }), text("two")])])])).toEqual(["a#0 empty"]);
    expect(kinds([reply("b", [alt([use]), alt([], "said before blocks were kept")])])).toEqual([]);
  });

  test("a reply with a single alternative is checked too, and one with none, or a user's turn, has nothing to report", () => {
    expect(kinds([reply("a", [alt([])])])).toEqual(["a#0 empty"]);
    expect(kinds([
      { msg_id: "q", role: "user", content: "hi", images: [], content_blocks: [text("hi")], timestamp: AT },
      { ...reply("b", []), content_blocks: [thought()] },
    ])).toEqual([]);
  });
});

describe("reporting damaged alternatives", () => {
  test("the report counts the alternatives and each kind of damage", () => {
    const defects = auditAlternatives([
      reply("a", [alt([]), alt([thought()])]),
      reply("b", [alt([]), alt([text("fine")]), alt([redacted, text("sealed")])]),
    ]);
    expect(describeAlternativeDefects("/data/active.jsonl", defects)).toBe(
      "shore: 4 stored alternative(s) in /data/active.jsonl are structurally incomplete (empty=2, thinking_without_signature=1, thinking_lost=1); " +
        "a lost signature cannot be recovered, but selecting one of these will replay a turn without its reasoning",
    );
    expect(describeAlternativeDefects("/data/active.jsonl", [])).toBeUndefined();
  });
});
