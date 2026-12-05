import type { OperationInput, OperationName } from "../operations/types.ts";
import type { CredentialStanding, CredentialStatus, CredentialTested, CredentialWindow, ProviderChanged, ProviderListing, ProviderModelListing, ProviderPresetListing, ProviderRefreshed, ProviderRemoved, ProvidersRefreshed, ProviderStatus, SignInStarted } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { charCount, screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, optional, text, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, type Terminal } from "./terminal.ts";
import { parseTimestamp } from "./transcript.ts";
import { count, empty, fixed, hidden, Meter, note, Rows, section, Table, type Tint } from "./vocab.ts";

const DOT = " · ";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function shortWhen(stamp: string): string {
  const date = parseTimestamp(stamp);
  if (date === undefined) return stamp;
  const hour = date.getHours();
  return `${DAYS[date.getDay()] ?? ""} ${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(date.getMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

export function loginWindows(screen: Screen, windows: readonly CredentialWindow[]): string {
  const width = Math.max(...windows.map((window) => charCount(window.label)));
  return windows.map((window) => {
    const detail: string[] = [];
    if (window.resets_at !== null && window.resets_at !== "") detail.push(`resets ${shortWhen(window.resets_at)}`);
    if (window.limit_set) detail.push(`limit ${String(Math.round(window.limit * 100))}%${window.at_limit ? ", reached" : ""}`);
    else if (window.at_limit) detail.push("moves on when another login has room");
    return new Meter(window.percent_used, 1).row(screen, window.label, width, detail.join(DOT));
  }).join("");
}

function money(value: number): string {
  return `$${fixed(value, 2)}`;
}

function providerHead(screen: Screen, provider: ProviderStatus): string {
  const head = new Rows();
  head.add(provider.name, `${provider.sdk}${provider.discovery_enabled ? `${DOT}discovery` : ""}`, { mark: provider.enabled ? "on" : "off", tone: provider.enabled ? "plain" : "muted" });
  return head.drawn(screen);
}

function credentialLabel(provider: ProviderStatus): string {
  return provider.credentials.some((credential) => credential.kind === "login") ? "logins" : "keys";
}

function credentialSummary(provider: ProviderStatus): readonly [string, Tint] {
  if (provider.no_auth) return ["none needed", "plain"];
  const { credentials } = provider;
  const missing = credentials.filter((credential) => credential.enabled && credential.standing === "missing").map((credential) => credential.name);
  const bad = credentials.filter((credential) => credential.enabled && (credential.standing === "invalid" || credential.standing === "signed_out")).map((credential) => credential.name);
  const using = credentials.find((credential) => credential.in_use)?.name;
  const parts = [String(credentials.length)];
  if (using !== undefined) parts.push(`using ${using}`);
  if (missing.length > 0) parts.push(`${String(missing.length)} missing: ${missing.join(", ")}`);
  if (bad.length > 0) parts.push(`rejected: ${bad.join(", ")}`);
  return [parts.join(DOT), bad.length > 0 || (using === undefined && missing.length > 0) ? "warn" : "plain"];
}

const STANDING_WORDS: Readonly<Record<CredentialStanding, string>> = { works: "works", invalid: "rejected", over_quota: "over quota", signed_out: "signed out", missing: "missing", not_checked: "not checked yet" };
const STANDING_TONES: Readonly<Record<CredentialStanding, Tint>> = { works: "good", invalid: "bad", over_quota: "warn", signed_out: "bad", missing: "bad", not_checked: "muted" };

function credentialValue(credential: CredentialStatus): string {
  const hint = credential.hint ?? "";
  const parts: string[] = [];
  if (credential.kind === "api_key") parts.push(`stored ${hint}`);
  else if (credential.kind === "env") parts.push(hint === "" ? `$${credential.env ?? ""}` : `$${credential.env ?? ""} ${hint}`);
  else if (credential.kind === "login") {
    const who = [hint, credential.plan ?? ""].filter((part) => part !== "" && part !== credential.name).join(DOT);
    parts.push(who === "" ? "login" : `login ${who}`);
  } else parts.push("no key");
  parts.push(credential.kind === "login" && credential.standing === "over_quota" ? "at a limit" : STANDING_WORDS[credential.standing]);
  if (!credential.enabled) parts.push("disabled");
  if (credential.pinned) parts.push("only this key");
  return parts.join(DOT);
}

function credentialNote(credential: CredentialStatus): string {
  const parts: string[] = [];
  const detail = credential.detail ?? "";
  if (detail !== "" && credential.standing !== "works" && detail !== STANDING_WORDS[credential.standing]) parts.push(detail);
  const { limit, usage } = credential;
  if (limit !== null) parts.push(`${money(limit.spent_usd)} of ${money(limit.cost_usd)}/${limit.period}${limit.at_limit ? " (at limit)" : ""}`);
  if (usage !== null) parts.push(`${money(usage.cost_usd)} in 30d, ${count(usage.calls)} calls`);
  return parts.join(DOT);
}

function catalog(provider: ProviderStatus): string {
  const { cache } = provider;
  return cache.present ? `${String(cache.visible)} shown of ${String(Math.max(cache.models, cache.visible + cache.hidden))}` : "not fetched yet";
}

export function providerList(screen: Screen, data: ProviderListing): string {
  if (data.providers.length === 0) return section(screen, "providers") + empty(screen, "no providers configured; `shore provider add` lists the ones shore knows");
  return section(screen, "providers") + data.providers.map((provider) => {
    const rows = new Rows(1);
    if (provider.base_url !== null && provider.base_url !== "") rows.add("base url", provider.base_url);
    const [summary, tone] = credentialSummary(provider);
    rows.add(credentialLabel(provider), summary, { tone });
    rows.add("catalog", catalog(provider));
    return providerHead(screen, provider) + rows.drawn(screen);
  }).join("\n");
}

function selection(provider: ProviderStatus): string {
  if (provider.pinned !== null && provider.pinned !== "") return `only ${provider.pinned}`;
  return provider.selection === "room" ? "a login with room, preferring the week that resets soonest" : "first that works, in order";
}

function credentialMark(credential: CredentialStatus): "active" | "off" | "warn" | "none" {
  if (credential.in_use) return "active";
  if (!credential.enabled) return "off";
  return credential.standing === "invalid" || credential.standing === "missing" || credential.standing === "signed_out" || credential.standing === "over_quota" ? "warn" : "none";
}

function credentialRows(screen: Screen, provider: ProviderStatus): string {
  if (provider.credentials.length === 0) return empty(screen, "none");
  let drawn = "";
  let keys = new Rows();
  for (const credential of provider.credentials) {
    keys.add(credential.name, credentialValue(credential), { mark: credentialMark(credential), note: credentialNote(credential), tone: credential.enabled ? STANDING_TONES[credential.standing] : "muted" });
    const command = credential.login_command ?? "";
    if (credential.windows.length === 0 && command === "") continue;
    drawn += keys.drawn(screen) + loginWindows(screen, credential.windows);
    keys = new Rows();
    if (command !== "") drawn += note(screen, `sign in with: ${command}`);
  }
  return drawn + keys.drawn(screen);
}

export function providerDetail(screen: Screen, provider: ProviderStatus): string {
  const rows = new Rows(1);
  rows.add("base url", provider.base_url === null || provider.base_url === "" ? "(sdk default)" : provider.base_url);
  if (provider.ignore_models.length > 0) rows.add("ignores", provider.ignore_models.join(", "));
  if (provider.subscription) rows.add("billing", "subscription");
  rows.add("uses", selection(provider));
  const why = provider.selection_detail ?? "";
  if (why !== "") rows.add("right now", why);
  rows.add("catalog", catalog(provider));
  return `${section(screen, "provider", provider.name)}${providerHead(screen, provider)}${rows.drawn(screen)}\n${section(screen, credentialLabel(provider))}${credentialRows(screen, provider)}`;
}

export function providerChanged(screen: Screen, data: ProviderChanged): string {
  return `${data.message}\n\n${providerDetail(screen, data.provider)}`;
}

export function providerPresets(screen: Screen, data: ProviderPresetListing): string {
  const rows = new Rows();
  for (const preset of data.presets) {
    const auth = preset.credential_kind === "login" ? "Claude login" : `key in $${preset.api_key_env ?? ""}`;
    rows.add(preset.name, `${preset.sdk}${DOT}${auth}`, { mark: preset.configured ? "on" : "none", note: preset.configured ? "added" : "", tone: preset.configured ? "muted" : "plain" });
  }
  return `${section(screen, "known providers")}${rows.drawn(screen)}\n${note(screen, "Add one with `shore provider add <name>`, or your own with `shore provider add <name> --sdk openai --base-url <url>`")}`;
}

export function credentialTested(screen: Screen, data: CredentialTested): string {
  const rows = new Rows();
  rows.add(`${data.provider} ${data.credential}`, STANDING_WORDS[data.standing], { mark: data.ok ? "on" : "warn", note: data.detail, tone: STANDING_TONES[data.standing] });
  return rows.drawn(screen);
}

function counted(many: number, what: string): string[] {
  return many > 0 ? [`${String(many)} ${what}${many === 1 ? "" : "s"}`] : [];
}

export function providerRemoved(screen: Screen, data: ProviderRemoved): string {
  const extra = [...counted(data.keys_removed, "stored key"), ...counted(data.limits_removed, "spend limit")];
  return `Removed provider ${data.provider}${extra.length === 0 ? "" : ` with its ${extra.join(" and ")}`} from ${data.file}\n`;
}

function subscribed(included: boolean | null | undefined): string {
  if (included === true) return "included";
  return included === false ? "paid" : "";
}

export function providerModels(screen: Screen, data: ProviderModelListing): string {
  let drawn = section(screen, "models", data.provider);
  if (data.discovered.length === 0) drawn += empty(screen, "nothing discovered yet");
  else {
    const named = data.discovered.some((model) => (model.display_name ?? "") !== "");
    const billed = data.discovered.some((model) => subscribed(model.subscription_included) !== "");
    const table = new Table(["model id", ...(named ? ["name"] : []), ...(billed ? ["subscription"] : [])], ["left", "left", "left"]);
    for (const model of data.discovered) table.row([model.model_id, ...(named ? [model.display_name ?? ""] : []), ...(billed ? [subscribed(model.subscription_included)] : [])]);
    drawn += table.drawn(screen);
  }
  return data.hidden.length === 0 ? drawn : `${drawn}\n${hidden(screen, data.hidden.length, "--all")}`;
}

function models(many: number): string {
  return many === 1 ? "1 model" : `${String(many)} models`;
}

export function providerRefreshed(data: ProviderRefreshed): string {
  return `Refreshed ${data.provider}: ${models(data.model_count)}\n`;
}

export function providersRefreshed(screen: Screen, data: ProvidersRefreshed): string {
  const rows = new Rows();
  for (const result of data.results) rows.add(result.provider, result.ok ? models(result.model_count) : result.error, { mark: result.ok ? "on" : "warn", tone: result.ok ? "plain" : "bad" });
  for (const skip of data.skipped) rows.add(skip.provider, `skipped: ${skip.reason}`, { mark: "off", tone: "muted" });
  return `${section(screen, "refreshed providers")}${rows.empty ? empty(screen, "no provider finds its own models") : rows.drawn(screen)}`;
}

const DRAWN = {
  list_providers: providerList,
  list_provider_models: providerModels,
  provider_detail: providerDetail,
  provider_presets: providerPresets,
  add_provider: providerChanged,
  update_provider: providerChanged,
  add_credential: providerChanged,
  update_credential: providerChanged,
  remove_credential: providerChanged,
  order_credentials: providerChanged,
  select_credential: providerChanged,
  set_credential_limit: providerChanged,
  finish_sign_in: providerChanged,
  remove_provider: providerRemoved,
  test_credential: credentialTested,
  refresh_provider_models: (_screen: Screen, data: ProviderRefreshed) => providerRefreshed(data),
  refresh_all_provider_models: providersRefreshed,
} as const;

type Shown = keyof typeof DRAWN;

export interface Call<N extends Shown = Shown> {
  readonly name: N;
  readonly args: OperationInput<N>;
}

function call<N extends Shown>(name: N, args: OperationInput<N>): Call {
  return { name, args };
}

export type KeySource = { readonly kind: "prompt" } | { readonly kind: "stdin" } | { readonly kind: "env"; readonly variable: string };

export interface KeyRequest {
  readonly provider: string;
  readonly name?: string;
  readonly replace?: string;
  readonly source: KeySource;
  readonly noCheck: boolean;
}

export interface SignInRequest {
  readonly provider: string;
  readonly credential?: string;
  readonly add: boolean;
}

export type Plan =
  | { readonly kind: "op"; readonly call: Call }
  | { readonly kind: "confirm"; readonly prompt: string; readonly undoing: string; readonly yes: boolean; readonly call: Call }
  | { readonly kind: "key"; readonly request: KeyRequest }
  | { readonly kind: "sign-in"; readonly request: SignInRequest }
  | { readonly kind: "add"; readonly args: OperationInput<"add_provider">; readonly key: KeyRequest | undefined };

export function signInArgs(request: SignInRequest): OperationInput<"start_sign_in"> {
  return { provider: request.provider, ...optional("credential", request.credential === "" ? undefined : request.credential), ...optional("add", request.add || undefined) };
}

export function asksForAKey(request: KeyRequest): boolean {
  return request.replace === undefined && request.source.kind === "prompt";
}

export function keyCall(request: KeyRequest, secret: string | undefined): Call {
  const base = { provider: request.provider, ...optional("no_check", request.noCheck || undefined), ...optional("secret", secret) };
  if (request.replace !== undefined) return call("update_credential", { ...base, credential: request.replace });
  return call("add_credential", { ...base, ...optional("name", request.name === "" ? undefined : request.name), ...optional("env", request.source.kind === "env" ? request.source.variable : undefined) });
}

function keySource(invocation: Invocation): KeySource {
  const variable = text(invocation, "env");
  if (variable !== undefined) return { kind: "env", variable };
  return flag(invocation, "stdin") ? { kind: "stdin" } : { kind: "prompt" };
}

function keyRequest(invocation: Invocation, provider: string, name: string | undefined, replace: string | undefined): KeyRequest {
  return { provider, ...optional("name", name), ...optional("replace", replace), source: keySource(invocation), noCheck: flag(invocation, "no-check") };
}

const debugged = (value: string): string => JSON.stringify(value);

function rustFloat(raw: string): number | undefined {
  if (/^[+-]?(?:inf|infinity|nan)$/i.test(raw)) return Number.NaN;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) ? Number(raw) : undefined;
}

const PERIODS: Readonly<Record<string, "hour" | "day" | "week" | "month">> = { h: "hour", hour: "hour", hourly: "hour", d: "day", day: "day", daily: "day", w: "week", wk: "week", week: "week", weekly: "week", m: "month", mo: "month", month: "month", monthly: "month" };

export function spendLimit(raw: string): Pick<OperationInput<"set_credential_limit">, "cost_usd" | "period"> {
  const trimmed = raw.trim().replace(/^\$+/, "");
  if (trimmed === "off" || trimmed === "none" || trimmed === "0") return { cost_usd: null };
  const slash = trimmed.indexOf("/");
  const [amount, every] = slash === -1 ? [trimmed, ""] : [trimmed.slice(0, slash), trimmed.slice(slash + 1)];
  const cost = rustFloat(amount.trim());
  if (cost === undefined) throw new Error(`--spend takes an amount in dollars and a period, like 20/month, or off; got ${debugged(raw)}`);
  const asked = every.trim();
  if (asked === "") return { cost_usd: cost };
  const period = Object.hasOwn(PERIODS, asked) ? PERIODS[asked] : undefined;
  if (period === undefined) throw new Error(`--spend periods are hour, day, week or month; got ${debugged(asked)}`);
  return { cost_usd: cost, period };
}

function windowLimit(name: string, raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "off" || trimmed === "none" || trimmed === "default") return null;
  const percent = rustFloat(trimmed.replace(/%+$/, "").trim());
  if (percent === undefined) throw new Error(`--${name} takes a percentage like 80%, or off; got ${debugged(raw)}`);
  if (!(percent > 0 && percent <= 100)) throw new Error(`--${name} takes a percentage above 0 and at most 100, or off; got ${debugged(raw)}`);
  return percent / 100;
}

function windowLimits(session: string | undefined, weekly: string | undefined): Pick<OperationInput<"set_credential_limit">, "windows"> {
  const windows: { window: string; limit: number | null }[] = [];
  if (session !== undefined) windows.push({ window: "session", limit: windowLimit("session", session) });
  if (weekly !== undefined) windows.push({ window: "weekly", limit: windowLimit("weekly", weekly) });
  return { windows };
}

const SWITCHES: Readonly<Record<string, boolean>> = { true: true, on: true, yes: true, "1": true, false: false, off: false, no: false, "0": false };

export function providerSetting(provider: string, setting: string, given: string | undefined): OperationInput<"update_provider"> {
  const key = setting.trim().replaceAll("-", "_");
  if (given === undefined) return { provider, setting: key, value: null };
  if (key === "base_url" || key === "sdk") return { provider, [key]: given };
  if (key === "discover" || key === "subscription" || key === "no_auth" || key === "enabled") {
    const said = given.trim().toLowerCase();
    const on = Object.hasOwn(SWITCHES, said) ? SWITCHES[said] : undefined;
    if (on === undefined) throw new Error(`${setting} is on or off; got ${debugged(said)}`);
    return { provider, [key]: on };
  }
  if (key === "ignore_models") return { provider, ignore_models: given.split(",").map((pattern) => pattern.trim()).filter((pattern) => pattern !== "") };
  return { provider, setting: key, value: given };
}

const PICK_ONE = "pick one of --test, --replace, --disable, --enable, --rename, --login and --remove";

function authPlan(invocation: Invocation, provider: string): Plan {
  const order = list(invocation, "order").flatMap((names) => names.split(","));
  if (order.length > 0) return { kind: "op", call: call("order_credentials", { provider, order }) };
  const adding = text(invocation, "add");
  if (adding !== undefined) return { kind: "key", request: keyRequest(invocation, provider, adding, undefined) };
  const credential = text(invocation, "credential");
  if (credential === undefined) {
    if (text(invocation, "env") !== undefined || flag(invocation, "stdin")) return { kind: "key", request: keyRequest(invocation, provider, undefined, undefined) };
    return { kind: "op", call: call("provider_detail", { provider }) };
  }
  const rename = text(invocation, "rename");
  const chosen = ["test", "replace", "disable", "enable", "remove", "login"].filter((name) => flag(invocation, name)).length + (rename === undefined ? 0 : 1);
  if (chosen > 1) throw new Error(PICK_ONE);
  if (flag(invocation, "login")) return { kind: "sign-in", request: { provider, credential, add: false } };
  if (flag(invocation, "replace")) {
    if (text(invocation, "env") !== undefined) throw new Error("--replace takes the new key itself; to read one from the environment, remove this key and add it with --env");
    return { kind: "key", request: keyRequest(invocation, provider, undefined, credential) };
  }
  if (flag(invocation, "remove")) return { kind: "confirm", prompt: `Remove ${credential} from ${provider}?`, undoing: `removing ${credential} from ${provider}`, yes: flag(invocation, "yes"), call: call("remove_credential", { provider, credential }) };
  if (flag(invocation, "disable") || flag(invocation, "enable")) return { kind: "op", call: call("update_credential", { provider, credential, enabled: flag(invocation, "enable") }) };
  if (rename !== undefined) return { kind: "op", call: call("update_credential", { provider, credential, rename }) };
  return { kind: "op", call: call("test_credential", { provider, credential }) };
}

function limitPlan(invocation: Invocation, provider: string): Plan {
  const credential = text(invocation, "credential") ?? "";
  const spend = text(invocation, "spend");
  const session = text(invocation, "session");
  const weekly = text(invocation, "weekly");
  if (spend === undefined && session === undefined && weekly === undefined) throw new Error("say what to limit: --spend for a key, --session or --weekly for a login");
  const limits = spend === undefined ? windowLimits(session, weekly) : spendLimit(spend);
  return { kind: "op", call: call("set_credential_limit", { ...limits, provider, credential }) };
}

function usePlan(invocation: Invocation, provider: string): Plan {
  const credential = text(invocation, "credential");
  if (credential !== undefined) return { kind: "op", call: call("select_credential", { provider, credential }) };
  if (flag(invocation, "auto")) return { kind: "op", call: call("select_credential", { provider, credential: null }) };
  throw new Error(`name the key or login to use, or --auto: \`shore provider ${provider} use <name>\``);
}

