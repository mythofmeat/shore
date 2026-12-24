
import { expect, test } from "bun:test";

import { readsThinkingOf } from "../src/llm/thinking_readers.ts";

const FAMILIES = ["opus", "sonnet", "haiku", "fable", "mythos"];
const VERSIONS = [4, 5, 6, 7].flatMap((major) => Array.from({ length: 10 }, (_, minor) => [major, minor] as const));
const model = (name: string) => ({ provider: "anthropic", model: `claude-${name.replace(".", "-")}` });

function readable(reader: string): string[] {
  return FAMILIES.flatMap((family) => {
    const read = VERSIONS.filter(([major, minor]) => readsThinkingOf(model(reader), model(`${family}-${String(major)}.${String(minor)}`)));
    const [first, last] = [read[0], read.at(-1)];
    if (first === undefined || last === undefined) return [];
    expect(read, "without a gap").toEqual(VERSIONS.slice(VERSIONS.indexOf(first), VERSIONS.indexOf(last) + 1));
    return [`${family} ${first.join(".")} to ${last.join(".")}`];
  });
}

test.each([
  ["opus-5.6", ["opus 4.0 to 5.6", "sonnet 4.0 to 5.6", "haiku 4.0 to 5.5", "fable 5.2 to 5.2", "mythos 5.2 to 5.2"]],
  ["sonnet-5.6", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.6", "haiku 4.0 to 5.5"]],
  ["fable-5.2", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.5", "haiku 4.0 to 5.5", "fable 4.0 to 5.2", "mythos 4.0 to 5.2"]],
  ["mythos-5.2", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.5", "haiku 4.0 to 5.5", "fable 4.0 to 5.2", "mythos 4.0 to 5.2"]],
  ["fable-5.1", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.0", "haiku 4.0 to 4.5", "fable 4.0 to 5.1", "mythos 4.0 to 5.1"]],
  ["mythos-5.1", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.0", "haiku 4.0 to 4.5", "fable 4.0 to 5.1", "mythos 4.0 to 5.1"]],
  ["opus-5.5", ["opus 4.0 to 5.5", "sonnet 4.0 to 5.5", "haiku 4.0 to 5.5"]],
  ["sonnet-5.5", ["opus 4.0 to 4.8", "sonnet 4.0 to 5.5", "haiku 4.0 to 5.5"]],
  ["haiku-5.5", ["opus 4.0 to 4.8", "sonnet 4.0 to 5.0", "haiku 4.0 to 5.5"]],
  ["opus-5.0", ["opus 5.0 to 5.0"]],
])("%s reads the thinking of these Claude models and no later ones", (reader, writers) => {
  expect(readable(reader)).toEqual(writers);
});

test("no model reads what another provider's wrote, nor one that isn't Claude's anything but its own", () => {
  expect(readsThinkingOf(model("opus-5.6"), { ...model("opus-5.6"), provider: "openrouter" })).toBe(false);
  const other = { provider: "anthropic", model: "gemini-4-hydrogen" };
  expect([readsThinkingOf(other, other), readsThinkingOf(other, model("opus-5.6")), readsThinkingOf(model("opus-5.6"), other)]).toEqual([true, false, false]);
});
