import { useEffect, useState, type ReactNode } from "react";
import type { CallLogResult } from "../../protocol/CallLogResult.ts";
import type { ErrorLogResult } from "../../protocol/ErrorLogResult.ts";
import type { ActivityStatusReport } from "../../protocol/ActivityStatusReport.ts";
import type { HistoryIndexResult } from "../../protocol/HistoryIndexResult.ts";
import type { StatusReport } from "../../protocol/StatusReport.ts";
import type { WebRequestList } from "../../protocol/WebRequestList.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { errorText, workspace } from "../app/state.ts";
import { listRequests, requestHistory } from "../request_history.ts";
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
  return <SettingsSection title="Recent requests" description="Changes and messages sent from this browser, kept across reloads and daemon restarts until you sign out." actions={<button type="button" className="button" onClick={() => setVersion((value) => value + 1)}>Refresh</button>}>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    {listing !== undefined && requests.length === 0 ? <p className="settings-empty">No recent requests.</p> : null}
    <div className="archive-list">{requests.map((request) => { const status = requestStatus(request); return <div key={request.id} className="archive" aria-label={`${request.label} request`}>
      <div className="archive-main">
        <span className="setting-label">{request.label}</span>
        <span className={`status-text ${status.tone}`}>{status.text}</span>
        <span className="setting-description">{request.character ?? "Daemon"}{request.thread === null ? "" : ` / ${request.thread}`} · {formatTime(new Date(request.started_at).toISOString())}{request.result_omitted ? " · result too large to keep" : ""}</span>
      </div>
      {request.phase === "running" ? null : <button type="button" className="button ghost" disabled={busy} onClick={() => void run(async () => { await requestHistory(`/${request.id}/acknowledge`); workspace.acknowledge(request.rid); setVersion((value) => value + 1); return undefined; })}>{request.phase === "uncertain" ? "I checked it" : "Dismiss"}</button>}
    </div>; })}</div>
  </SettingsSection>;
}