type Action = (invocation: Invocation, provider: string) => Plan;

const ACTIONS: Readonly<Record<string, Action>> = {
  set: (invocation, provider) => ({ kind: "op", call: call("update_provider", providerSetting(provider, text(invocation, "setting") ?? "", list(invocation, "value").join(" "))) }),
  unset: (invocation, provider) => ({ kind: "op", call: call("update_provider", providerSetting(provider, text(invocation, "setting") ?? "", undefined)) }),
  enable: (_invocation, provider) => ({ kind: "op", call: call("update_provider", { provider, enabled: true }) }),
  disable: (_invocation, provider) => ({ kind: "op", call: call("update_provider", { provider, enabled: false }) }),
  remove: (invocation, provider) => ({ kind: "confirm", prompt: `Remove provider ${provider}, its stored keys and their limits?`, undoing: `removing provider ${provider}`, yes: flag(invocation, "yes"), call: call("remove_provider", { provider }) }),
  auth: authPlan,
  use: usePlan,
  limit: limitPlan,
  models: (invocation, provider) => ({ kind: "op", call: call("list_provider_models", { provider, include_hidden: flag(invocation, "all") }) }),
  refresh: (_invocation, provider) => ({ kind: "op", call: call("refresh_provider_models", { provider }) }),
};

