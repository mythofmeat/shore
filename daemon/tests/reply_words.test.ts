import { describe, expect, test } from "bun:test";

import { normalizeMessage } from "../src/engine/message_store.ts";
import { replyWithWords } from "../src/engine/reply_words.ts";
import type { ContentBlock, Message, Role } from "../src/engine/types.ts";
import { required } from "../src/util/required.ts";

const CALL = "[call]";

function message(role: Role, blocks: ContentBlock[]): Message {
  return normalizeMessage({ msg_id: crypto.randomUUID(), role, content: "", images: [], content_blocks: blocks, timestamp: "2026-08-27T00:00:00Z" });
}

function reply(...written: string[]): Message[] {
  return written.flatMap((round, at): Message[] => {
    const id = `t${String(at)}`;
    const words = round.replace(CALL, "");
    const said: ContentBlock[] = words === "" ? [] : [{ type: "text", text: words }];
    if (!round.includes(CALL)) return [message("assistant", said)];
    return [message("assistant", [...said, { type: "tool_use", id, name: "bash", input: {} }]), message("user", [{ type: "tool_result", tool_use_id: id, content: "ok" }])];
  });
}

function rounds(messages: readonly Message[]): string[] {
  return messages.filter((each) => each.role === "assistant").map((each) => each.content_blocks.map((block) => block.type === "text" ? block.text : CALL).join(""));
}

const LOOK = "Let me look.";
const DRY = "The bed by the wall is dry.\nI'll water it now.";
const DONE = "Done.\n\nThe beans go in the south bed.";
const WORDS = [LOOK, DRY, DONE].join("\n");
const watering = (): Message[] => reply(`${LOOK}${CALL}`, `${DRY}${CALL}`, DONE);

