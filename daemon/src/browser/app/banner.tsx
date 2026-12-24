import { useEffect, useState, type ReactNode } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { workspace } from "./state.ts";

const stoppedAt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const SLOW_START_MS = 1000;

function OnceSlow({ children }: { children: ReactNode }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const late = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(late);
  }, []);
  return slow ? children : null;
}

export function ConnectionBanner({ state }: { state: ChromeSnapshot }) {
  if (state.status === "ready") return null;
  if (state.status === "reload_required") return <div className="banner" role="status">Shore was updated. <button type="button" className="button" onClick={() => location.reload()}>Reload</button></div>;
  const banner = <div className="banner" role="status">{state.status === "error" ? state.detail || "Can’t reach Shore." : "Reconnecting…"}
    <button type="button" className="button" onClick={() => workspace.connection.reconnect()}>Retry now</button></div>;
  return state.status === "idle" || state.status === "connecting" ? <OnceSlow>{banner}</OnceSlow> : banner;
}

export function haltedText(since: string | undefined): string {
  const at = since === undefined ? Number.NaN : Date.parse(since);
  const when = Number.isNaN(at) ? "" : ` since ${stoppedAt.format(at)}`;
  return `Shore is paused${when}. Model calls and reminders won’t run until you resume.`;
}

export function HaltBanner({ state }: { state: ChromeSnapshot }) {
  const [resuming, setResuming] = useState(false);
  if (state.halt?.halted !== true) return null;
  const resume = () => {
    setResuming(true);
    void workspace.setHalted(false).catch((error: unknown) => { workspace.report(error); }).finally(() => { setResuming(false); });
  };
  return <div className="banner halted" role="alert">{haltedText(state.halt.since)}
    <button type="button" className="button" disabled={state.status !== "ready" || resuming} onClick={resume}>Resume</button></div>;
}