export function namedPlan(invocation: Invocation, action: string | undefined): Plan {
  const provider = text(invocation, "name") ?? "";
  return action === undefined ? { kind: "op", call: call("provider_detail", { provider }) } : required(ACTIONS[action])(invocation, provider);
}

export function addPlan(invocation: Invocation): Plan {
  const name = text(invocation, "name");
  if (name === undefined) return { kind: "op", call: call("provider_presets", {}) };
  const sdk = text(invocation, "sdk");
  const noAuth = flag(invocation, "no-auth");
  const args = { name, ...optional("sdk", sdk), ...optional("base_url", text(invocation, "base-url")), ...optional("no_auth", noAuth || undefined), ...optional("discover", flag(invocation, "no-discover") ? false : undefined) };
  const asksKey = !noAuth && !flag(invocation, "no-key") && sdk !== "claude_agent" && name !== "claude_agent";
  return { kind: "add", args, key: asksKey ? keyRequest(invocation, name, undefined, undefined) : undefined };
}

interface Running {
  readonly terminal: Terminal;
  readonly json: boolean;
  perform<N extends OperationName>(name: N, args: OperationInput<N>): Promise<unknown>;
}

function show(running: Running, name: Shown, data: unknown): void {
  if (running.json) printJson(running.terminal, data);
  else running.terminal.out((DRAWN[name] as (screen: Screen, data: unknown) => string)(screenOf(running.terminal), data));
}

