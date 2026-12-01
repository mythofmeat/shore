import { useEffect, useState } from "react";
import type { CallLogResult } from "../../protocol/CallLogResult.ts";
import type { ErrorLogResult } from "../../protocol/ErrorLogResult.ts";
import type { StatusReport } from "../../protocol/StatusReport.ts";
import type { WebRequestList } from "../../protocol/WebRequestList.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { errorText, workspace } from "../app/state.ts";
import { listRequests, requestHistory } from "../request_history.ts";
import { fieldLabel } from "../ui/Field.tsx";
import { SettingsSection } from "./layout.tsx";
import { formatNumber, formatTime, Loading, NeedsCharacter, useAction, useOperation } from "./shared.tsx";
import { Tree } from "./tree.tsx";
import { requestStatus } from "./format.ts";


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

const SECTION_FIELDS: Record<string, readonly (keyof StatusReport)[]> = {
  conversation: ["turn_count", "context_tokens", "active_model", "tokens"],
  folders: ["config_dir", "data_dir", "cache_dir"],
  autonomy: ["autonomy"], triggers: ["triggers"], activity: ["activity"], history_index: ["history_index"], mcp: ["mcp"], keepalive: ["keepalive_halts"], edits: ["pending_deferred_edit_count", "pending_deferred_edits"],
};

function StatusView({ report }: { report: StatusReport }) {
  const [section, setSection] = useState("all");
  const sections = [...new Set(["conversation", "folders", ...report.sections.filter((name) => SECTION_FIELDS[name] !== undefined), "edits"])];
  const shown = section === "all" ? sections : [section];
  return <>
    <div className="stat-grid">
      <div className="stat"><div className="stat-label">Turns</div><div className="stat-value">{formatNumber(report.turn_count)}</div></div>
      <div className="stat"><div className="stat-label">Context tokens</div><div className="stat-value">{formatNumber(report.context_tokens)}</div></div>
      <div className="stat"><div className="stat-label">Model</div><div className="stat-value small mono">{report.active_model ?? "—"}</div></div>
    </div>
    <div className="usage-controls"><select className="select" aria-label="Status section" value={section} onChange={(event) => setSection(event.target.value)}>
      <option value="all">All sections</option>{sections.map((name) => <option key={name} value={name}>{fieldLabel(name)}</option>)}
    </select></div>
    {shown.map((name) => <div key={name} className="rows padded status-section"><div className="setting-label">{fieldLabel(name)}</div>
      {(() => {
        const fields = (SECTION_FIELDS[name] ?? []).filter((key) => report[key] !== undefined);
        return fields.length === 1 && fields[0] !== undefined ? <Tree value={report[fields[0]]} /> : <Tree value={Object.fromEntries(fields.map((key) => [key, report[key]]))} />;
      })()}
    </div>)}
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

const CALLS: Readonly<Record<string, string>> = { message: "Reply", tool_loop: "Reply, after a tool", wake: "Wake", compaction: "Compaction", subagent: "Subagent", keepalive: "Cache keepalive" };
const ENDINGS: Readonly<Record<string, string>> = { end_turn: "Finished", stop: "Finished", max_tokens: "Stopped at the length limit", length: "Stopped at the length limit", tool_use: "Asked for a tool", tool_calls: "Asked for a tool" };

function Calls({ calls, errors }: { calls: CallLogResult | undefined; errors: ErrorLogResult | undefined }) {
  const listing = calls !== undefined && "entries" in calls ? calls : undefined;
  return <SettingsSection title="Recent calls to the model" description="Each reply or wake is one or more calls, newest first. Traces & call log has what each one sent and got back.">
    {listing?.enabled === false ? <p className="settings-empty">Calls aren’t being kept.</p> : null}
    {listing?.entries.length === 0 ? <p className="settings-empty">No calls yet.</p> : null}
    {listing === undefined || listing.entries.length === 0 ? null : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>When</th><th>For</th><th>Model</th><th className="number">Took</th><th>How it ended</th></tr></thead>
      <tbody>{listing.entries.map((entry) => <tr key={entry.id} className={entry.error === null ? "" : "bad-row"}>
        <td>{formatTime(entry.ts)}</td><td>{CALLS[entry.call_type ?? ""] ?? entry.call_type ?? "—"}</td><td className="mono">{entry.model ?? "—"}</td>
        <td className="number">{entry.duration_ms === null ? "—" : seconds(entry.duration_ms)}</td>
        <td className={entry.error === null ? "" : "form-error"}>{entry.error ?? ENDINGS[entry.finish_reason ?? ""] ?? entry.finish_reason ?? "—"}</td>
      </tr>)}</tbody>
    </table></div>}
    {errors === undefined || errors.errors.recent.length + errors.key_fallbacks.recent.length === 0 ? null : <div className="rows padded diagnosis">
      {errors.errors.recent.map((entry, index) => <p key={`e:${String(index)}`} className="status-text bad">{formatTime(entry.timestamp)}: {entry.message}</p>)}
      {errors.key_fallbacks.recent.map((entry, index) => <p key={`k:${String(index)}`}>{formatTime(entry.timestamp)}: {entry.provider} moved from its key {entry.from_key} to {entry.to_key ?? "none"} for {entry.model}, because {entry.reason}.</p>)}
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
      {report.pending_deferred_edit_count === 0 ? null : <p>{formatNumber(report.pending_deferred_edit_count)} {report.pending_deferred_edit_count === 1 ? "edit waits" : "edits wait"} for the reply that’s running to finish.</p>}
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
    <div className="settings-section-head"><p className="settings-description">What {state.character} is doing, when it next wakes, and how its recent calls to the model went. Everything the daemon reports is at the end.</p>
      <button type="button" className="button" onClick={refresh}>Refresh</button></div>
    <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <>
      <Now report={status.data} />
      <Wakes report={status.data} />
    </>}</Loading>
    <Loading error={calls.error} ready={calls.data !== undefined}><Calls calls={calls.data} errors={errors.data} /></Loading>
    {status.data === undefined ? null : <Connections report={status.data} />}
    <RequestHistory state={state} />
    <SettingsSection title="Everything the daemon reports">
      <Loading error={status.error} ready={status.data !== undefined}>{status.data === undefined ? null : <StatusView report={status.data} />}</Loading>
    </SettingsSection>
  </>;
}
