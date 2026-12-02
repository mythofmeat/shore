import { describe, expect, test } from "bun:test";

import { splitJsonPayload } from "../src/payload_split.ts";

const USER = '{"role":"user","content":"hi"}';
const ASSISTANT = '{"role":"assistant","content":[{"type":"text","text":"hello"}]}';
const TOOL = '{"name":"read","input_schema":{"type":"object","properties":{}}}';

describe("a request body splits around each element of its conversation arrays", () => {
  test("every message becomes a part of its own, with the text around them kept in between", () => {
    const body = `{"model":"m","messages":[${USER},${ASSISTANT}],"max_tokens":100}`;
    expect(splitJsonPayload(body)).toStrictEqual(['{"model":"m","messages":[', USER, ",", ASSISTANT, '],"max_tokens":100}']);
  });

  test("messages and tools both split, and a system prompt given as a string stays inside the text between", () => {
    const body = `{"system":"be brief, and kind","tools":[${TOOL}],"messages":[${USER}],"stream":true}`;
    expect(splitJsonPayload(body)).toStrictEqual([
      '{"system":"be brief, and kind","tools":[',
      TOOL,
      '],"messages":[',
      USER,
      '],"stream":true}',
    ]);
  });

  test("each conversation key of every provider splits", () => {
    for (const key of ["messages", "tools", "contents", "system", "input", "turns"]) {
      expect(splitJsonPayload(`{"${key}":[${USER}]}`)).toStrictEqual([`{"${key}":[`, USER, "]}"]);
    }
  });

  test("arrays under any other key stay whole", () => {
    expect(splitJsonPayload(`{"stop":["a","b"],"metadata":{"messages":[${USER}]}}`)).toBeNull();
    expect(splitJsonPayload(`{"stop":["a","b"],"messages":[${USER}]}`)).toStrictEqual(['{"stop":["a","b"],"messages":[', USER, "]}"]);
  });

  test("strings, numbers and nested arrays split as elements too", () => {
    expect(splitJsonPayload('{"input":["", "a b",[1,[2]],-1.5e3,true]}')).toStrictEqual([
      '{"input":[',
      '""',
      ", ",
      '"a b"',
      ",",
      "[1,[2]]",
      ",",
      "-1.5e3",
      ",",
      "true",
      "]}",
    ]);
  });

  test("a pretty-printed body splits at the same elements, with its whitespace kept between them", () => {
    const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }] }, null, 2);
    const parts = splitJsonPayload(body);
    expect(parts?.join("")).toBe(body);
    expect(parts?.map((part) => part.trim())).toStrictEqual([
      '{\n  "model": "m",\n  "messages": [',
      '{\n      "role": "user",\n      "content": "hi"\n    }',
      ",",
      '{\n      "role": "assistant",\n      "content": "yo"\n    }',
      "]\n}",
    ]);
  });

  test("tabs, carriage returns and newlines anywhere between tokens are skipped", () => {
    const body = `\r\n\t{\t"messages"\r:\n[\t${USER}\r,\n${USER}\t]\r}`;
    expect(splitJsonPayload(body)).toStrictEqual([`\r\n\t{\t"messages"\r:\n[\t`, USER, "\r,\n", USER, "\t]\r}"]);
  });

  test("brackets, braces and quotes inside strings don't end an element", () => {
    const tricky = '{"role":"user","content":"\\"}]{[\\" \\\\"}';
    const body = `{"messages":[${tricky},${USER}],"model":"a\\"}"}`;
    expect(splitJsonPayload(body)).toStrictEqual(['{"messages":[', tricky, ",", USER, '],"model":"a\\"}"}']);
  });

  test("an escaped key still names a conversation array", () => {
    expect(splitJsonPayload(`{"mess\\u0061ges":[${USER}]}`)).toStrictEqual(['{"mess\\u0061ges":[', USER, "]}"]);
  });

  test("an empty array beside a full one leaves the full one splitting", () => {
    expect(splitJsonPayload(`{"tools":[],"messages":[ ],"system":[${USER}]}`)).toStrictEqual(['{"tools":[],"messages":[ ],"system":[', USER, "]}"]);
  });
});

describe("a body with nothing to split is left whole", () => {
  test("no conversation arrays, or only empty ones", () => {
    expect(splitJsonPayload('{"model":"m","max_tokens":100}')).toBeNull();
    expect(splitJsonPayload('{"messages":[],"tools":[]}')).toBeNull();
    expect(splitJsonPayload("{}")).toBeNull();
    expect(splitJsonPayload("{ }")).toBeNull();
  });

  test("anything but an object", () => {
    expect(splitJsonPayload("")).toBeNull();
    expect(splitJsonPayload("   ")).toBeNull();
    expect(splitJsonPayload(`[{"messages":[${USER}]}]`)).toBeNull();
    expect(splitJsonPayload(`["messages":[${USER}]}`)).toBeNull();
    expect(splitJsonPayload("event: ping\ndata: {}\n\n")).toBeNull();
  });

  test("a body cut off part way through", () => {
    const body = `{"model":"m","messages":[${USER},${ASSISTANT}],"max_tokens":100}`;
    for (let end = 1; end < body.length; end++) {
      expect(splitJsonPayload(`${body.slice(0, end)}\n\n[shore: payload truncated]`)).toBeNull();
    }
  });

  test("malformed members and elements", () => {
    for (const body of [
      `{"messages";[${USER}]}`,
      `{"messages":[${USER}] "model":"m"}`,
      `{"messages":[${USER}],}`,
      `{"messages":[${USER} ${USER}]}`,
      `{"messages":[${USER},,${USER}]}`,
      `{"messages":[${USER},]}`,
      `{"messages":}`,
      `{"model":"m",messages:[${USER}]}`,
      `{"model":"m",1:[${USER}]}`,
      `{"messages":[${USER}]]`,
    ]) {
      expect(splitJsonPayload(body)).toBeNull();
    }
  });
});