async function performed(running: Running, chosen: Call): Promise<unknown> {
  const data = await running.perform(chosen.name, chosen.args);
  show(running, chosen.name, data);
  return data;
}

async function confirmed(terminal: Terminal, plan: { readonly prompt: string; readonly undoing: string }): Promise<boolean> {
  if (!terminal.inIsTerminal) throw new Error(`${plan.undoing} can't be undone; run it again with --yes`);
  terminal.err(`${plan.prompt} [y/N]\n`);
  const answer = (await terminal.readLine()).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

async function readCode(terminal: Terminal): Promise<string | undefined> {
  terminal.err("Paste the code here: ");
  const line = await terminal.readInterruptible();
  if (line === undefined) {
    terminal.err("\n");
    return undefined;
  }
  const code = line.trim();
  return code === "" ? undefined : code;
}

async function signIn(running: Running, request: SignInRequest): Promise<void> {
  const { terminal } = running;
  const started = (await running.perform("start_sign_in", signInArgs(request))) as SignInStarted;
  const { provider, credential } = started;
  terminal.err(`${started.message}:\n\n${started.url}\n\n`);
  const code = await readCode(terminal);
  if (code === undefined) {
    await running.perform("cancel_sign_in", { provider, credential }).catch(() => undefined);
    throw new Error("stopped signing in; nothing changed");
  }
  let data: unknown;
  try {
    data = await running.perform("finish_sign_in", { provider, credential, code });
  } catch (error) {
    terminal.err("Run the same command again to pick the sign-in back up\n");
    throw error;
  }
  show(running, "finish_sign_in", data);
}

async function hiddenKey(terminal: Terminal, prompt: string): Promise<string> {
  if (!terminal.inIsTerminal) throw new Error("there's no terminal to ask for the key on; pipe it in with --stdin, or point at an environment variable with --env");
  const secret = (await terminal.readSecret(prompt)).trim();
  if (secret === "") throw new Error("no key was typed; nothing changed");
  return secret;
}

async function pipedKey(terminal: Terminal): Promise<string> {
  const secret = (await terminal.readInput()).trim();
  if (secret === "") throw new Error("nothing came in on standard input");
  return secret;
}

async function addKey(running: Running, request: KeyRequest): Promise<void> {
  const { terminal } = running;
  let secret: string | undefined;
  if (request.source.kind === "stdin") secret = await pipedKey(terminal);
  else if (request.source.kind === "prompt") {
    const what = request.replace ?? request.name;
    const label = what === undefined || what === "" ? `${request.provider} API key` : `${request.provider} key ${what}`;
    secret = await hiddenKey(terminal, `${label} (not shown as you type): `);
  }
  await performed(running, keyCall(request, secret));
}

async function signsIn(running: Running, provider: string): Promise<boolean> {
  const detail = (await running.perform("provider_detail", { provider })) as ProviderStatus;
  return detail.credential_kind === "login";
}

async function added(running: Running, args: OperationInput<"add_provider">, key: KeyRequest | undefined): Promise<void> {
  const { terminal } = running;
  const data = (await performed(running, call("add_provider", args))) as ProviderChanged;
  if (key === undefined) return;
  const usable = data.provider.credentials.find((credential) => credential.standing !== "missing");
  if (key.source.kind === "prompt" && usable !== undefined) {
    terminal.out(`\nIt reads $${usable.env ?? "its key"} from the daemon's environment; add another key with \`shore provider ${key.provider} auth --add\`\n`);
    return;
  }
  if (key.source.kind === "prompt" && (!terminal.inIsTerminal || running.json)) {
    terminal.out(`\nAdd its key with \`shore provider ${key.provider} auth --add\`, or pipe one in with --stdin\n`);
    return;
  }
  terminal.out("\n");
  await addKey(running, key);
}

export async function runPlan(running: Running, plan: Plan): Promise<void> {
  if (plan.kind === "op") await performed(running, plan.call);
  else if (plan.kind === "confirm") {
    if (!plan.yes && !(await confirmed(running.terminal, plan))) {
      running.terminal.err("Left as it was\n");
      return;
    }
    await performed(running, plan.call);
  } else if (plan.kind === "key") {
    if (asksForAKey(plan.request) && (await signsIn(running, plan.request.provider))) await signIn(running, { provider: plan.request.provider, ...optional("credential", plan.request.name), add: true });
    else await addKey(running, plan.request);
  } else if (plan.kind === "sign-in") await signIn(running, plan.request);
  else await added(running, plan.args, plan.key);
}

async function runningFor(invocation: Invocation): Promise<Running> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  return { terminal, json: flag(invocation, "json"), perform: (name, args) => connection.operation(name, args, terminal) };
}

