import { expect, test } from "bun:test";

import { localRfc3339 } from "../src/util/time.ts";

function inZone(instant: string, offsetMinutes: number): Date {
  const local = new Date(Date.parse(instant) + offsetMinutes * 60_000);
  return Object.assign(new Date(instant), {
    getTimezoneOffset: () => -offsetMinutes,
    getFullYear: () => local.getUTCFullYear(),
    getMonth: () => local.getUTCMonth(),
    getDate: () => local.getUTCDate(),
    getHours: () => local.getUTCHours(),
    getMinutes: () => local.getUTCMinutes(),
    getSeconds: () => local.getUTCSeconds(),
    getMilliseconds: () => local.getUTCMilliseconds(),
  });
}

test("a local time is written with its date, time to the millisecond, and its zone's offset, east of Greenwich, west of it, or on it", () => {
  expect(localRfc3339(inZone("2026-03-04T05:06:07.008Z", 600))).toBe("2026-03-04T15:06:07.008+10:00");
  expect(localRfc3339(inZone("2026-12-31T23:59:59.999Z", -210))).toBe("2026-12-31T20:29:59.999-03:30");
  expect(localRfc3339(inZone("2026-01-02T03:04:05.000Z", 0))).toBe("2026-01-02T03:04:05.000+00:00");
});

test("the time written in this machine's own zone names the same instant", () => {
  const now = new Date("2026-07-08T09:10:11.012Z");
  expect(Date.parse(localRfc3339(now))).toBe(now.getTime());
});
