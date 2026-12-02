import { expect, test } from "bun:test";

import { byteSize, cutToBytes } from "../src/tools/thread_file_text.ts";

test("sizes under a megabyte are whole kilobytes rounded up, and larger ones megabytes to a tenth", () => {
  expect(byteSize(1024)).toBe("1 KB");
  expect(byteSize(1025)).toBe("2 KB");
  expect(byteSize(1024 * 1024)).toBe("1.0 MB");
  expect(byteSize(100 * 1024 * 1024)).toBe("100.0 MB");
});

test("text that fits is kept whole, and text that doesn't is cut at its last line break within the limit", () => {
  expect(cutToBytes("line one\nline", 13)).toBe("line one\nline");
  expect(cutToBytes("one\ntwo", 20)).toBe("one\ntwo");
  expect(cutToBytes("line one\nline two", 12)).toBe("line one");
  expect(cutToBytes("a\nbcdef", 4)).toBe("a");
});

test("text cut where there is no line break after its first byte keeps every whole character within the limit", () => {
  expect(cutToBytes("\nabcdef", 4)).toBe("\nabc");
  expect(cutToBytes("abcdef", 4)).toBe("abcd");
  expect(cutToBytes("aé", 2)).toBe("a");
});
