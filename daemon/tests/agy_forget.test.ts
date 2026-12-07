import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { shoreLog } from "../src/log.ts";
import { sharedAgyConnection } from "../src/llm/providers/agy_connection.ts";
import { forgetAgySessions } from "../src/llm/providers/agy_forget.ts";
import { agyPaths } from "../src/llm/providers/agy_profile.ts";
import { readAgyBook, writeAgyBook, type AgyBook, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import { testTmp } from "./support/tmp.ts";

function held(sessionId: string): AgyThread {
  return { sessionId, agent: "an agent", count: 2, chain: "a chain" };
}

let folders = 0;
function holding(book: AgyBook | undefined) {
  folders += 1;
  const paths = agyPaths(testTmp(`agy-forget-${String(folders)}`));
  if (book !== undefined) {
    mkdirSync(dirname(paths.sessions), { recursive: true });
    writeAgyBook(paths.sessions, book);
  }
  const ended: string[] = [];
  return { paths, ended, connection: { paths, end: (sessionId: string) => void ended.push(sessionId) } };
}

test("the sessions agy holds under the keys asked about are struck from the book and ended, and the others stay", () => {
  const w = holding({ "ada side": held("one"), "ada side wake": held("two"), "ada main": held("three"), "bo side": held("four") });
  expect(forgetAgySessions((key) => key.startsWith("ada side"), w.connection)).toBe(2);
  expect(readAgyBook(w.paths.sessions)).toStrictEqual({ "ada main": held("three"), "bo side": held("four") });
  expect(w.ended).toStrictEqual(["one", "two"]);
});

test("with nothing held under the keys asked about, the book is not written and nothing is ended", () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const none = holding(undefined);
    expect(forgetAgySessions(() => true, none.connection)).toBe(0);
    expect(existsSync(dirname(none.paths.sessions))).toBe(false);
    const other = holding({ "bo side": held("four") });
    rmSync(dirname(other.paths.sessions), { recursive: true });
    expect(forgetAgySessions(() => true, other.connection)).toBe(0);
    expect([...none.ended, ...other.ended]).toStrictEqual([]);
    expect(warned).not.toHaveBeenCalled();
  } finally {
    warned.mockRestore();
  }
});

test("when the book cannot be written, the log says the sessions stay and none is ended", () => {
  const w = holding({ "ada side": held("one") });
  mkdirSync(`${w.paths.sessions}.tmp`);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(forgetAgySessions(() => true, w.connection)).toBe(0);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(String(warned.mock.calls[0]?.[0]).startsWith("agy: could not forget the sessions agy holds for a thread, so they stay until agy removes them as unused: ")).toBe(true);
    expect(w.ended).toStrictEqual([]);
    expect(readAgyBook(w.paths.sessions)).toStrictEqual({ "ada side": held("one") });
  } finally {
    warned.mockRestore();
  }
});

test("left to itself, forgetting works on the connection the daemon's providers share", () => {
  const shared = sharedAgyConnection();
  const path = shared.paths.sessions;
  const ended = spyOn(shared, "end").mockImplementation(() => {});
  mkdirSync(dirname(path), { recursive: true });
  writeAgyBook(path, { "ada side": held("one"), "ada main": held("two") });
  try {
    expect(forgetAgySessions((key) => key === "ada side")).toBe(1);
    expect(ended.mock.calls).toStrictEqual([["one"]]);
    expect(readAgyBook(path)).toStrictEqual({ "ada main": held("two") });
  } finally {
    ended.mockRestore();
    rmSync(path, { force: true });
  }
});