describe("the words of a reply that called tools, edited as one text", () => {
  test.each<[string, string, string[]]>([
    ["a change after the last call", WORDS.replace("south", "north"), [`${LOOK}${CALL}`, `${DRY}${CALL}`, DONE.replace("south", "north")]],
    ["a change before the first call", WORDS.replace("look", "see"), [`Let me see.${CALL}`, `${DRY}${CALL}`, DONE]],
    ["a change in every part", WORDS.replace("look", "see").replace("dry", "too dry").replace("south", "north"), [`Let me see.${CALL}`, `${DRY.replace("dry", "too dry")}${CALL}`, DONE.replace("south", "north")]],
    ["the opening taken out, and a change in what follows it", WORDS.replace(`${LOOK}\n`, "").replace("The bed ", "The beds "), [CALL, `${DRY.replace("The bed ", "The beds ")}${CALL}`, DONE]],
    ["the words between two calls taken out", [LOOK, DONE].join("\n"), [`${LOOK}${CALL}`, CALL, DONE]],
    ["a line added at the start", `Hello!\n${WORDS}`, [`Hello!\n${LOOK}${CALL}`, `${DRY}${CALL}`, DONE]],
    ["a line added after the opening", WORDS.replace(LOOK, `${LOOK}\nOne moment.`), [`${LOOK}\nOne moment.${CALL}`, `${DRY}${CALL}`, DONE]],
    ["a line added at the end", `${WORDS}\nAnything else?`, [`${LOOK}${CALL}`, `${DRY}${CALL}`, `${DONE}\nAnything else?`]],
    ["blank lines added between the parts", [LOOK, "", DRY, "", DONE].join("\n"), [`${LOOK}${CALL}`, `${DRY}${CALL}`, DONE]],
    ["a line for each line it had", "a\nb\nc\nd\ne\nf", [`a${CALL}`, `b\nc${CALL}`, "d\ne\nf"]],
    ["the opening taken out, the line after it changed at its start, and a line added", ["Your bed by the wall is dry.", "I'll water it now.", "One moment.", DONE].join("\n"), [CALL, `Your bed by the wall is dry.\nI'll water it now.\nOne moment.${CALL}`, DONE]],
    ["the opening taken out, both lines after it changed, and a line added", ["The beds by the wall are dry.", "I'll water them now.", "One moment.", DONE].join("\n"), [CALL, `The beds by the wall are dry.\nI'll water them now.\nOne moment.${CALL}`, DONE]],
    ["a change in the first and last part, and a line added", ["Let me see.", "One moment.", DRY, DONE.replace("south", "north")].join("\n"), [`Let me see.\nOne moment.${CALL}`, `${DRY}${CALL}`, DONE.replace("south", "north")]],
    ["a line that grew, between two that were taken out", ["The bed by the wall is dry, and so is the one by the shed.", DONE].join("\n"), [CALL, `The bed by the wall is dry, and so is the one by the shed.${CALL}`, DONE]],
    ["a line changed in its middle, and the ones after it taken out", WORDS.replace("I'll water", "I'd better soak").replace("Done.\n\n", ""), [`${LOOK}${CALL}`, `${DRY.replace("I'll water", "I'd better soak")}${CALL}`, "The beans go in the south bed."]],
    ["a line split in two", WORDS.replace("the wall is", "the wall\nis"), [`${LOOK}${CALL}`, `${DRY.replace("the wall is", "the wall\nis")}${CALL}`, DONE]],
    ["the first line after a call written anew", WORDS.replace("The bed by the wall is dry.", "One moment."), [`${LOOK}${CALL}`, `One moment.\nI'll water it now.${CALL}`, DONE]],
    ["a line that the reply also has further on put before the opening, and the line after it taken out", ["Done.", "Let me see.", "I'll water it now.", DONE].join("\n"), [`Done.\nLet me see.${CALL}`, `I'll water it now.${CALL}`, DONE]],
    ["a line taken out on either side of one that stays", [LOOK, "I'll water it now.", "", "The beans go in the south bed."].join("\n"), [`${LOOK}${CALL}`, `I'll water it now.${CALL}`, "\nThe beans go in the south bed."]],
    ["the last part begun with its blank line, and written anew after it", [LOOK, DRY, "", "All set."].join("\n"), [`${LOOK}${CALL}`, `${DRY}${CALL}`, "\nAll set."]],
    ["lines written anew before and after ones that stay", [LOOK, "The bed by the wall is dry.", "All done.", "Done.", "", "The beans can wait."].join("\n"), [`${LOOK}${CALL}`, `The bed by the wall is dry.\nAll done.${CALL}`, "Done.\n\nThe beans can wait."]],
    ["two lines joined", WORDS.replace("dry.\nI'll", "dry. I'll"), [`${LOOK}${CALL}`, `${DRY.replace("\n", " ")}${CALL}`, DONE]],
  ])("each go where the words they replace stood: %s", (_, words, expected) => {
    const before = watering();
    const after = replyWithWords(before, words);
    expect(rounds(after)).toEqual(expected);
    expect(after.filter((each) => each.role === "user")).toEqual(before.filter((each) => each.role === "user"));
  });

  test.each<[string, string]>([
    ["one line in place of them all", "The beans go in the north bed."],
    ["one that is like none of them", "Watered!"],
  ])("still end the reply: %s", (_, words) => {
    expect(rounds(replyWithWords(watering(), words))).toEqual([CALL, CALL, words]);
  });

  test("still end the reply when its last words are taken out: the ones before them move there", () => {
    expect(rounds(replyWithWords(watering(), [LOOK, DRY].join("\n")))).toEqual([`${LOOK}${CALL}`, CALL, DRY]);
    expect(rounds(replyWithWords(watering(), LOOK))).toEqual([CALL, CALL, LOOK]);
  });

  test("stay before the call that a reply was cut off after", () => {
    expect(rounds(replyWithWords(reply(`${LOOK}${CALL}`), "Let me see."))).toEqual([`Let me see.${CALL}`]);
    expect(rounds(replyWithWords(reply(CALL, `${LOOK}${CALL}`), "Seeing now, then."))).toEqual([CALL, `Seeing now, then.${CALL}`]);
    expect(rounds(replyWithWords(reply(`${LOOK}${CALL}`, `${DRY}${CALL}`), LOOK))).toEqual([`${LOOK}${CALL}`, CALL]);
  });

  test("come last in a reply that had none", () => {
    expect(rounds(replyWithWords(reply(CALL, CALL), "Said after all."))).toEqual([CALL, `${CALL}Said after all.`]);
    expect(rounds(replyWithWords([message("assistant", [{ type: "text", text: " " }])], "Said after all."))).toEqual(["Said after all."]);
  });

  test("leave a part that didn't change as it was written, blank ends and all", () => {
    const before = reply(` ${LOOK}\n\n${CALL}`, DONE);
    const after = replyWithWords(before, [LOOK, "Done."].join("\n"));
    expect(after[0]).toBe(required(before[0]));
    expect(after[1]).toBe(required(before[1]));
    expect(rounds(after)).toEqual([` ${LOOK}\n\n${CALL}`, "Done."]);
  });

  test("keep their parts within one message too", () => {
    const thought: ContentBlock = { type: "thinking", thinking: "hmm" };
    const call: ContentBlock = { type: "tool_use", id: "t1", name: "bash", input: {} };
    const words = (text: string): ContentBlock => ({ type: "text", text });
    const edited = (blocks: ContentBlock[], ...lines: string[]) => replyWithWords([message("assistant", blocks)], lines.join("\n"))[0]?.content_blocks;
    expect(edited([thought, words(LOOK), thought, words(DONE)], LOOK, "All done.")).toEqual([thought, words(LOOK), thought, words("All done.")]);
    expect(edited([words(LOOK), call, words(DONE)], LOOK)).toEqual([call, words(LOOK)]);
    expect(edited([words(LOOK), words(DONE), call], LOOK)).toEqual([words(LOOK), call]);
  });

  test("are all kept, in the order of the edit, whatever it is", () => {
    const upTo = (length: number, lines: readonly string[]): string[][] => length === 0 ? [[]] : [...upTo(length - 1, lines), ...upTo(length - 1, lines).filter((text) => text.length === length - 1).flatMap((text) => lines.map((line) => [...text, line]))];
    for (const edit of upTo(4, ["dig", "dog", "sow", ""])) {
      if (edit.every((line) => line === "")) continue;
      for (const before of [reply(`dig${CALL}`, "dug"), reply(`dig${CALL}`, `sow\ndig${CALL}`), reply(`dog\n\nsow${CALL}`, CALL, "dig\nsow")]) {
        const after = rounds(replyWithWords(before, edit.join("\n")));
        expect(after.join("\n").replaceAll(CALL, "").split("\n").filter((line) => line !== ""), JSON.stringify([rounds(before), edit])).toEqual(edit.filter((line) => line !== ""));
      }
    }
  });
});
