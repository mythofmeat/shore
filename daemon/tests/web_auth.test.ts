import { afterEach, expect, jest, test } from "bun:test";
import { WebSessions } from "../src/web/auth.ts";
import { required } from "../src/util/required.ts";

const origin = "http://127.0.0.1:7430";
const LONGEST_TIMER_MS = 2 ** 31 - 1;

afterEach(() => { jest.useRealTimers(); });

function signedIn(lifetime: number) {
  const sessions = new WebSessions(origin, 4, lifetime);
  return { sessions, session: required(sessions.create()) };
}

test("a sign-in ends the moment its time is up, however long or short its lifetime", () => {
  jest.useFakeTimers();
  for (const lifetime of [0, 1, 2, LONGEST_TIMER_MS, LONGEST_TIMER_MS + 1, 2 * LONGEST_TIMER_MS]) {
    const { sessions, session } = signedIn(lifetime);
    if (lifetime > 1) jest.advanceTimersByTime(lifetime - 1);
    const before = session.signal.aborted;
    jest.advanceTimersByTime(1);
    expect([lifetime, before, session.signal.aborted, sessions.get(session.id)]).toEqual([lifetime, false, true, undefined]);
    sessions.close();
  }
});

test("closing the sign-ins ends every one of them at once, takes back their cookies and leaves no timer behind", () => {
  jest.useFakeTimers();
  const { sessions, session } = signedIn(60_000);
  const other = required(sessions.create());
  expect(jest.getTimerCount()).toBe(2);
  sessions.close();
  expect(jest.getTimerCount()).toBe(0);
  expect([session.signal.aborted, (session.signal.reason as Error).message, other.signal.aborted]).toEqual([true, "Browser transport stopped", true]);
  expect([sessions.list(), sessions.get(session.id), sessions.create()]).toEqual([[], undefined, undefined]);
  expect(() => sessions.cookie(session)).toThrow("Only a new browser sign-in can issue a cookie");
});
