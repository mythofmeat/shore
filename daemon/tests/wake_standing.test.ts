import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { ConversationEngine } from "../src/engine/conversation.ts";
import type { Message } from "../src/engine/types.ts";
import { wakeStanding } from "../src/engine/wake_standing.ts";
import { testTmp } from "./support/tmp.ts";

let made = 0;

function message(role: Message["role"], content: string, more: Partial<Message> = {}): Message {
  made += 1;
  return { msg_id: `m_${String(made)}`, role, content, images: [], content_blocks: content === "" ? [] : [{ type: "text", text: content }], timestamp: "2026-11-18T14:30:00.000Z", ...more };
}

const opener = message("user", "Water the beans", { origin: "autonomous" });
const note = message("system", "Shore stopped partway through replying.");
const asks = message("assistant", "", { content_blocks: [{ type: "tool_use", id: "t", name: "read", input: {} }] });
const result = message("user", "", { content_blocks: [{ type: "tool_result", tool_use_id: "t", content: "dry" }] });
const reply = message("assistant", "Watered.");
const broken = message("assistant", "Wat", { failed: "no internet" });
const user = message("user", "Hello?");

test("a wake's thread stands by how far the character got in it", () => {
  const cases: [string, Message[]][] = [
    ["unopened", []], ["unopened", [note]], ["unopened", [user]],
    ["unanswered", [opener]], ["unanswered", [opener, note]], ["unanswered", [opener, user]],
    ["cut_off", [opener, broken]], ["cut_off", [opener, asks]], ["cut_off", [opener, asks, result]], ["cut_off", [opener, asks, result, note]], ["cut_off", [opener, reply, user]],
    ["answered", [opener, reply]], ["answered", [opener, asks, result, reply, note]], ["answered", [opener, message("assistant", "")]],
  ];
  expect(cases.map(([, messages]) => wakeStanding(messages))).toEqual(cases.map(([standing]) => standing) as ReturnType<typeof wakeStanding>[]);
});

test("another wake rewords the opening nobody has answered, and leaves a thread the character has written in as it is", async () => {
  const root = testTmp(`wake-standing-${crypto.randomUUID()}`);
  await mkdir(join(root, "ada", "threads", "beans"), { recursive: true });
  const engine = await ConversationEngine.load("ada", root, () => {}, "beans");
  expect(await engine.readyForAnotherWake("Late")).toBe("unopened");
  expect(engine.messages()).toEqual([]);
  await engine.appendMessage(opener);
  expect(await engine.readyForAnotherWake("Water the beans, late")).toBe("unanswered");
  expect(engine.messages().map(({ msg_id, content, origin }) => ({ msg_id, content, origin }))).toEqual([{ msg_id: opener.msg_id, content: "Water the beans, late", origin: "autonomous" }]);
  await engine.appendMessage(broken);
  expect(await engine.readyForAnotherWake("Later still")).toBe("cut_off");
  expect(engine.messages().map((each) => each.content)).toEqual(["Water the beans, late", "Wat"]);
});
