import { expect, test } from "bun:test";

import { inWords, readScheduleFile } from "../src/autonomy/schedule_file.ts";
import { Texts } from "../src/texts/texts.ts";

const TEXTS = new Texts();

function does(settings: readonly string[], ...who: [you?: string, user?: string]): string {
  const read = readScheduleFile(TEXTS, "lamp.md", ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", "Trim the lamp.", ""].join("\n"));
  if (read.kind !== "schedule") throw new Error(`not a schedule: ${JSON.stringify(read)}`);
  return inWords(TEXTS, read.schedule, ...who);
}

test("a schedule that waits for something says what: another schedule's run, the user's quiet or a status change", () => {
  expect([
    does(["follows: tide"]),
    does(["when: user_quiet", "after: 3h"], "you", "Eva"),
    does(["when: user_quiet", "after: 90m"]),
    does(["when: status_changed", "wake: false", "check: ./note.sh"], "Ada", "you"),
  ]).toEqual([
    'each time "tide" has run, posts in its own scheduled conversation, "lamp"',
    'after 3h with no message from Eva, posts in its own scheduled conversation, "lamp"',
    'after 90m with no message from the user, posts in its own scheduled conversation, "lamp"',
    "when a status is turned on or off, runs `./note.sh`, never wakes Ada",
  ]);
});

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
    'every day at 08:05, posts in its own scheduled conversation, "lamp"',
    'every day at 23:59, posts in its own scheduled conversation, "lamp"',
    'weekdays at 09:30, posts in its own scheduled conversation, "lamp"',
    'Thu at 10:00, posts in its own scheduled conversation, "lamp"',
    'Mon and Sun at 07:00, posts in its own scheduled conversation, "lamp"',
    'Mon, Sat and Sun at 21:45, posts in its own scheduled conversation, "lamp"',
    'Mon, Tue and Wed at 06:00, posts in its own scheduled conversation, "lamp"',
    'Tue, Thu, Sat and Sun at 06:00, posts in its own scheduled conversation, "lamp"',
    'every 1h, between 22:30 and 06:15, posts in its own scheduled conversation, "lamp"',
  ]);
});
