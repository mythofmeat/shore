import { useState, type ReactNode } from "react";
import type { LinePart, PastWakeShown, ScheduleShown, ScheduleState, WakeSetOffShown, WakesView } from "../../protocol/operations.ts";
import { workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { fullTime, timeInLine } from "./time.ts";

const HOUR = 3_600_000;

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function Ticks({ text }: { text: string }) {
  const parts = text.split("`");
  if (parts.length % 2 === 0) return <>{text}</>;
  return <>{parts.map((part, index) => index % 2 === 1 ? <code key={index}>{part}</code> : part)}</>;
}

export function At({ at, now }: { at: string; now: number }) {
  const instant = Date.parse(at);
  return <time dateTime={at} title={fullTime(instant)}>{timeInLine(instant, now)}</time>;
}

export function Line({ parts, now }: { parts: readonly LinePart[]; now: number }) {
  return <>{parts.map((part, index) => part.at === undefined
    ? <span key={index}><Ticks text={index === 0 ? capital(part.text ?? "") : part.text ?? ""} /></span>
    : <At key={index} at={part.at} now={now} />)}</>;
}

export const MARK: Record<ScheduleState, { icon: IconName; tone: string; says: string }> = {
  next: { icon: "clock", tone: "ok", says: "running on time" },
  running: { icon: "play", tone: "ok", says: "in a wake now" },
  paused: { icon: "pause", tone: "", says: "paused" },
  waiting: { icon: "clock", tone: "", says: "waiting" },
  failing: { icon: "alert", tone: "bad", says: "failing" },
  off: { icon: "ban", tone: "", says: "switched off" },
};

export const STATUS_TONE: Record<ScheduleState, string> = { next: "", running: "wait", paused: "", waiting: "wait", failing: "bad", off: "" };

export type Act = (work: () => Promise<unknown>) => Promise<boolean>;

function PauseUntil({ schedule, character, close, act }: { schedule: ScheduleShown; character: string; close: () => void; act: Act }) {
  const [value, setValue] = useState("");
  const { busy, error, run } = useSubmit(close);
  const until = value === "" ? Number.NaN : new Date(value).getTime();
  return <Form title={`Pause ${schedule.name}`} close={close} action="Pause" busy={busy} error={error} disabled={Number.isNaN(until)} submit={() => run(async () => {
    await workspace.actions.run("schedule_pause", { name: schedule.name, until: new Date(until).toISOString() });
    await act(async () => {});
    return undefined;
  })}>
    <label className="field"><span>Until</span><input className="input" type="datetime-local" data-autofocus value={value} onChange={(event) => setValue(event.target.value)} /></label>
    <p className="form-hint">Its checks and wakes stop until then, and {character} is told once.</p>
  </Form>;
}

export function pauseSchedule(act: Act, name: string, until?: number): void {
  void act(async () => { await workspace.actions.run("schedule_pause", { name, ...(until === undefined ? {} : { until: new Date(until).toISOString() }) }); });
}

export function resumeSchedule(act: Act, name: string): void {
  void act(async () => { await workspace.actions.run("schedule_resume", { name }); });
}

export function PauseControl({ schedule, character, ready, act, now }: { schedule: ScheduleShown; character: string; ready: boolean; act: Act; now: number }) {
  const [asking, setAsking] = useState(false);
  if (schedule.paused) {
    return <button type="button" className="wk-btn on" disabled={!ready} onClick={() => resumeSchedule(act, schedule.name)}><Icon name="play" size={13} />Resume</button>;
  }
  const items: MenuItem[] = [
    { label: "Until you resume it", onSelect: () => pauseSchedule(act, schedule.name), disabled: !ready },
    { label: "For 1 hour", onSelect: () => pauseSchedule(act, schedule.name, now + HOUR), disabled: !ready },
    { label: "For 1 day", onSelect: () => pauseSchedule(act, schedule.name, now + 24 * HOUR), disabled: !ready },
    { label: "Until a time…", onSelect: () => setAsking(true), disabled: !ready },
  ];
  return <>
    <Menu label={`Pause ${schedule.name}`} items={items} triggerClassName="wk-btn" triggerLabel={`Pause ${schedule.name}`} trigger={<><Icon name="pause" size={13} />Pause</>} />
    {asking ? <PauseUntil schedule={schedule} character={character} close={() => setAsking(false)} act={act} /> : null}
  </>;
}

export function alsoShown(schedule: ScheduleShown, her: string): string[] {
  if (!schedule.wakes) return [];
  const files = schedule.prompt_files.slice(1);
  return [
    "The schedule that set it off, and when",
    ...(schedule.does.includes(" prints") ? ["What its check printed"] : []),
    ...(files.length === 0 ? [] : [`Its files, read again for each wake: ${files.join(", ")}`]),
    `What you answered from its conversation since its last wake, and what ${her} replied`,
    "How its last wake ended, if it was stopped or failed",
    `When and where you last wrote to ${her}, and your statuses`,
  ];
}

export function outcome(wake: PastWakeShown): { text: string; tone: string } {
  const sent = wake.sent.length === 0 ? "" : `Sent ${counted(wake.sent.length, "message", "messages")}`;
  const and = sent === "" ? "" : `. ${sent}`;
  switch (wake.ended) {
    case "finished": return sent === "" ? { text: "Nothing sent", tone: "none" } : { text: sent, tone: "" };
    case "limit": return { text: `Stopped at its limit${and}`, tone: "" };
    case "stopped": return { text: `Stopped by you${and}`, tone: "" };
    case "interrupted": return { text: "Stopped for your message, to be picked up again", tone: "" };
    case "failed": return { text: `Failed: ${wake.why ?? ""}`, tone: "bad" };
    case "budget": return { text: `Held back: ${wake.why ?? ""}`, tone: "wait" };
  }
}

export function wakeWho(wake: { sealed: boolean; set_off?: WakeSetOffShown | undefined; woken?: string | undefined }, character: string): ReactNode {
  if (wake.sealed) return "A wake in a sealed thread";
  const setOff = wake.set_off;
  if (setOff === undefined) return wake.woken === undefined || wake.woken === "" ? "A wake" : capital(wake.woken.replace(/^Woken in ".*?" by /u, ""));
  if (setOff.asked !== undefined) return <>Wake {String(setOff.asked)} that {character} asked for</>;
  if (setOff.schedules.length > 0) return <b>{setOff.schedules.join(", ")}</b>;
  return setOff.by_hand ? "A wake started by hand" : "A wake";
}

export function standingWords(view: WakesView): { text: string; tone: string } {
  if (view.stopped) return { text: "Shore is stopped", tone: "off" };
  if (!view.wakes_on) return { text: "Wakes are switched off", tone: "off" };
  if (view.dormant) return { text: "Dormant until you write", tone: "off" };
  return { text: view.wakes_left === 0 ? "Awake" : `Awake · goes dormant after ${counted(view.wakes_left, "more wake", "more wakes")} without you`, tone: "" };
}
