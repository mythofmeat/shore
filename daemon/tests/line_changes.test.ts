import { expect, test } from "bun:test";

import { lineChanges, sharedEnds } from "../src/util/line_changes.ts";

test("what two texts share at their ends is counted once, and from the start first", () => {
  const cases: [string, string, [number, number]][] = [
    ["", "", [0, 0]], ["", "bed", [0, 0]], ["bed", "bed", [3, 0]], ["bed", "bud", [1, 1]], ["bed", "beds", [3, 0]], ["abed", "bed", [0, 3]],
    ["south bed", "north bed", [0, 6]], ["aa", "aaaa", [2, 0]], ["aba", "aa", [1, 1]], ["bed", "pot", [0, 0]],
  ];
  for (const [before, after, shared] of cases) {
    expect(sharedEnds(before, after), `${before} ${after}`).toEqual(shared);
    expect(sharedEnds(before.split(""), after.split("")), `${before} ${after}`).toEqual(shared);
  }
});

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

test("the changes given are the fewest that turn one text into the other", () => {
  const texts = (length: number): string[][] => length === 0 ? [[]] : [...texts(length - 1), ...texts(length - 1).filter((text) => text.length === length - 1).flatMap((text) => ["a", "b", "c"].map((line) => [...text, line]))];
  const shared = (before: readonly string[], after: readonly string[]): number => {
    const [first, ...rest] = before;
    if (first === undefined || after.length === 0) return 0;
    const at = after.indexOf(first);
    return Math.max(shared(rest, after), at === -1 ? 0 : shared(rest, after.slice(at + 1)) + 1);
  };
  const wrong: string[] = [];
  for (const before of texts(4)) {
    for (const after of texts(4)) {
      const changed = (lineChanges(before.join("\n"), after.join("\n")) ?? "").split("\n").filter((line) => /^[-+]/.test(line));
      const gone = changed.filter((line) => line.startsWith("-")).length;
      const kept = shared(before, after);
      if (gone !== before.length - kept || changed.length - gone !== after.length - kept) wrong.push(`${before.join("")} to ${after.join("")}: ${changed.join(" ")}`);
    }
  }
  expect(wrong).toEqual([]);
});

test("a rewrite too large to compare is given as the old lines and then the new ones, though a line in the middle stayed", () => {
  const text = (letter: string, length: number) => ["top", ...Array.from({ length }, (_, index) => index === 20 ? "same" : `${letter}${String(index)}`), "end", "end"].join("\n");
  const change = (before: number, after: number) => lineChanges(text("a", before), text("b", after))?.split("\n") ?? [];
  const compared = change(2000, 2000);
  expect([compared.length, compared[0], compared[1], compared.includes("- same"), compared.at(-1)]).toEqual([4000, "  top", "- a0", false, "+ b1999"]);
  const replaced = change(41, 97_561);
  expect([replaced.length, replaced[0], replaced[1], replaced[21], replaced[41], replaced[42], replaced[62], replaced.at(-1)]).toEqual([97_603, "  top", "- a0", "- same", "- a40", "+ b0", "+ same", "+ b97560"]);
});
