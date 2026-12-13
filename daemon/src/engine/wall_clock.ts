import { naiveInZone, partsOf } from "../ledger/zoned";
import type { Texts } from "../texts/texts.ts";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function formatWallClock(texts: Texts, instantMs: number, timeZone: string): string {
  const naive = naiveInZone(instantMs, timeZone);
  const { year, month, day, hour } = partsOf(naive);
  const d = new Date(naive);
  const weekday = texts.render("weekday", Object.fromEntries(WEEKDAYS.map((name, index) => [name, index === d.getUTCDay() ? "yes" : undefined])));
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const meridiem = hour < 12 ? "AM" : "PM";
  return `${weekday === undefined ? "" : `${weekday} `}${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)} · ${hour12}:${pad2(d.getUTCMinutes())} ${meridiem}`;
}