async function planned(invocation: Invocation, plan: (invocation: Invocation) => Plan): Promise<void> {
  const chosen = plan(invocation);
  await runPlan(await runningFor(invocation), chosen);
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };

const KEY_SOURCE: readonly OptionSpec[] = [
  { long: "stdin", help: "Read the key from standard input, e.g. piped from a password manager", conflicts: ["env"] },
  { long: "env", value: "VAR", help: "Use the key in this environment variable on the daemon's host instead" },
  { long: "no-check", help: "Save the key without asking the provider whether it works" },
];

const CREDENTIAL = { name: "CREDENTIAL", help: "The key or login, by name; a login also goes by its email", completes: "credentials" } as const;

const ACTION_COMMANDS: readonly CommandSpec[] = [
    {
      name: "set",
      about: "Change one of its settings",
      more: "Settings: base-url, sdk, discover, ignore-models, subscription, no-auth, or a default for its models, such as max-output-tokens.",
      examples: ["shore provider ollama set base-url http://localhost:11434/v1", "shore provider openrouter set ignore-models '*:free'"],
      args: [{ name: "SETTING", help: "The setting to change", completes: "provider-settings" }, { name: "VALUE", help: "The new value", many: true, completes: "provider-setting-values" }],
    },
    { name: "unset", about: "Return a setting to its default", args: [{ name: "SETTING", help: "The setting to reset", completes: "provider-settings" }] },
    { name: "enable", about: "Turn the provider on" },
    { name: "disable", about: "Turn the provider off without removing it" },
    { name: "remove", about: "Remove the provider with its keys and their limits", options: [{ long: "yes", short: "y", help: "Don't ask first" }] },
    {
      name: "auth",
      about: "List its keys or logins, or add, test, rename, reorder, disable or remove one",
      more: "A new key is asked for without echoing it. A new login signs in through a link you open wherever you are.",
      examples: ["shore provider openrouter auth", "shore provider openrouter auth --add work", "shore provider openrouter auth work --test", "shore provider openrouter auth --order work,personal"],
      args: [{ ...CREDENTIAL, optional: true }],
      options: [
        { long: "add", value: "NAME", missing: "", spaced: true, conflicts: ["credential"], help: "Add a key or login; a key is named default, then key2 and so on, and a login goes by its email, unless you name it" },
        { long: "login", requires: "credential", help: "Sign the login in again, through a link you open wherever you are" },
        ...KEY_SOURCE,
        { long: "test", requires: "credential", help: "Ask the provider whether the key or login works" },
        { long: "replace", requires: "credential", help: "Replace the stored key with a new one; asks for it without echoing" },
        { long: "disable", requires: "credential", conflicts: ["enable"], help: "Stop using the key or login without removing it" },
        { long: "enable", requires: "credential", help: "Use the key or login again" },
        { long: "rename", value: "NEW", requires: "credential", help: "Give the key or login a new name" },
        { long: "remove", requires: "credential", help: "Remove the key and its stored value, or the login and its saved sign-in" },
        { long: "order", value: "NAMES", repeats: true, conflicts: ["credential", "add"], completes: "credentials", help: "Try keys in this order, e.g. --order work,personal" },
        { long: "yes", short: "y", help: "Don't ask before removing" },
      ],
    },
    {
      name: "use",
      about: "Use only one key or login, or go back to choosing",
      args: [{ ...CREDENTIAL, optional: true }],
      options: [{ long: "auto", conflicts: ["credential"], help: "Go back to trying them in order" }],
    },
    {
      name: "limit",
      about: "Cap what a key may spend, or how much of its windows a login may use",
      examples: ["shore provider openrouter limit work --spend 20/month", "shore provider claude_agent limit me@example.com --session 80% --weekly 50%"],
      args: [CREDENTIAL],
      options: [
        { long: "spend", value: "USD[/PERIOD]", conflicts: ["session", "weekly"], suggests: ["off"], help: "A key's spending: 20/month, 5/day, or off" },
        { long: "session", value: "PERCENT", suggests: ["off"], help: "A login's share of its 5-hour window: 80%, or off for the default" },
        { long: "weekly", value: "PERCENT", suggests: ["off"], help: "A login's share of its weekly window: 50%, or off for the default" },
      ],
    },
    { name: "models", about: "List its models", options: [{ long: "all", help: "Also list the models ignore-models hides" }] },
    { name: "refresh", about: "Fetch its model list again" },
];

