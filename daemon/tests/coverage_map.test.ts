import { expect, test } from "bun:test";

import { coverageMap, parseCoverageMap, testsToCover } from "../scripts/coverage_map.ts";

const MAP = {
  tests: ["a.test.ts", "b.test.ts", "c.test.ts"],
  files: { "src/one.ts": ["a.test.ts"], "src/two.ts": ["a.test.ts", "c.test.ts"] },
};

test("the map names, for each file, every test file that ran any line of it, once and in order", () => {
  const hits = new Map([
    ["src/two.ts", new Map([[3, [2, 0]], [7, [0]]])],
    ["src/one.ts", new Map([[1, [1]]])],
  ]);
  const map = coverageMap({ tests: MAP.tests, hits });
  expect(map).toStrictEqual({ tests: MAP.tests, files: { "src/one.ts": ["b.test.ts"], "src/two.ts": ["a.test.ts", "c.test.ts"] } });
  expect(Object.keys(map.files)).toStrictEqual(["src/one.ts", "src/two.ts"]);
});

test("a map reads back from its JSON, and anything else reads as no map", () => {
  expect(parseCoverageMap(JSON.stringify(MAP))).toStrictEqual(MAP);
  for (const text of ["", "null", "[]", "{}", '{"tests":["a.test.ts"]}', '{"tests":[1],"files":{}}', '{"tests":[],"files":null}', '{"tests":[],"files":{"src/one.ts":[2]}}', '{"tests":[],"files":{"src/one.ts":"a"}}']) {
    expect(parseCoverageMap(text)).toBeUndefined();
  }
});

test("coverage comes first from the test files that ran a changed file, changed themselves, or are newer than the map", () => {
  const every = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"];
  expect(testsToCover(MAP, ["src/one.ts"], new Set(), every)).toStrictEqual(["a.test.ts", "d.test.ts"]);
  expect(testsToCover(MAP, ["src/two.ts"], new Set(), every)).toStrictEqual(["a.test.ts", "c.test.ts", "d.test.ts"]);
  expect(testsToCover(MAP, ["src/new.ts"], new Set(["b.test.ts"]), every)).toStrictEqual(["b.test.ts", "d.test.ts"]);
  expect(testsToCover(MAP, [], new Set(["gone.test.ts"]), ["b.test.ts", "c.test.ts"])).toStrictEqual([]);
});
