import { useEffect, useState, type ReactNode } from "react";
import type { ActivityStatusReport, CallLogResult, ErrorLogResult, HistoryIndexResult, RunningWork, StatusReport } from "../../protocol/operations.ts";
import type { WebRequestList } from "../../protocol/web.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { navigate } from "../app/route.ts";
import { errorText, workspace } from "../app/state.ts";
import { listRequests, requestHistory } from "../request_history.ts";
import { onTrigger } from "../pages/wakes.ts";
import { SettingsSection } from "./layout.tsx";
import { formatNumber, formatTime, Loading, NeedsCharacter, useAction, useOperation } from "./shared.tsx";
import { callTypeLabel, hourRanges, requestStatus } from "./format.ts";


function RequestHistory({ state }: { state: ChromeSnapshot }) {
  const [listing, setListing] = useState<WebRequestList>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const { busy, run } = useAction();
  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void listRequests().then((value) => {
      if (!alive) return;
      setListing(value); setError("");
      for (const item of workspace.getSnapshot().uncertain) if (value.requests.some((request) => request.rid === item.rid)) workspace.acknowledge(item.rid);
    }).catch((failure: unknown) => { if (alive) setError(errorText(failure)); });
    return () => { alive = false; };
  }, [ready, version]);
  const requests = listing?.requests ?? [];
  return <SettingsSection title="Recent requests" description="Recent operations and messages sent from this browser, retained across reloads and daemon restarts until you sign out." actions={<button type="button" className="button" onClick={() => setVersion((value) => value + 1)}>Refresh</button>}>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    {listing !== undefined && requests.length === 0 ? <p className="settings-empty">No recent requests.</p> : null}
    <div className="archive-list">{requests.map((request) => { const status = requestStatus(request); return <div key={request.id} className="archive" aria-label={`${request.label} request`}>
      <div className="archive-main">
        <span className="setting-label">{request.label}</span>
        <span className={`status-text ${status.tone}`}>{status.text}</span>
        <span className="setting-description">{request.character ?? "Daemon"}{request.thread === null ? "" : ` / ${request.thread}`} · {formatTime(new Date(request.started_at).toISOString())}{request.result_omitted ? " · result too large to store" : ""}</span>
      </div>
      {request.phase === "running" ? null : <button type="button" className="button ghost" disabled={busy} onClick={() => void run(async () => { await requestHistory(`/${request.id}/acknowledge`); workspace.acknowledge(request.rid); setVersion((value) => value + 1); return undefined; })}>{request.phase === "uncertain" ? "Acknowledge" : "Dismiss"}</button>}
    </div>; })}</div>
  </SettingsSection>;
}

