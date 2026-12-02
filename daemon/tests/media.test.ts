import { describe, expect, test } from "bun:test";

import { carryToolMedia, deepEqual, payloadText, toolMediaOf } from "../src/tools/media.ts";

describe("two JSON values", () => {
  test("are equal when they are the same value, or arrays or objects of equal values", () => {
    expect([deepEqual("a", "a"), deepEqual(1, 1), deepEqual(null, null), deepEqual([1, [2]], [1, [2]]), deepEqual({ a: 1, b: { c: [3] } }, { b: { c: [3] }, a: 1 }), deepEqual({}, {})]).toEqual([true, true, true, true, true, true]);
  });

  test("differ in value, in type, or where one is null", () => {
    expect([deepEqual(1, 2), deepEqual("a", "b"), deepEqual(1, "1"), deepEqual({}, ""), deepEqual(null, {}), deepEqual({}, null), deepEqual(true, false)]).toEqual([false, false, false, false, false, false, false]);
  });

  test("differ when an array meets anything but an array of the same values", () => {
    expect([
      deepEqual([1], [1, 2]), deepEqual([1, 2], [1, 3]), deepEqual([1], { 0: 1 }), deepEqual({ 0: 1 }, [1]),
      deepEqual({ length: 1, 0: 1 }, [1]), deepEqual([1], { length: 1, 0: 1 }),
    ]).toEqual([false, false, false, false, false, false]);
  });

  test("compare arrays by their items alone, leaving out any other property as JSON does", () => {
    expect(deepEqual(Object.assign([1, 2], { note: "x" }), [1, 2])).toBe(true);
  });

  test("differ when objects have other keys or other values", () => {
    expect([deepEqual({ a: 1 }, { a: 1, b: 2 }), deepEqual({ a: 1, b: 2 }, { a: 1 }), deepEqual({ a: 1 }, { a: 2 }), deepEqual({ a: undefined }, { b: 1 })]).toEqual([false, false, false, false]);
  });
});

describe("a tool's result", () => {
  test("carries pictures only when it has any, and anything else carries none", () => {
    const payload = { value: "seen", media: [{ mime_type: "image/png", data: "AA==", label: "dot" }], extra: [] };
    expect(toolMediaOf(carryToolMedia(payload))).toBe(payload);
    expect(carryToolMedia({ value: "plain", media: [], extra: [] })).toBe("plain");
    expect([toolMediaOf(null), toolMediaOf(undefined), toolMediaOf("text"), toolMediaOf({ value: "plain" })]).toStrictEqual([undefined, undefined, undefined, undefined]);
  });

  test("reads as itself when it is text, as JSON otherwise, and as nothing when there is none", () => {
    expect([payloadText("as is"), payloadText({ a: [1] }), payloadText(3), payloadText(null), payloadText(undefined)]).toEqual(["as is", '{"a":[1]}', "3", "null", ""]);
  });
});
