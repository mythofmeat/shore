import { describe, expect, test } from "bun:test";

import { paletteMatches, type Searchable } from "../src/browser/app/palette_search.ts";

const found = (commands: readonly Searchable[], query: string) => paletteMatches(commands, query).map((index) => commands[index]?.label);

describe("searching the command palette", () => {
  test("finds what holds every word typed in its label, keywords or detail, in any case, and keeps the order when nothing is typed", () => {
    const commands = [{ label: "New thread" }, { label: "Models", detail: "Settings · Chat" }, { label: "Rename thread", keywords: "Title" }];
    expect(found(commands, "")).toEqual(["New thread", "Models", "Rename thread"]);
    expect(found(commands, "   ")).toEqual(["New thread", "Models", "Rename thread"]);
    expect(found(commands, "  THREAD ")).toEqual(["New thread", "Rename thread"]);
    expect(found(commands, "thread title")).toEqual(["Rename thread"]);
    expect(found(commands, "chat  models")).toEqual(["Models"]);
    expect(found(commands, "thread nothing")).toEqual([]);
  });

  test("puts a whole word in the label first, then the start of one, a keyword, the middle of a word, the detail, and the middle of a word in either of those last", () => {
    const ranked = [
      { label: "Give it a lamp" },
      { label: "Trim the lamps" },
      { label: "Lighting", keywords: "torch lamplight" },
      { label: "Headlamps" },
      { label: "Harbour", detail: "ada · lamp" },
      { label: "Night", keywords: "headlamps" },
      { label: "Evening", detail: "headlamps" },
    ];
    expect(found([...ranked].reverse(), "lamp")).toEqual(ranked.map((each) => each.label));
  });

  test("ranks by the word that fits worst, then by all of them, then with what yields after what doesn't, then by whether the label begins with what was typed, then by the order given", () => {
    expect(found([{ label: "Harbour plans", detail: "ada" }, { label: "Adapt plans" }], "ada plans")).toEqual(["Adapt plans", "Harbour plans"]);
    expect(found([{ label: "Plans adapted" }, { label: "Plan ada" }], "plan ada")).toEqual(["Plan ada", "Plans adapted"]);
    expect(found([{ label: "Plans adapted" }, { label: "Plans ada" }], "plan ada")).toEqual(["Plans ada", "Plans adapted"]);
    expect(found([{ label: "Plans", keywords: "ada" }, { label: "Plan", keywords: "ada" }], "plan ada")).toEqual(["Plan", "Plans"]);
    expect(found([{ label: "Thread settings" }, { label: "Settings" }], "settings")).toEqual(["Settings", "Thread settings"]);
    expect(found([{ label: "Model railway", yields: true }, { label: "The model", yields: false }, { label: "Choose a model" }, { label: "Models" }], "model")).toEqual(["The model", "Choose a model", "Model railway", "Models"]);
    expect(found([{ label: "The model", yields: true }, { label: "Model railway", yields: true }], "model")).toEqual(["Model railway", "The model"]);
    expect(found([{ label: "Second lamp" }, { label: "First lamp" }], "lamp")).toEqual(["Second lamp", "First lamp"]);
  });

  test("takes the best place a word is found in a text, with digits and letters of any alphabet as parts of words and marks between them", () => {
    expect(found([{ label: "Headlamps and lamps" }, { label: "Headlamps and lamp" }, { label: "Lamp2 lamps" }], "lamp")).toEqual(["Headlamps and lamp", "Lamp2 lamps", "Headlamps and lamps"]);
    expect(found([{ label: "элампа" }, { label: "lamp-ampa" }, { label: "ampa" }], "ampa")).toEqual(["ampa", "lamp-ampa"]);
    expect(found([{ label: "Überlampe" }, { label: "Lampe" }, { label: "ölampe" }], "lampe")).toEqual(["Lampe", "Überlampe", "ölampe"]);
  });
});