const NAMED: CommandSpec = {
  name: "<name>",
  about: "Show its transport, keys or logins, and models",
  options: [{ ...JSON_OPTION, inherited: true }],
  commands: ACTION_COMMANDS.map((command) => ({ ...command, run: (invocation) => planned(invocation, (given) => namedPlan(given, command.name)) })),
  run: (invocation) => planned(invocation, (given) => namedPlan(given, undefined)),
};

async function listed(invocation: Invocation, chosen: Call): Promise<void> {
  await performed(await runningFor(invocation), chosen);
}

export const PROVIDER: CommandSpec = {
  name: "provider",
  about: "List, add or change providers and their keys",
  examples: ["shore provider add openrouter", "shore provider openrouter", "shore provider openrouter auth work --test", "shore provider openrouter limit work --spend 20/month"],
  options: [JSON_OPTION],
  commands: [
    {
      name: "models",
      hidden: true,
      about: "List one provider's models; `shore provider <name> models` does the same",
      args: [{ name: "NAME", help: "Provider name, such as openrouter or anthropic", completes: "providers" }],
      options: [{ long: "all", help: "Include hidden discovered models in the main list" }, JSON_OPTION],
      run: (invocation) => listed(invocation, call("list_provider_models", { provider: text(invocation, "name") ?? "", include_hidden: flag(invocation, "all") })),
    },
    {
      name: "refresh",
      about: "Fetch every provider's model list again",
      args: [{ name: "NAME", help: "Only this provider", optional: true, completes: "providers" }],
      options: [JSON_OPTION],
      run: (invocation) => {
        const name = text(invocation, "name");
        return listed(invocation, name === undefined ? call("refresh_all_provider_models", {}) : call("refresh_provider_models", { provider: name }));
      },
    },
    {
      name: "add",
      about: "Add a provider, or list the ones Shore knows",
      more: "Without a name, it lists the providers Shore knows. A known provider needs only its name, then asks for its key. A provider of your own needs --sdk and --base-url.",
      examples: ["shore provider add", "shore provider add openrouter", "shore provider add ollama --sdk openai --base-url http://localhost:11434/v1 --no-auth"],
      args: [{ name: "NAME", help: "A known provider such as openrouter, or a name of your own", optional: true, completes: "provider-presets" }],
      options: [
        { long: "sdk", value: "SDK", completes: "sdks", help: "The SDK for a provider of your own: openai suits most OpenAI-compatible servers" },
        { long: "base-url", value: "URL", help: "The endpoint for a provider of your own, such as http://localhost:11434/v1" },
        { long: "no-auth", conflicts: ["env", "stdin", "no-key"], help: "The endpoint takes no API key" },
        { long: "no-discover", help: "Don't discover the provider's models" },
        { long: "no-key", conflicts: ["env", "stdin"], help: "Add the provider without asking for a key" },
        ...KEY_SOURCE,
        JSON_OPTION,
      ],
      run: (invocation) => planned(invocation, addPlan),
    },
  ],
  target: { arg: { name: "NAME", help: "The provider to show or change", completes: "providers" }, command: NAMED },
  run: (invocation) => listed(invocation, call("list_providers", {})),
};
