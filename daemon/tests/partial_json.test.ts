import { expect, test } from "bun:test";

import { isWholeJson, partialJson } from "../src/util/partial_json.ts";

test("JSON that stops partway reads as what it had said by then", () => {
  const readings: [string, unknown][] = [
    ['{"command":"ls -la"}', { command: "ls -la" }],
    ['{"command":"echo hi\\nprint(1', { command: "echo hi\nprint(1" }],
    ['{"command":"a \\"quoted\\" wor', { command: 'a "quoted" wor' }],
    ['{"command":"back\\\\', { command: "back\\" }],
    ['{"command":"say \\"hi', { command: 'say "hi' }],
    ['{"command":"caf\\u00e9', { command: "café" }],
    ['["","a', ["", "a"]],
    ['{"command":"cut in an escape\\', { command: "cut in an escape" }],
    ['{"command":"cut in a letter\\u00e', { command: "cut in a letter" }],
    ['{"command":"cut in a letter\\u', { command: "cut in a letter" }],
    ['{"text":"braces } ] , [ { stay text', { text: "braces } ] , [ { stay text" }],
    ['{"command":"ls","timeout":30', { command: "ls", timeout: 30 }],
    ['{"command":"ls","timeout":', { command: "ls" }],
    ['{"command":"ls","timeo', { command: "ls" }],
    ['{"command":"ls",', { command: "ls" }],
    ['{"command":"ls","quiet":tr', { command: "ls" }],
    ['{"list":["one","tw', { list: ["one", "tw"] }],
    ['{"list":["one",{"deep":[1,2', { list: ["one", { deep: [1, 2] }] }],
    ['{"list":["one"],"more":{"a":1},"b', { list: ["one"], more: { a: 1 } }],
    ['{"list":[', { list: [] }],
    ['{"list":[nul', { list: [] }],
    ['{"comm', {}],
    ["{", {}],
    ["[1,", [1]],
  ];
  for (const [text, value] of readings) expect(partialJson(text), text).toEqual(value);
});

test("text that isn't JSON at all comes back as it is", () => {
  for (const text of ["not json", 'say "hello', "}", '7}"']) expect(partialJson(text), text).toBe(text);
});

test("JSON is whole only once it is finished", () => {
  expect(['{"a":1}', "{}", '{"a":1', "", '{"a":"b'].map(isWholeJson)).toEqual([true, true, false, false, false]);
});
