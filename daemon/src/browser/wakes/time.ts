const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const sameYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });

function dayStart(instant: number): number {
  const day = new Date(instant);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
}

export function daysFrom(now: number, instant: number): number {
  return Math.round((dayStart(instant) - dayStart(now)) / DAY);
}

export function dayOf(instant: number, now: number): string {
  const days = daysFrom(now, instant);
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  if (days === 1) return "tomorrow";
  if (Math.abs(days) < 7) return weekday.format(instant);
  return (new Date(instant).getFullYear() === new Date(now).getFullYear() ? sameYear : otherYear).format(instant);
}

export function timeInLine(instant: number, now: number): string {
  return `${dayOf(instant, now)} at ${clock.format(instant)}`;
}

export function timeOfDay(instant: number): string {
  return clock.format(instant);
}

export function fullTime(instant: number): string {
  return full.format(instant);
}

export function dayHeading(instant: number, now: number): string {
  const day = dayOf(instant, now);
  return day.charAt(0).toUpperCase() + day.slice(1);
}

function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function lengthOf(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(minutes % 60)} min`;
}

export function fromNow(instant: number, now: number): string {
  const away = instant - now;
  const ahead = Math.abs(away);
  const span = ahead < MINUTE ? undefined : ahead < HOUR ? `${String(Math.floor(ahead / MINUTE))} min` : ahead < DAY ? `${String(Math.floor(ahead / HOUR))} h` : counted(Math.floor(ahead / DAY), "day", "days");
  if (span === undefined) return "now";
  return away > 0 ? `in ${span}` : `${span} ago`;
}
