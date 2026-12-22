import { useEffect, type ReactNode } from "react";
import type { AgyPlanLimitsReport, ClaudePlanLimitsReport, CredentialStatus, PlanLimit, ProviderStatus } from "../../protocol/operations.ts";
import { workspace } from "../app/state.ts";
import { agyPlanLimits, claudePlanLimits, PLAN_WINDOWS, type NamedPlanLimit } from "../budget_display.ts";
import { sentenceCase } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { formatTime, useAction, useOperation } from "./shared.tsx";

export const OWN_SIGN_IN = "agy";

export const STANDING: Record<CredentialStatus["standing"], { label: string; tone: string }> = {
  works: { label: "Valid", tone: "ok" },
  invalid: { label: "Rejected", tone: "warn" },
  over_quota: { label: "Over quota", tone: "warn" },
  signed_out: { label: "Signed out", tone: "warn" },
  missing: { label: "Missing", tone: "warn" },
  not_checked: { label: "Unchecked", tone: "off" },
};

const SOON_MS = 2000;

export const isNext = (credential: CredentialStatus) => credential.next === true;
const isSettling = (credential: CredentialStatus) => credential.checking === true || isNext(credential);

export function canUse(provider: ProviderStatus, credential: CredentialStatus): boolean {
  if (provider.selection !== "manual" || credential.standing === "signed_out") return false;
  return credential.in_use ? provider.credentials.some(isNext) : !isNext(credential);
}

export function selectionLine(provider: ProviderStatus): string {
  if (provider.selection === "manual") {
    const next = provider.credentials.find(isNext);
    return next === undefined ? "Manual (stays on the chosen login)" : `Switches to ${next.name} when replies in progress have finished`;
  }
  if (provider.pinned !== null) return `Pinned to ${provider.pinned}`;
  return "Automatic (first working key in order)";
}

export function useProviderList(state: ChromeSnapshot) {
  const providers = useOperation(state, "list_providers", {}, []);
  useEffect(() => {
    if (providers.data?.providers.some((provider) => provider.credentials.some(isSettling)) !== true) return undefined;
    const soon = setTimeout(providers.refresh, SOON_MS);
    return () => clearTimeout(soon);
  }, [providers.data, providers.refresh]);
  return providers;
}

const PLAN_ACTIONS = { warn: "warns only", block: "blocks", pause_background: "pauses background work", pause_wakes: "pauses wakes" } as const;

