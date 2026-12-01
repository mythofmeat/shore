import { expect, test } from "bun:test";

import { dealt, merged, type ShardReport, type Tally } from "../scripts/mutation_shards.ts";

function tally(caught: number, counted: number, missed: [number, string][] = []): Tally {
  return { caught, counted, uncovered: 0, timedOut: 0, leaked: 0, missed };
}

test("every mutant goes to exactly one shard, and no shard gets more than one more of any file's mutants than another", () => {
  const mutants = [...Array.from({ length: 50 }, (_, i) => `a.ts ${String(i)}`), ...Array.from({ length: 7 }, (_, i) => `b.ts ${String(i)}`)];
  const shards = [1, 2, 3, 4].map((index) => dealt(mutants, index, 4));
  expect(shards.flat().sort()).toEqual([...mutants].sort());
  for (const file of ["a.ts", "b.ts"]) {
    const shares = shards.map((shard) => shard.filter((m) => m.startsWith(file)).length);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
  }
});

test("merged shards add up to one run's numbers, with each file's misses back in source order", () => {
  const reports: ShardReport[] = [
    { shard: [2, 2], files: { "a.ts": tally(1, 2, [[1, "survived: a.ts:2"]]) }, problems: ["the same table problem"] },
    { shard: [1, 2], files: { "a.ts": tally(1, 3, [[0, "survived: a.ts:1"], [2, "no test runs: a.ts:3"]]), "b.ts": tally(1, 1) }, problems: ["the same table problem"] },
  ];
  expect(merged(reports, 2)).toEqual({
    files: {
      "a.ts": tally(2, 5, [[0, "survived: a.ts:1"], [1, "survived: a.ts:2"], [2, "no test runs: a.ts:3"]]),
      "b.ts": tally(1, 1),
    },
    problems: ["the same table problem"],
  });
});

test("a shard that sent nothing, sent twice, or came from another split is named, and the rest still count", () => {
  const reports: ShardReport[] = [
    { shard: [1, 3], files: { "a.ts": tally(1, 1) }, problems: [] },
    { shard: [1, 3], files: { "a.ts": tally(1, 1) }, problems: [] },
    { shard: [2, 4], files: { "a.ts": tally(1, 1) }, problems: [] },
  ];
  expect(merged(reports, 3)).toEqual({
    files: { "a.ts": tally(1, 1) },
    problems: [
      "shard 1/3 sent results more than once, so only the first are counted",
      "shard 2/4 is from a split into 4, not 3, so its results are left out",
      "shard 2/3 sent no results, so the numbers above leave out its mutants",
      "shard 3/3 sent no results, so the numbers above leave out its mutants",
    ],
  });
});
