import { expect, test } from "bun:test";

import { inWords, readScheduleFile } from "../src/autonomy/schedule_file.ts";
import { Texts } from "../src/texts/texts.ts";

const TEXTS = new Texts();

function does(settings: readonly string[]): string {
  const read = readScheduleFile(TEXTS, "lamp.md", ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", "Trim the lamp.", ""].join("\n"));
  if (read.kind !== "schedule") throw new Error(`not a schedule: ${JSON.stringify(read)}`);
  return inWords(TEXTS, read.schedule, "main");
}

test("a time of day is written on the 24-hour clock with two digits each side, and its days from Monday on, joined as a list", () => {
  expect([
    does(["at: 08:05"]),
    does(["at: 23:59"]),
    does(["at: Mon,Tue,Wed,Thu,Fri 09:30"]),
    does(["at: Thu 10:00"]),
    does(["at: Sun,Mon 07:00"]),
    does(["at: Sun,Sat,Mon 21:45"]),
    does(["at: Wed,Tue,Mon 06:00"]),
    does(["at: Sat,Thu,Tue,Sun 06:00"]),
    does(["every: 1h", "between: 22:30-06:15"]),
  ]).toEqual([
    'every day at 08:05, posts in "main"',
    'every day at 23:59, posts in "main"',
    'weekdays at 09:30, posts in "main"',
    'Thu at 10:00, posts in "main"',
    'Mon and Sun at 07:00, posts in "main"',
    'Mon, Sat and Sun at 21:45, posts in "main"',
    'Mon, Tue and Wed at 06:00, posts in "main"',
    'Tue, Thu, Sat and Sun at 06:00, posts in "main"',
    'every 1h, between 22:30 and 06:15, posts in "main"',
  ]);
});