function messages(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? "message" : "messages"}`;
}

function activityText(activity: ActivityStatusReport): string {
  if (!activity.has_sufficient_heatmap) return `Not enough messages to determine activity hours (${formatNumber(activity.message_count)} so far).`;
  const busy = hourRanges(activity.hour_classifications.map((hour) => hour === "peak"));
  const quiet = hourRanges(activity.hour_classifications.map((hour) => hour === "trough"));
  return [
    busy.length === 0 ? "" : `Busiest ${busy.join(", ")}.`,
    quiet.length === 0 ? "" : `Quietest ${quiet.join(", ")}.`,
    `Average ${activity.sessions_per_day.toFixed(1)} sessions/day across ${messages(activity.message_count)} (daemon timezone).`,
  ].filter(Boolean).join(" ");
}

function indexText(index: HistoryIndexResult): string {
  if ("error" in index) return index.error;
  const failing = index.background.failures === 0 ? "" : ` Indexing failed ${formatNumber(index.background.failures)} ${index.background.failures === 1 ? "time" : "times"}${index.background.last_error === undefined ? "" : `: ${index.background.last_error}`}${index.background.retry_in_secs === undefined ? "" : `. Retrying in ${seconds(index.background.retry_in_secs * 1000)}`}.`;
  return `${messages(index.messages)} indexed.${failing}`;
}

function Details({ report }: { report: StatusReport }) {
  const rows: [string, ReactNode][] = [
    ["Tokens", `${formatNumber(report.tokens.input)} in · ${formatNumber(report.tokens.output)} out · ${formatNumber(report.tokens.cache_read)} cache read · ${formatNumber(report.tokens.cache_write)} cache write`],
    ["Active hours", report.activity === null ? "Unknown" : activityText(report.activity)],
    ["Search index", report.history_index === null ? "Not configured" : indexText(report.history_index)],
    ["Configuration folder", <span className="mono">{report.config_dir}</span>],
    ["Data folder", <span className="mono">{report.data_dir}</span>],
    ["Cache folder", <span className="mono">{report.cache_dir}</span>],
  ];
  return <>
    <div className="stat-grid">
      <div className="stat"><div className="stat-label">Turns</div><div className="stat-value">{formatNumber(report.turn_count)}</div></div>
      <div className="stat"><div className="stat-label">Context tokens</div><div className="stat-value">{formatNumber(report.context_tokens)}</div></div>
      <div className="stat"><div className="stat-label">Model</div><div className="stat-value small mono">{report.active_model ?? "—"}</div></div>
    </div>
    <div className="rows padded"><dl className="kv">{rows.map(([label, value]) => <div key={label} className="kv-row"><dt>{label}</dt><dd>{value}</dd></div>)}</dl></div>
  </>;
}

export function seconds(ms: number): string {
  if (ms < 1000) return `${String(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${String(Math.floor(ms / 60_000))} min ${String(Math.round((ms % 60_000) / 1000))} s`;
}

const DOING = { message: ["Replying", " in"], wake: ["Running wake", " in"], compaction: ["Compacting", ""] } as const;

function doing({ kind, thread }: RunningWork): string {
  const [what, where] = DOING[kind];
  return thread === null ? what : `${what}${where} “${thread}”`;
}

function Now({ report }: { report: StatusReport }) {
  const work = report.running?.work.filter((item) => item.character === report.character) ?? [];
  const reminders = (report.reminders ?? []).filter((reminder) => !onTrigger(reminder));
  const triggers = (report.reminders ?? []).length - reminders.length;
  const next = reminders.find((reminder) => reminder.wake_paused === undefined);
  const paused = (report.reminders ?? []).filter((reminder) => reminder.wake_paused !== undefined).length;
  return <SettingsSection title="Current status">
    <div className="rows padded diagnosis">
      {work.length === 0 ? <p>Idle (no active replies, wakes, or compactions).</p> : work.map((item, index) => <p key={index}>{doing(item)} for {seconds(item.running_secs * 1000)}, since {formatTime(item.started_at)}.</p>)}
      {report.running?.shutdown === null || report.running?.shutdown === undefined ? null : <p className="status-text wait">Daemon is shutting down. In-flight work has until {formatTime(report.running.shutdown.deadline)} to finish.</p>}
      {reminders.length === 0 ? <p>No reminders scheduled.</p>
        : <p>{reminders.length === 1 ? "1 reminder scheduled" : `${formatNumber(reminders.length)} reminders scheduled`}.{next === undefined ? "" : ` Next at ${formatTime(next.at)}: “${next.note}”`}</p>}
      {triggers === 0 ? null : <p>{triggers === 1 ? "1 reminder on a trigger." : `${formatNumber(triggers)} reminders on a trigger.`}</p>}
      {paused === 0 ? null : <p>{paused === 1 ? "1 reminder paused." : `${formatNumber(paused)} reminders paused.`}</p>}
    </div>
  </SettingsSection>;
}

const ENDINGS: Readonly<Record<string, string>> = { end_turn: "Finished", stop: "Finished", max_tokens: "Max tokens reached", length: "Max tokens reached", tool_use: "Tool call", tool_calls: "Tool call", refusal: "Refused" };

function Calls({ calls, errors }: { calls: CallLogResult | undefined; errors: ErrorLogResult | undefined }) {
  const listing = calls !== undefined && "entries" in calls ? calls : undefined;
  return <SettingsSection title="Recent model calls" description="Most recent model calls across replies and wakes.">
    {listing?.enabled === false ? <p className="settings-empty">Call logging is disabled.</p> : null}
    {listing?.entries.length === 0 ? <p className="settings-empty">No calls yet.</p> : null}
    {listing === undefined || listing.entries.length === 0 ? null : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Time</th><th>Type</th><th>Model</th><th className="number">Duration</th><th>Status</th></tr></thead>
      <tbody>{listing.entries.map((entry) => <tr key={entry.id} className={entry.error === null ? "" : "bad-row"}>
        <td className="moment">{formatTime(entry.ts)}</td><td>{entry.call_type === null ? "—" : callTypeLabel(entry.call_type)}</td><td className="mono">{entry.model ?? "—"}</td>
        <td className="number">{entry.duration_ms === null ? "—" : seconds(entry.duration_ms)}</td>
        <td className={entry.error === null ? "" : "form-error"}>{entry.error ?? ENDINGS[entry.finish_reason ?? ""] ?? entry.finish_reason ?? "—"}</td>
      </tr>)}</tbody>
    </table></div>}
    {errors === undefined || errors.errors.recent.length + errors.key_fallbacks.recent.length === 0 ? null : <div className="rows padded diagnosis">
      {errors.errors.recent.map((entry, index) => <p key={`e:${String(index)}`} className="status-text bad">{formatTime(entry.timestamp)}: {entry.message}</p>)}
      {errors.key_fallbacks.recent.map((entry, index) => <p key={`k:${String(index)}`}>{formatTime(entry.timestamp)}: {entry.provider} key “{entry.from_key}” failed for {entry.model} ({entry.reason}). {entry.to_key === undefined ? "No fallback key available." : `Fell back to “${entry.to_key}”.`}</p>)}
    </div>}
  </SettingsSection>;
}

const MCP = { connected: "connected", unavailable: "unavailable", retrying: "retrying", invalid: "misconfigured" } as const;

function Connections({ report }: { report: StatusReport }) {
  const servers = report.mcp?.servers ?? [];
  const halts = report.keepalive_halts.filter((halt) => halt.character === report.character);
  return <SettingsSection title="Tools and connections">
    <div className="rows padded diagnosis">
      {servers.length === 0 ? <p>No MCP servers configured.</p> : servers.map((server) => <p key={server.name} className={server.state === "connected" ? "" : "status-text bad"}>
        {server.name} is {MCP[server.state]}{server.state === "connected" ? ` (${formatNumber(server.connected_tools)} tools)` : ""}{server.last_error === null ? "" : `: ${server.last_error}`}{server.next_retry_at === null ? "" : `. Retrying at ${formatTime(server.next_retry_at)}`}.
      </p>)}
      {halts.map((halt, index) => <p key={index} className="status-text bad">Cache keepalive for {halt.model} halted at {formatTime(halt.at)}: {halt.reason}</p>)}
      {report.pending_deferred_edit_count === 0 ? null : <p>{formatNumber(report.pending_deferred_edit_count)} deferred {report.pending_deferred_edit_count === 1 ? "edit" : "edits"} waiting for the active reply to finish{report.pending_deferred_edits.length === 0 ? "" : `: ${report.pending_deferred_edits.join(", ")}`}.</p>}
    </div>
  </SettingsSection>;
}

export function DiagnosticsPage({ state }: { state: ChromeSnapshot }) {
  const chosen = state.character !== null;
  const status = useOperation(state, "status", {}, [state.thread], chosen);
  const calls = useOperation(state, "call_log", { count: 10 }, [], chosen);
  const errors = useOperation(state, "error_log", { count: 5 }, [], chosen);
  if (state.character === null) return <><NeedsCharacter state={state} /><RequestHistory state={state} /></>;
  const refresh = () => { status.refresh(); calls.refresh(); errors.refresh(); };
  return <>
    <div className="settings-section-head"><div><p className="settings-description">Current status and recent model calls for {state.character}.</p>
      <p className="settings-description">View scheduled reminders and wake history on the <button type="button" className="link-button" onClick={() => navigate({ view: "activity" })}>Activity page</button>.</p></div>
      <button type="button" className="button" onClick={refresh}>Refresh</button></div>
    <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <>
      <Now report={status.data} />
    </>}</Loading>
    <Loading error={calls.error} ready={calls.data !== undefined}><Calls calls={calls.data} errors={errors.data} /></Loading>
    {status.data === undefined ? null : <Connections report={status.data} />}
    <RequestHistory state={state} />
    <SettingsSection title="Details">
      <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <Details report={status.data} />}</Loading>
    </SettingsSection>
  </>;
}