export function pastLimit(limit: PlanLimit, plan: string): string {
  if (!limit.over_limit) return "";
  return `exceeded ${String(Math.round(limit.limit_at * 100))}% threshold (${limit.action === "block" ? `blocks ${plan} calls` : PLAN_ACTIONS[limit.action]})`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dayAndClock = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export function resetWords(at: string | null, now: number): string {
  if (at === null) return "no reset reported";
  const time = Date.parse(at);
  return `resets ${(time - now < DAY_MS ? clock : dayAndClock).format(time)}`;
}

export function LimitLine({ name, label = name, used, resets, status, past = "" }: { name: string; label?: string; used: number; resets: string | null; status: PlanLimit["status"]; past?: string }) {
  const percent = Math.round(used * 100);
  const filled = Math.min(100, Math.max(0, percent));
  return <div className="limit">
    <span className="limit-name">{name}</span>
    <div className={`budget-track ${status}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={filled}><span style={{ width: `${String(filled)}%` }} /></div>
    <span className="limit-used">{percent}%</span>
    <span className="limit-resets" title={resets === null ? undefined : formatTime(resets)}>{resetWords(resets, Date.now())}</span>
    {past === "" ? null : <span className="limit-past">{sentenceCase(past)}</span>}
  </div>;
}

function windowName(window: CredentialStatus["windows"][number]): string {
  return sentenceCase(window.window === "five_hour" || window.window === "seven_day" ? PLAN_WINDOWS[window.window].name : window.label);
}

function Login({ provider, credential, plan, limits, changed }: { provider: ProviderStatus; credential: CredentialStatus; plan: string; limits: readonly NamedPlanLimit[]; changed: () => void }) {
  const { busy, run } = useAction();
  const unmeasured = limits.filter(({ limit }) => limit.over_limit && !credential.windows.some((window) => window.window === limit.window));
  const signedOut = credential.standing === "signed_out";
  return <li className="login">
    <div className="login-head">
      <span className="setting-label">{credential.name}</span>
      {credential.plan === undefined ? null : <span className="login-plan">{credential.plan}</span>}
      <span className="login-end">
        {credential.in_use ? <span className="tag">In use</span> : null}
        {isNext(credential) ? <span className="tag">Next</span> : null}
        {signedOut || credential.windows.length === 0 ? <span className="login-plan">{STANDING[credential.standing].label}</span> : null}
        {canUse(provider, credential) ? <button type="button" className="button small" disabled={busy} aria-label={`${credential.in_use ? "Keep using" : "Use"} ${credential.name}`} onClick={() => void run(async () => {
          const { message } = await workspace.actions.run("select_credential", { provider: provider.name, credential: credential.name });
          changed();
          return message;
        })}>{credential.in_use ? "Keep" : "Use"}</button> : null}
      </span>
    </div>
    {credential.windows.map((window) => {
      const limit = credential.in_use ? limits.find((each) => each.limit.window === window.window)?.limit : undefined;
      return <LimitLine key={window.window} name={windowName(window)} label={`${credential.name}: ${windowName(window)}`} used={window.percent_used} resets={window.resets_at} status={window.percent_used >= 1 ? "over_limit" : limit?.status ?? "ok"} past={limit === undefined ? "" : pastLimit(limit, plan)} />;
    })}
    {credential.in_use ? unmeasured.map(({ name, limit }) => <p key={name} className="limit-past">{name} {pastLimit(limit, plan)}</p>) : null}
  </li>;
}

const isAgy = (provider: ProviderStatus) => provider.sdk === OWN_SIGN_IN;

export function LoginLimits({ providers, claude, agy, changed, none }: { providers: readonly ProviderStatus[]; claude: ClaudePlanLimitsReport | null; agy: AgyPlanLimitsReport | null; changed: () => void; none: ReactNode }) {
  const shown = providers.filter((provider) => provider.enabled && provider.selection === "manual" && (provider.credentials.length > 1 || provider.credentials.some((credential) => credential.windows.length > 0)));
  const measured = (own: boolean) => shown.some((provider) => isAgy(provider) === own && provider.credentials.some((credential) => credential.in_use && credential.windows.length > 0));
  const loose = [
    ...(claude === null || measured(false) ? [] : claudePlanLimits(claude).map((limit) => ({ ...limit, plan: "Claude" }))),
    ...(agy === null || measured(true) ? [] : agyPlanLimits(agy).map((limit) => ({ ...limit, plan: "agy" }))),
  ];
  if (shown.length + loose.length === 0) return none;
  return <>
    {shown.map((provider) => {
      const own = isAgy(provider);
      const limits = own ? agy === null ? [] : agyPlanLimits(agy) : claude === null ? [] : claudePlanLimits(claude);
      const plan = own ? "agy" : "Claude";
      const named = shown.filter((each) => isAgy(each) === own).length > 1 ? provider.name : plan;
      return <div key={provider.name} className="login-group">
        <h3 className="login-provider">{named}</h3>
        <ul className="rows" aria-label={`${named} logins`}>{provider.credentials.map((credential) => <Login key={credential.name} provider={provider} credential={credential} plan={plan} limits={limits} changed={changed} />)}</ul>
        {provider.credentials.some(isNext) ? <p className="setting-description">{selectionLine(provider)}</p> : null}
      </div>;
    })}
    {loose.length === 0 ? null : <div className="rows login">{loose.map(({ name, limit, plan }) => <LimitLine key={name} name={sentenceCase(name)} used={limit.percent_used} resets={limit.resets_at} status={limit.status} past={pastLimit(limit, plan)} />)}</div>}
  </>;
}
