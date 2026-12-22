import { expect, test } from "bun:test";

import { lineChanges } from "../src/util/line_changes.ts";

test("only the lines that changed are given, each run of them after the line it follows", () => {
  expect(lineChanges("a\nb\nc\nd\ne", "a\nB\nc\nd\ne\nf")).toBe("  a\n- b\n+ B\n  e\n+ f");
  expect(lineChanges("one\n\ntwo", "one\n\nnew\ntwo")).toBe("\n+ new");
  expect(lineChanges("a\nb", "b")).toBe("- a");
});

test("text that is the same has no changes, and text that is new or gone is given whole", () => {
  expect(lineChanges("same", "same")).toBeUndefined();
  expect(lineChanges("", "a\nb")).toBe("+ a\n+ b");
  expect(lineChanges("a\nb", "")).toBe("- a\n- b");
});

test("a very large rewrite is given as the old lines and then the new ones", () => {
  const lines = (letter: string) => Array.from({ length: 2100 }, (_, index) => `${letter}${String(index)}`);
  const shown = lineChanges(["top", ...lines("a"), "end"].join("\n"), ["top", ...lines("b"), "end"].join("\n"))?.split("\n") ?? [];
  expect([shown.length, shown[0], shown[1], shown[2100], shown[2101], shown.at(-1)]).toEqual([4201, "  top", "- a0", "- a2099", "+ b0", "+ b2099"]);
});