function messages(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? "message" : "messages"}`;
}

function activityText(activity: ActivityStatusReport): string {
  if (!activity.has_sufficient_heatmap) return `Not enough messages yet to tell when you usually write (${formatNumber(activity.message_count)} so far).`;
  const busy = hourRanges(activity.hour_classifications.map((hour) => hour === "peak"));
  const quiet = hourRanges(activity.hour_classifications.map((hour) => hour === "trough"));
  return [
    busy.length === 0 ? "" : `Busiest ${busy.join(", ")}.`,
    quiet.length === 0 ? "" : `Quietest ${quiet.join(", ")}.`,
    `About ${activity.sessions_per_day.toFixed(1)} conversations a day, from ${messages(activity.message_count)}, in the daemon’s time zone.`,
  ].filter(Boolean).join(" ");
}

function indexText(index: HistoryIndexResult): string {
  if ("error" in index) return index.error;
  const failing = index.background.failures === 0 ? "" : ` Adding to it has failed ${formatNumber(index.background.failures)} ${index.background.failures === 1 ? "time" : "times"}${index.background.last_error === undefined ? "" : `: ${index.background.last_error}`}${index.background.retry_in_secs === undefined ? "" : `. It tries again in ${seconds(index.background.retry_in_secs * 1000)}`}.`;
  return `${messages(index.messages)} can be searched.${failing}`;
}

function Details({ report }: { report: StatusReport }) {
  const rows: [string, ReactNode][] = [
    ["Tokens", `${formatNumber(report.tokens.input)} in · ${formatNumber(report.tokens.output)} out · ${formatNumber(report.tokens.cache_read)} read from the cache · ${formatNumber(report.tokens.cache_write)} written to it`],
    ["When you write", report.activity === null ? "Not known" : activityText(report.activity)],
    ["Search", report.history_index === null ? "Not set up" : indexText(report.history_index)],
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

const DOING = { message: "Replying", wake: "In a wake" } as const;

function Now({ report }: { report: StatusReport }) {
  const work = report.running?.work.filter((item) => item.character === report.character) ?? [];
  const autonomy = report.autonomy;
  return <SettingsSection title="Right now">
    <div className="rows padded diagnosis">
      {work.length === 0 ? <p>Not replying or in a wake.</p> : work.map((item, index) => <p key={index}>{DOING[item.kind]}{item.thread === null ? "" : ` in “${item.thread}”`} for {seconds(item.running_secs * 1000)}, since {formatTime(item.started_at)}.</p>)}
      {report.running?.shutdown === null || report.running?.shutdown === undefined ? null : <p className="status-text wait">The daemon is stopping. Work already running has until {formatTime(report.running.shutdown.deadline)} to finish.</p>}
      {autonomy === null ? null : autonomy.state === "Dormant"
        ? <p>Dormant: {report.character} won’t wake on its own again until you write.</p>
        : <p>Awake: {report.character} wakes on its own, and goes dormant after {formatNumber(autonomy.dormant_after_wakes)} wakes in a row without you. That count is at {formatNumber(autonomy.wakes_without_user)}.</p>}
    </div>
  </SettingsSection>;
}

function Wakes({ report }: { report: StatusReport }) {
  const triggers = report.triggers;
  const events = report.autonomy?.recent_events.slice(-5).reverse() ?? [];
  if (triggers === undefined) return null;
  const next = triggers.next_wake;
  return <SettingsSection title="Next wake">
    <div className="rows padded diagnosis">
      {!triggers.enabled ? <p>Wakes are off for {report.character}.</p> : next === undefined ? <p>No wake is due.</p> : <p>{next.trigger === "" ? "A wake it asked for" : `The trigger “${next.trigger}”`}{next.thread === undefined ? "" : ` in “${next.thread}”`}, at {formatTime(next.at)}.</p>}
      {triggers.not_running.map((line) => <p key={line} className="status-text bad">{line}</p>)}
    </div>
    {triggers.triggers.length + triggers.asked.length === 0 ? null : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Wake</th><th>What it does</th><th>Now</th></tr></thead>
      <tbody>
        {triggers.triggers.map((item) => <tr key={`t:${item.name}`}><td className="mono">{item.name}</td><td>{item.does}</td><td>{item.status}</td></tr>)}
        {triggers.asked.map((item, index) => <tr key={`a:${String(index)}`}><td>Asked for in “{item.thread}”</td><td>{item.does}</td><td>{item.status}</td></tr>)}
      </tbody>
    </table></div>}
    {events.length === 0 ? null : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>When</th><th>Last wakes</th><th>Detail</th></tr></thead>
      <tbody>{events.map((event, index) => <tr key={index} className={event.kind === "call_failed" || event.kind === "timeout" ? "bad-row" : ""}><td>{formatTime(event.timestamp)}</td><td>{event.kind.replaceAll("_", " ")}</td><td>{event.detail}</td></tr>)}</tbody>
    </table></div>}
  </SettingsSection>;
}

const ENDINGS: Readonly<Record<string, string>> = { end_turn: "Finished", stop: "Finished", max_tokens: "Stopped at the length limit", length: "Stopped at the length limit", tool_use: "Asked for a tool", tool_calls: "Asked for a tool" };

function Calls({ calls, errors }: { calls: CallLogResult | undefined; errors: ErrorLogResult | undefined }) {
  const listing = calls !== undefined && "entries" in calls ? calls : undefined;
  return <SettingsSection title="Recent calls to the model" description="Each reply or wake is one or more calls, newest first. Traces & call log has what each one sent and got back.">
    {listing?.enabled === false ? <p className="settings-empty">Calls aren’t being kept.</p> : null}
    {listing?.entries.length === 0 ? <p className="settings-empty">No calls yet.</p> : null}
    {listing === undefined || listing.entries.length === 0 ? null : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>When</th><th>For</th><th>Model</th><th className="number">Took</th><th>How it ended</th></tr></thead>
      <tbody>{listing.entries.map((entry) => <tr key={entry.id} className={entry.error === null ? "" : "bad-row"}>
        <td>{formatTime(entry.ts)}</td><td>{entry.call_type === null ? "—" : callTypeLabel(entry.call_type)}</td><td className="mono">{entry.model ?? "—"}</td>
        <td className="number">{entry.duration_ms === null ? "—" : seconds(entry.duration_ms)}</td>
        <td className={entry.error === null ? "" : "form-error"}>{entry.error ?? ENDINGS[entry.finish_reason ?? ""] ?? entry.finish_reason ?? "—"}</td>
      </tr>)}</tbody>
    </table></div>}
    {errors === undefined || errors.errors.recent.length + errors.key_fallbacks.recent.length === 0 ? null : <div className="rows padded diagnosis">
      {errors.errors.recent.map((entry, index) => <p key={`e:${String(index)}`} className="status-text bad">{formatTime(entry.timestamp)}: {entry.message}</p>)}
      {errors.key_fallbacks.recent.map((entry, index) => <p key={`k:${String(index)}`}>{formatTime(entry.timestamp)}: {entry.provider} couldn’t use its key “{entry.from_key}” for {entry.model}, because {entry.reason}. {entry.to_key === undefined ? "It had no other key to try." : `It used “${entry.to_key}” instead.`}</p>)}
    </div>}
  </SettingsSection>;
}

const MCP = { connected: "connected", unavailable: "unavailable", retrying: "trying again", invalid: "set up wrongly" } as const;

function Connections({ report }: { report: StatusReport }) {
  const servers = report.mcp?.servers ?? [];
  const halts = report.keepalive_halts.filter((halt) => halt.character === report.character);
  return <SettingsSection title="Tools and connections">
    <div className="rows padded diagnosis">
      {servers.length === 0 ? <p>No MCP servers are set up.</p> : servers.map((server) => <p key={server.name} className={server.state === "connected" ? "" : "status-text bad"}>
        {server.name} is {MCP[server.state]}{server.state === "connected" ? `, with ${formatNumber(server.connected_tools)} tools` : ""}{server.last_error === null ? "" : `: ${server.last_error}`}{server.next_retry_at === null ? "" : `. It tries again at ${formatTime(server.next_retry_at)}`}.
      </p>)}
      {halts.map((halt, index) => <p key={index} className="status-text bad">Keeping {halt.model}’s cache warm stopped at {formatTime(halt.at)}: {halt.reason}</p>)}
      {report.pending_deferred_edit_count === 0 ? null : <p>{formatNumber(report.pending_deferred_edit_count)} {report.pending_deferred_edit_count === 1 ? "edit waits" : "edits wait"} for the reply that’s running to finish{report.pending_deferred_edits.length === 0 ? "" : `: ${report.pending_deferred_edits.join(", ")}`}.</p>}
    </div>
  </SettingsSection>;
}

export function DiagnosticsPage({ state }: { state: ChromeSnapshot }) {
  const chosen = state.character !== null;
  const status = useOperation(state, "status", {}, [state.thread], chosen);
  const calls = useOperation(state, "call_log", { count: 10 }, [], chosen);
  const errors = useOperation(state, "error_log", { count: 5 }, [], chosen);
  if (state.character === null) return <><NeedsCharacter /><RequestHistory state={state} /></>;
  const refresh = () => { status.refresh(); calls.refresh(); errors.refresh(); };
  return <>
    <div className="settings-section-head"><p className="settings-description">What {state.character} is doing, when it next wakes, and how its recent calls to the model went.</p>
      <button type="button" className="button" onClick={refresh}>Refresh</button></div>
    <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <>
      <Now report={status.data} />
      <Wakes report={status.data} />
    </>}</Loading>
    <Loading error={calls.error} ready={calls.data !== undefined}><Calls calls={calls.data} errors={errors.data} /></Loading>
    {status.data === undefined ? null : <Connections report={status.data} />}
    <RequestHistory state={state} />
    <SettingsSection title="Details">
      <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <Details report={status.data} />}</Loading>
    </SettingsSection>
  </>;
}
