import { budgetStatuses, usageConfigView } from "../ledger/budget.ts";
import { ledgerFor } from "../ledger/record.ts";
import { usageSummaryBy } from "../ledger/query.ts";
import { toRfc3339 } from "../ledger/zoned.ts";
import { CLAUDE_PLAN_REPORT_REFRESH_MS, claudeLogins, refreshClaudePlanLimits } from "../ledger/plan_limits.ts";
import { discoverCharacters } from "../config/dirs.ts";
import { loadCharacterConfig, type LoadedConfig } from "../config/loader.ts";
import { defaultSdk, hardcodedProviderDefaults } from "../config/models.ts";
import { characterPreferencesPath, globalPreferencesPath, loadPreferences } from "../config/preferences.ts";
import { findProviderName, isCredentialBudget, isVisible, signsIn, SPEND_PERIODS, type ProviderEntry, type ProviderKeyEntry } from "../config/providers.ts";
import { findSchemaEntry } from "../config/schema.ts";
import { schemaValueLiteral, SchemaValueError } from "../config/schema_value.ts";
import { parseConfigPath } from "../config/surface.ts";
import {
  appendTomlArrayTable,
  removeTomlArrayTable,
  removeTomlTable,
  reorderTomlArrayTables,
  setTomlArrayTableValue,
  setTomlValue,
  tomlDefinesTable,
  tomlKeyDefined,
  unsetTomlArrayTableValue,
  unsetTomlValue,
} from "../config/toml_edit.ts";
import { readProjects } from "../engine/projects.ts";
import { classifyCredentialFailure, defaultApiKeyEnv, isKeylessSdk, OWN_SIGN_IN_PROVIDER, usesOwnSignIn } from "../llm/credentials.ts";
import { AGY_ACCOUNT_REFRESH_MS, AGY_OTHER_ACCOUNTS_REFRESH_MS, refreshAgyAccounts } from "../llm/agy_account.ts";
import { credentialStanding, forgetCredentialStanding, noteCredentialStanding } from "../llm/credential_standing.ts";
import { cachePath, discoverAnthropic, discoverGemini, discoverOpenAiCompatible, describeDiscoveryError, readCacheSync, type DiscoveryResult } from "../llm/discovery.ts";
import { isHarness } from "../llm/harness.ts";
import { fetchNanoGptSubscription } from "../llm/nanogpt_subscription.ts";
import { isNanoGptProvider } from "../llm/providers/nanogpt_config.ts";
import { defaultBaseUrl } from "../llm/request.ts";
import { secretStoreFor } from "../llm/secret_store.ts";
import { SDK_VARIANTS, sdkFromWire } from "../llm/types.ts";
import { required } from "../util/required.ts";
import { commitConfigEdits, configFiles, readConfigFile, schemaOf, type ConfigContext } from "./config.ts";
import { agyCredentials, agySignInCommand, cancelAgyLogin, finishAgyLogin, removeAgyLogin, renameAgyLogin, startAgyLogin, testAgySignIn, useAgyLogin } from "./agy_sign_in.ts";
import { invalidRequest, notFound } from "./errors.ts";
import {
  cancelLoginSignIn, finishLoginSignIn, loginStanding, refuseOtherLoginProvider, removeLogin, startLoginSignIn, testLogin, updateLogin, useLogin,
  type LoginChange, type LoginTarget,
} from "./provider_logins.ts";
import type { CredentialKind, CredentialStanding, CredentialStatus, ProviderStatus } from "../protocol/operations.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";

export interface ProviderAdminContext {
  config: ConfigContext;
  fetchImpl?: typeof fetch;
  ledgerPath?: string | undefined;
  threads?: { listThreads(character: string): readonly { id: string; chat_model?: string; archived?: string }[] } | undefined;
  now?: () => number;
}

const PRESETS: readonly string[] = [
  "anthropic", "openrouter", "openai", "deepseek", "moonshotai", "gemini", "xai", "zhipuai", "zai-api", "zai-sub", "nanogpt", "opencode-go", "claude_agent", OWN_SIGN_IN_PROVIDER,
];

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/;
const USAGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const toml = (value: string): string => JSON.stringify(value);
const tomlNumber = (value: number): string => (Number.isInteger(value) ? `${String(value)}.0` : String(value));
const providerPath = (name: string): string[] => ["providers", name];
const keysPath = (name: string): string[] => ["providers", name, "keys"];

function now(ctx: ProviderAdminContext): number {
  return ctx.now?.() ?? Date.now();
}

function presetOf(name: string) {
  const fields = hardcodedProviderDefaults(name).fields;
  const sdk = fields.sdk ?? defaultSdk(name);
  return {
    sdk,
    baseUrl: fields.baseUrl ?? defaultBaseUrl(name),
    apiKeyEnv: isKeylessSdk(sdk) || usesOwnSignIn(sdk) ? undefined : defaultApiKeyEnv(name),
  };
}

export function providerPresets(ctx: { config: LoadedConfig }): OperationResult<"provider_presets"> {
  const configured = ctx.config.providers.entries().map(([name]) => name);
  return {
    presets: PRESETS.map((name) => {
      const preset = presetOf(name);
      return {
        name,
        sdk: preset.sdk,
        base_url: preset.baseUrl ?? null,
        credential_kind: isKeylessSdk(preset.sdk) ? "login" : usesOwnSignIn(preset.sdk) ? "none" : "api_key",
        api_key_env: preset.apiKeyEnv ?? null,
        discover: true,
        configured: findProviderName(configured, name) !== undefined,
      };
    }),
    sdks: [...SDK_VARIANTS],
  };
}

function resolveProvider(config: LoadedConfig, raw: string): { name: string; entry: ProviderEntry } {
  const providers = config.providers.entries();
  const names = providers.map(([name]) => name);
  const wanted = findProviderName(names, raw.trim());
  const found = providers.find(([name]) => name === wanted);
  if (found === undefined) {
    const known = names.length === 0 ? "none configured" : `configured: ${names.join(", ")}`;
    throw notFound(`Unknown provider ${JSON.stringify(raw)} (${known}); add it with \`shore provider add ${raw}\``);
  }
  return { name: found[0], entry: found[1] };
}

function providerFile(ctx: ConfigContext, name: string): string {
  for (const file of [...configFiles(ctx)].reverse()) {
    if (tomlDefinesTable(readConfigFile(file), providerPath(name))) return file;
  }
  return ctx.configPath;
}

function lastFour(secret: string | undefined): string | null {
  if (secret === undefined) return null;
  const trimmed = secret.trim();
  return trimmed.length >= 12 ? `…${trimmed.slice(-4)}` : "…";
}

function sdkOf(name: string, entry: ProviderEntry) {
  return entry.sdk ?? defaultSdk(name);
}

interface KeyView {
  key: ProviderKeyEntry;
}

function keysOf(name: string, entry: ProviderEntry): KeyView[] {
  if (entry.keys.length > 0) return entry.keys.map((key) => ({ key }));
  return [{ key: { name: "default", apiKeyEnv: defaultApiKeyEnv(name), stored: false, enabled: true, warnOnFallback: false } }];
}

function secretOf(ctx: ProviderAdminContext, provider: string, key: ProviderKeyEntry): string | undefined {
  if (key.stored) return secretStoreFor(ctx.config.config.dirs.data).get(provider, key.name);
  const value = process.env[key.apiKeyEnv];
  return value === undefined || value.trim() === "" ? undefined : value;
}

function usageByKey(ctx: ProviderAdminContext, provider: string): Map<string, { cost_usd: number; calls: number; since: string }> {
  const out = new Map<string, { cost_usd: number; calls: number; since: string }>();
  const ledger = ctx.ledgerPath === undefined ? null : ledgerFor(ctx.ledgerPath);
  if (ledger === null) return out;
  const since = toRfc3339(now(ctx) - USAGE_WINDOW_MS);
  try {
    for (const row of usageSummaryBy(ledger.database, { provider, since }, "api_key")) {
      const key = row.group.slice(provider.length + 1);
      out.set(key, { cost_usd: row.total_cost, calls: row.call_count, since });
    }
  } catch {
  }
  return out;
}

function limitOf(ctx: ProviderAdminContext, provider: string, key: ProviderKeyEntry): CredentialStatus["limit"] {
  if (key.spendLimit === undefined) return null;
  const budget = ctx.config.config.app.budgets.find((b) => isCredentialBudget(b) && b.provider === provider && b.api_key === key.name);
  const ledger = ctx.ledgerPath === undefined ? null : ledgerFor(ctx.ledgerPath);
  const [status] = budget === undefined || ledger === null ? [] : budgetStatuses(ledger.database, usageConfigView({ ...ctx.config.config.app, budgets: [budget] }), now(ctx));
  return {
    cost_usd: key.spendLimit.costUsd,
    period: key.spendLimit.period,
    spent_usd: status?.current_cost ?? 0,
    at_limit: status?.over_limit ?? false,
    resets_at: status?.reset_at ?? toRfc3339(now(ctx)),
  };
}

function credentialsOf(ctx: ProviderAdminContext, name: string, entry: ProviderEntry): CredentialStatus[] {
  const sdk = sdkOf(name, entry);
  if (isKeylessSdk(sdk)) {
    const usage = usageByKey(ctx, name);
    return claudeLogins(now(ctx)).map((login) => ({
      name: login.account.name,
      kind: "login",
      enabled: true,
      standing: loginStanding(login),
      detail: login.detail,
      hint: login.email,
      env: null,
      checked_at: login.checked_at,
      pinned: false,
      in_use: login.in_use,
      warn_on_fallback: false,
      limit: null,
      usage: usage.get(login.account.name) ?? null,
      windows: login.windows,
      ...(login.plan === null ? {} : { plan: login.plan }),
      ...(login.login_command === undefined ? {} : { login_command: login.login_command }),
    }));
  }
  if (usesOwnSignIn(sdk)) return agyCredentials(name);
  if (entry.noAuth) {
    const recorded = credentialStanding(name, "none");
    return [{
      name: "none", kind: "none", enabled: true, standing: recorded?.standing ?? "not_checked", detail: recorded?.detail ?? null, hint: null, env: null,
      checked_at: recorded?.checked_at ?? null, pinned: false, in_use: true, warn_on_fallback: false, limit: null, usage: null, windows: [],
    }];
  }
  const usage = usageByKey(ctx, name);
  const views = keysOf(name, entry);
  const usable = views.filter(({ key }) => key.enabled && secretOf(ctx, name, key) !== undefined && credentialStanding(name, key.name)?.standing !== "invalid");
  const inUse = entry.pin ?? usable[0]?.key.name;
  return views.map(({ key }) => {
    const secret = secretOf(ctx, name, key);
    const recorded = credentialStanding(name, key.name);
    const kind: CredentialKind = key.stored ? "api_key" : "env";
    return {
      name: key.name,
      kind,
      enabled: key.enabled,
      standing: secret === undefined ? "missing" : recorded?.standing ?? "not_checked",
      detail: secret === undefined ? (key.stored ? "no stored key" : `${key.apiKeyEnv} is not set`) : recorded?.detail ?? null,
      hint: lastFour(secret),
      env: key.stored ? null : key.apiKeyEnv,
      checked_at: secret === undefined ? null : recorded?.checked_at ?? null,
      pinned: entry.pin === key.name,
      in_use: key.enabled && inUse === key.name,
      warn_on_fallback: key.warnOnFallback,
      limit: limitOf(ctx, name, key),
      usage: usage.get(key.name) ?? null,
      windows: [],
    };
  });
}

export function providerStatus(ctx: ProviderAdminContext, name: string, entry: ProviderEntry): ProviderStatus {
  const cache = readCacheSync(cachePath(ctx.config.config.dirs.cache, name));
  const hidden = (cache?.models ?? []).filter((m) => !isVisible(entry.ignoreModels, m.model_id)).length;
  const credentials = credentialsOf(ctx, name, entry);
  const sdk = sdkOf(name, entry);
  return {
    name,
    enabled: entry.enabled,
    sdk,
    base_url: entry.baseUrl ?? defaultBaseUrl(name) ?? null,
    discovery_enabled: entry.discover,
    keys: credentials.filter((c) => c.kind === "api_key" || c.kind === "env").map((c) => ({
      name: c.name, enabled: c.enabled, warn_on_fallback: c.warn_on_fallback, env_set: c.standing !== "missing",
    })),
    ignore_models: [...entry.ignoreModels],
    subscription: entry.subscription,
    no_auth: entry.noAuth,
    ...(isHarness(sdk) ? { shore_bash: entry.shoreBash } : {}),
    selection: isKeylessSdk(sdk) || usesOwnSignIn(sdk) ? "manual" : "order",
    pinned: entry.pin ?? null,
    credential_kind: isKeylessSdk(sdk) ? "login" : entry.noAuth ? "none" : "api_key",
    credentials,
    cache: cache === undefined
      ? { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null }
      : { present: true, models: cache.models.length, visible: cache.models.length - hidden, hidden, fetched_at: cache.fetched_at },
  };
}

export function runsOnAgy(config: LoadedConfig): boolean {
  return config.providers.entries().some(([name, entry]) => usesOwnSignIn(sdkOf(name, entry)));
}

export function listProviderStatuses(ctx: ProviderAdminContext): OperationResult<"list_providers"> {
  const providers = ctx.config.config.providers.entries();
  if (providers.some(([name, entry]) => signsIn(name, entry))) void refreshClaudePlanLimits(CLAUDE_PLAN_REPORT_REFRESH_MS, now(ctx));
  if (runsOnAgy(ctx.config.config)) void refreshAgyAccounts(AGY_ACCOUNT_REFRESH_MS, AGY_OTHER_ACCOUNTS_REFRESH_MS, now(ctx));
  return { providers: providers.map(([name, entry]) => providerStatus(ctx, name, entry)) };
}

export function providerDetail(ctx: ProviderAdminContext, args: OperationInput<"provider_detail">): OperationResult<"provider_detail"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  return providerStatus(ctx, name, entry);
}

export async function refreshedProviderDetail(ctx: ProviderAdminContext, args: OperationInput<"provider_detail">): Promise<OperationResult<"provider_detail">> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  if (signsIn(name, entry)) await refreshClaudePlanLimits(CLAUDE_PLAN_REPORT_REFRESH_MS, now(ctx));
  if (usesOwnSignIn(sdkOf(name, entry))) await refreshAgyAccounts(AGY_ACCOUNT_REFRESH_MS, AGY_ACCOUNT_REFRESH_MS, now(ctx));
  return providerDetail(ctx, args);
}

function changed(ctx: ProviderAdminContext, name: string, file: string, message: string): OperationResult<"add_provider"> {
  const entry = ctx.config.config.providers.get(name);
  if (entry === undefined) throw notFound(`provider ${JSON.stringify(name)} is no longer configured`);
  return { provider: providerStatus(ctx, name, entry), message, file };
}

function requireSdk(raw: string): string {
  const sdk = sdkFromWire(raw.trim());
  if (sdk === undefined) throw invalidRequest(`unknown sdk ${JSON.stringify(raw)}; expected one of ${SDK_VARIANTS.join(", ")}`);
  return sdk;
}

function requireUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalidRequest(`base url ${JSON.stringify(raw)} is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalidRequest("base url must start with http:// or https://");
  return trimmed.replace(/\/+$/, "");
}

export function addProvider(ctx: ProviderAdminContext, args: OperationInput<"add_provider">): OperationResult<"add_provider"> {
  const name = args.name.trim();
  if (!NAME.test(name)) throw invalidRequest(`Invalid provider name ${JSON.stringify(args.name)}: must start with a letter or digit and contain only lowercase letters, digits, - and _`);
  const config = ctx.config.config;
  const existing = findProviderName(config.providers.entries().map(([n]) => n), name);
  if (existing !== undefined) throw invalidRequest(`Provider ${JSON.stringify(existing)} is already configured; update it with \`shore provider set ${existing}\``);
  const known = PRESETS.includes(name);
  if (!known && args.sdk === undefined) {
    throw invalidRequest(`No preset for "${name}"; specify --sdk (${SDK_VARIANTS.join(", ")}) and --base-url (e.g. --sdk openai --base-url http://localhost:11434/v1)`);
  }
  const sdk = args.sdk === undefined ? undefined : requireSdk(args.sdk);
  const baseUrl = args.base_url === undefined ? undefined : requireUrl(args.base_url);
  const effectiveSdk = sdk ?? presetOf(name).sdk;
  if (baseUrl === undefined && defaultBaseUrl(name) === undefined && (effectiveSdk === "openai" || effectiveSdk === "nanogpt")) {
    throw invalidRequest(`Providers using the ${effectiveSdk} SDK require a base URL (e.g. --base-url http://localhost:11434/v1)`);
  }
  if (args.no_auth === true && isKeylessSdk(effectiveSdk)) throw invalidRequest(`${effectiveSdk} uses account login; --no-auth is not applicable`);
  if (args.no_auth === true && usesOwnSignIn(effectiveSdk)) throw invalidRequest(`${effectiveSdk} uses its own sign-in; --no-auth is not applicable`);
  const fields: [string, string][] = [];
  if (sdk !== undefined && (!known || sdk !== presetOf(name).sdk)) fields.push(["sdk", toml(sdk)]);
  if (baseUrl !== undefined) fields.push(["base_url", toml(baseUrl)]);
  fields.push(["discover", String(args.discover ?? true)]);
  if (args.no_auth === true) fields.push(["no_auth", "true"]);
  const file = ctx.config.configPath;
  commitConfigEdits(ctx.config, [{
    file,
    edit: (before) => fields.reduce((text, [key, literal]) => setTomlValue(text, [...providerPath(name), key], literal).text, before),
  }], `adding provider ${name}`);
  const next = isKeylessSdk(effectiveSdk)
    ? `; add a Claude login with \`shore provider auth add ${name}\``
    : usesOwnSignIn(effectiveSdk) ? `; sign in with \`${agySignInCommand(name)}\` if not already signed in` : "";
  return changed(ctx, name, file, `Added provider ${name}${next}`);
}

function settingLiteral(ctx: ProviderAdminContext, name: string, setting: string, value: string): { path: string[]; literal: string } {
  const key = `providers.${name}.${setting.trim().replaceAll("-", "_")}`;
  const entry = findSchemaEntry(schemaOf(ctx.config), key);
  if (entry === undefined || !entry.settable) throw notFound(`Unknown provider setting ${JSON.stringify(setting)}; run \`shore config keys providers.${name}\` to list valid settings`);
  try {
    return { path: parseConfigPath(key), literal: schemaValueLiteral(entry, value) };
  } catch (e) {
    throw e instanceof SchemaValueError ? invalidRequest(`${setting}: ${e.message}`) : e;
  }
}

export function updateProvider(ctx: ProviderAdminContext, args: OperationInput<"update_provider">): OperationResult<"update_provider"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  const base = providerPath(name);
  const edits: ((text: string) => string)[] = [];
  const said: string[] = [];
  const set = (field: string, literal: string, label: string) => {
    edits.push((text) => setTomlValue(text, [...base, field], literal).text);
    said.push(label);
  };
  const unset = (field: readonly string[], label: string) => {
    edits.push((text) => unsetTomlValue(text, [...base, ...field]).text);
    said.push(label);
  };
  if (args.enabled !== undefined) set("enabled", String(args.enabled), args.enabled ? "enabled" : "disabled");
  if (args.sdk !== undefined) {
    if (args.sdk === null) unset(["sdk"], "sdk reset to default");
    else set("sdk", toml(requireSdk(args.sdk)), `sdk ${args.sdk}`);
  }
  if (args.base_url !== undefined) {
    if (args.base_url === null) unset(["base_url"], "base_url reset to default");
    else {
      const url = requireUrl(args.base_url);
      set("base_url", toml(url), `base_url ${url}`);
    }
  }
  if (args.discover !== undefined) {
    set("discover", String(args.discover), args.discover ? "model discovery enabled" : "model discovery disabled");
  }
  if (args.ignore_models !== undefined) {
    const patterns = args.ignore_models.map((p) => p.trim()).filter((p) => p !== "");
    set("ignore_models", `[${patterns.map(toml).join(", ")}]`, patterns.length === 0 ? "no models ignored" : `ignoring ${patterns.join(", ")}`);
  }
  if (args.subscription !== undefined) set("subscription", String(args.subscription), args.subscription ? "billed as a subscription" : "billed per call");
  if (args.shore_bash !== undefined) {
    if (!isHarness(sdkOf(name, entry))) throw invalidRequest(`${name} always uses Shore's bash; shore_bash is not applicable`);
    set("shore_bash", String(args.shore_bash), args.shore_bash ? "using Shore's bash" : "using its own bash");
  }
  if (args.no_auth !== undefined) {
    if (usesOwnSignIn(sdkOf(name, entry))) throw invalidRequest(`${name} uses ${sdkOf(name, entry)}'s own sign-in; no_auth is not applicable`);
    if (args.no_auth && isKeylessSdk(sdkOf(name, entry))) throw invalidRequest(`${name} uses account login; no_auth is not applicable`);
    if (args.no_auth && entry.keys.length > 0) throw invalidRequest(`${name} has configured keys; remove them before enabling no_auth`);
    if (args.no_auth) set("no_auth", "true", "no_auth enabled");
    else unset(["no_auth"], "no_auth disabled");
  }
  if (args.setting !== undefined) {
    if (args.value === undefined) throw invalidRequest("Setting requires a value, or null to clear it");
    const setting = args.setting;
    if (args.value === null) {
      const path = parseConfigPath(`providers.${name}.${setting.replaceAll("-", "_")}`);
      edits.push((text) => unsetTomlValue(text, path).text);
      said.push(`${setting} cleared`);
    } else {
      const { path, literal } = settingLiteral(ctx, name, setting, args.value);
      edits.push((text) => setTomlValue(text, path, literal).text);
      said.push(`${setting} = ${literal}`);
    }
  }
  if (edits.length === 0) throw invalidRequest("No changes specified");
  const file = providerFile(ctx.config, name);
  commitConfigEdits(ctx.config, [{ file, edit: (before) => edits.reduce((text, edit) => edit(text), before) }], `changing provider ${name}`);
  return changed(ctx, name, file, `${name}: ${said.join(", ")}`);
}

function modelProvider(config: LoadedConfig, ref: string | undefined): string | undefined {
  if (ref === undefined || ref.trim() === "") return undefined;
  for (const model of config.models.chat.values()) {
    if (model.name === ref || model.qualifiedName === ref) return model.providerKey;
  }
  const colon = ref.indexOf(":");
  return colon > 0 ? ref.slice(0, colon) : undefined;
}

function modelRefs(config: LoadedConfig): [string, string | undefined][] {
  return [
    ["chat.model", config.app.chat.model],
  ];
}

export function providerUsers(ctx: ProviderAdminContext, name: string): string[] {
  const global = ctx.config.config;
  const users: string[] = [];
  const uses = (config: LoadedConfig, ref: string | undefined) => modelProvider(config, ref) === name;
  const globalRefs = modelRefs(global);
  for (const [where, ref] of globalRefs) if (uses(global, ref)) users.push(`${where} (${String(ref)})`);
  for (const character of discoverCharacters(global.dirs.config)) {
    let own = global;
    try {
      own = loadCharacterConfig(global, character, () => {}) ?? global;
    } catch {
      users.push(`${character}'s config (unreadable)`);
    }
    for (const [where, ref] of modelRefs(own)) {
      if (ref !== globalRefs.find(([w]) => w === where)?.[1] && uses(own, ref)) users.push(`${character}'s ${where} (${String(ref)})`);
    }
    try {
      const prefs = loadPreferences(characterPreferencesPath(global.dirs.data, character));
      if (prefs.selected.provider !== undefined && findProviderName([name], prefs.selected.provider) === name) {
        users.push(`${character}'s model (${prefs.selected.provider}:${String(prefs.selected.modelId)})`);
      }
    } catch {
      users.push(`${character}'s model preferences (unreadable)`);
    }
    for (const project of readProjects(global.dirs.data, character).projects) {
      if (project.archived === undefined && uses(own, project.chat_model)) users.push(`${character}'s project ${project.name} (${String(project.chat_model)})`);
    }
    for (const thread of ctx.threads?.listThreads(character) ?? []) {
      if (thread.archived === undefined && uses(own, thread.chat_model)) users.push(`${character}'s thread ${thread.id} (${String(thread.chat_model)})`);
    }
  }
  try {
    const prefs = loadPreferences(globalPreferencesPath(global.dirs.data));
    if (prefs.selected.provider === name) users.push(`the default model (${name}:${String(prefs.selected.modelId)})`);
  } catch {
    users.push("default model preferences (unreadable)");
  }
  return users;
}

export function removeProvider(ctx: ProviderAdminContext, args: OperationInput<"remove_provider">): OperationResult<"remove_provider"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  const users = providerUsers(ctx, name);
  if (users.length > 0) {
    throw invalidRequest(`Cannot remove ${name}: still in use by ${users.join("; ")}. Switch them to another model first.`);
  }
  const files = configFiles(ctx.config).filter((file) => tomlDefinesTable(readConfigFile(file), providerPath(name)));
  if (files.length === 0) throw invalidRequest(`${name} is not defined in any editable config file`);
  commitConfigEdits(ctx.config, files.map((file) => ({ file, edit: (before) => removeTomlTable(before, providerPath(name)) })), `removing provider ${name}`);
  const keysRemoved = secretStoreFor(ctx.config.config.dirs.data).removeProvider(name);
  for (const key of entry.keys) forgetCredentialStanding(name, key.name);
  return { provider: name, keys_removed: keysRemoved, limits_removed: entry.keys.filter((k) => k.spendLimit !== undefined).length, file: files[0] as string };
}

function loginTarget(ctx: ProviderAdminContext, name: string, entry: ProviderEntry): LoginTarget | undefined {
  if (!signsIn(name, entry)) return undefined;
  refuseOtherLoginProvider(name);
  return { provider: name, entry, file: providerFile(ctx.config, name) };
}

function requireLoginTarget(ctx: ProviderAdminContext, raw: string): LoginTarget {
  const { name, entry } = resolveProvider(ctx.config.config, raw);
  const target = loginTarget(ctx, name, entry);
  if (target === undefined) throw invalidRequest(`${name} uses API keys rather than account login; add a key with \`shore provider auth add ${name}\``);
  return target;
}

function loginChanged(ctx: ProviderAdminContext, target: LoginTarget, change: LoginChange): OperationResult<"add_provider"> {
  return changed(ctx, target.provider, change.file, change.message);
}

function ownSignIn(ctx: ProviderAdminContext, raw: string): string | undefined {
  const { name, entry } = resolveProvider(ctx.config.config, raw);
  return usesOwnSignIn(sdkOf(name, entry)) ? name : undefined;
}

function ownLoginChanged(ctx: ProviderAdminContext, name: string, message: string): OperationResult<"add_provider"> {
  return changed(ctx, name, providerFile(ctx.config, name), message);
}

export function startSignIn(ctx: ProviderAdminContext, args: OperationInput<"start_sign_in">): Promise<OperationResult<"start_sign_in">> {
  const own = ownSignIn(ctx, args.provider);
  if (own !== undefined) return startAgyLogin(own, args, now(ctx));
  return startLoginSignIn(ctx, requireLoginTarget(ctx, args.provider), args);
}

export async function finishSignIn(ctx: ProviderAdminContext, args: OperationInput<"finish_sign_in">): Promise<OperationResult<"finish_sign_in">> {
  const own = ownSignIn(ctx, args.provider);
  if (own !== undefined) return ownLoginChanged(ctx, own, await finishAgyLogin(own, args, now(ctx)));
  const target = requireLoginTarget(ctx, args.provider);
  return loginChanged(ctx, target, await finishLoginSignIn(ctx, target, args));
}

export function cancelSignIn(ctx: ProviderAdminContext, args: OperationInput<"cancel_sign_in">): OperationResult<"cancel_sign_in"> {
  const own = ownSignIn(ctx, args.provider);
  if (own !== undefined) return cancelAgyLogin(own, args.credential);
  return cancelLoginSignIn(requireLoginTarget(ctx, args.provider), args.credential);
}

function refuseKeyChange(name: string, entry: ProviderEntry): void {
  const sdk = sdkOf(name, entry);
  if (usesOwnSignIn(sdk)) throw invalidRequest(`${name} uses ${sdk}'s own sign-in and has no API keys; sign in with \`${agySignInCommand(name)}\``);
}

function keyIndex(name: string, entry: ProviderEntry, raw: string): number {
  const key = entry.keys.find((k) => k.name === raw) ?? entry.keys.find((k) => k.name.toLowerCase() === raw.toLowerCase());
  if (key !== undefined) return entry.keys.indexOf(key);
  if (entry.keys.length === 0) {
    throw notFound(`${name} has no configured keys (using ${keysOf(name, entry)[0]?.key.apiKeyEnv ?? "environment variable"} by default). Add a key with \`shore provider auth add ${name}\`.`);
  }
  throw notFound(`${name} has no key named ${JSON.stringify(raw)} (available: ${entry.keys.map((k) => k.name).join(", ")})`);
}

function explicitKeyForm(name: string, entry: ProviderEntry): (text: string) => string {
  return (text) => {
    if (!tomlKeyDefined(text, [...providerPath(name), "api_key_env"])) return text;
    const env = entry.keys[0]?.apiKeyEnv ?? "";
    const without = unsetTomlValue(text, [...providerPath(name), "api_key_env"]).text;
    return appendTomlArrayTable(without, keysPath(name), [["name", toml("default")], ["api_key_env", toml(env)]], providerPath(name));
  };
}

function nextKeyName(entry: ProviderEntry, reserved: readonly string[]): string {
  const taken = new Set([...entry.keys.map((k) => k.name), ...reserved]);
  const candidates = ["default", ...Array.from({ length: taken.size }, (_unused, i) => `key${String(i + 2)}`)];
  return required(candidates.find((name) => !taken.has(name)));
}

interface Check {
  standing: CredentialStanding;
  detail: string;
  models: number | null;
  conclusive: boolean;
}

function fromDiscovery<T>(provider: string, result: DiscoveryResult<T>, count: (value: T) => number): Check {
  if ("ok" in result) {
    const n = count(result.ok);
    return { standing: "works", detail: `${String(n)} models`, models: n, conclusive: true };
  }
  const err = result.err;
  if (err.kind === "http_status") {
    const kind = classifyCredentialFailure(provider, { kind: "http_status", status: err.status, body: err.body });
    if (kind === "invalid_key") return { standing: "invalid", detail: `rejected: HTTP ${String(err.status)}`, models: null, conclusive: true };
    if (kind === "quota_exhausted" || kind === "budget_exhausted") return { standing: "over_quota", detail: `over quota: HTTP ${String(err.status)}`, models: null, conclusive: true };
    if (kind === "rate_limited_credential") return { standing: "works", detail: "rate-limited", models: null, conclusive: true };
  }
  return { standing: "not_checked", detail: `check failed: ${describeDiscoveryError(err)}`, models: null, conclusive: false };
}

async function fetchJson(url: string, headers: Record<string, string>, fetchImpl: typeof fetch): Promise<{ status: number; body: string } | { error: string }> {
  try {
    const response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(20_000) });
    return { status: response.status, body: await response.text() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function checkKey(provider: string, entry: ProviderEntry, secret: string, fetchImpl: typeof fetch = fetch): Promise<Check> {
  const sdk = sdkOf(provider, entry);
  const baseUrl = entry.baseUrl ?? defaultBaseUrl(provider);
  if (sdk === "gemini") return fromDiscovery(provider, await discoverGemini(provider, baseUrl, secret, fetchImpl), (list) => list.length);
  if (baseUrl === undefined) return { standing: "not_checked", detail: "not checked: provider has no validation endpoint", models: null, conclusive: false };
  if (sdk === "openrouter") {
    const reply = await fetchJson(`${baseUrl.replace(/\/+$/, "")}/key`, { authorization: `Bearer ${secret}` }, fetchImpl);
    if ("error" in reply) return { standing: "not_checked", detail: `check failed: ${reply.error}`, models: null, conclusive: false };
    if (reply.status >= 400) return fromDiscovery(provider, { err: { kind: "http_status", provider, status: reply.status, body: reply.body } }, (list: unknown[]) => list.length);
  }
  if (isNanoGptProvider(provider) || sdk === "nanogpt") {
    const usage = await fetchNanoGptSubscription(baseUrl, secret, fetchImpl);
    if ("err" in usage) return fromDiscovery(provider, usage, (list: unknown[]) => list.length);
  }
  const models = sdk === "anthropic"
    ? await discoverAnthropic(provider, baseUrl, secret, fetchImpl)
    : await discoverOpenAiCompatible(provider, baseUrl, secret, fetchImpl);
  return fromDiscovery(provider, models, (list) => list.length);
}

async function checkedKey(ctx: ProviderAdminContext, name: string, entry: ProviderEntry, secret: string, to: "save" | "replace"): Promise<Check> {
  const check = await checkKey(name, entry, secret, ctx.fetchImpl);
  const kept = `key not ${to}d. Pass --no-check to ${to} without validating.`;
  if (check.standing === "invalid" || check.standing === "over_quota") throw invalidRequest(`${name} ${check.detail}; ${kept}`);
  if (!check.conclusive && check.detail.startsWith("check failed")) throw invalidRequest(`${check.detail}; ${kept}`);
  return check;
}

function cleanSecret(raw: string): string {
  const secret = raw.trim();
  if (secret === "") throw invalidRequest("API key cannot be empty");
  if (/\s/.test(secret)) throw invalidRequest("API key must not contain whitespace");
  return secret;
}

function described(check: Check | undefined): string {
  return check === undefined ? "not checked" : check.detail === "" ? check.standing.replaceAll("_", " ") : `${check.standing.replaceAll("_", " ")} · ${check.detail}`;
}

export async function addCredential(ctx: ProviderAdminContext, args: OperationInput<"add_credential">): Promise<OperationResult<"add_credential">> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  if (signsIn(name, entry)) throw invalidRequest(`${name} uses Claude logins instead of API keys; add one with \`shore provider auth add ${name}\``);
  if (usesOwnSignIn(sdkOf(name, entry))) throw invalidRequest(`${name} uses ${sdkOf(name, entry)}'s own sign-in and does not take API keys; sign in with \`${agySignInCommand(name)}\``);
  if (entry.noAuth) throw invalidRequest(`${name} has no_auth enabled; disable it first with \`shore provider set ${name} --auth\``);
  if ((args.secret === undefined) === (args.env === undefined)) throw invalidRequest("Specify either the API key or an environment variable name, not both");
  const implicit = entry.keys.length === 0 ? keysOf(name, entry)[0]?.key : undefined;
  const keepImplicit = implicit !== undefined && secretOf(ctx, name, implicit) !== undefined;
  const requested = args.name?.trim() ?? "";
  const keyName = requested === "" ? nextKeyName(entry, keepImplicit ? ["default"] : []) : requested;
  if (!KEY_NAME.test(keyName)) throw invalidRequest(`Invalid key name ${JSON.stringify(keyName)}: must contain only letters, digits, ., _, @, and -`);
  if (keepImplicit && keyName.toLowerCase() === "default") throw invalidRequest(`"default" is reserved for ${implicit.apiKeyEnv} on ${name}; choose another name`);
  if (entry.keys.some((k) => k.name.toLowerCase() === keyName.toLowerCase())) throw invalidRequest(`${name} already has a key named ${JSON.stringify(keyName)}; choose another name or replace it with \`auth ${keyName} --replace\``);
  let secret: string | undefined;
  let env: string | undefined;
  if (args.secret !== undefined) {
    secret = cleanSecret(args.secret);
  } else {
    env = (args.env ?? "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(env)) throw invalidRequest(`Invalid environment variable name: ${JSON.stringify(args.env)}`);
  }
  const value = secret ?? process.env[env ?? ""]?.trim();
  let check: Check | undefined;
  if (args.no_check !== true && value !== undefined && value !== "") {
    check = await checkedKey(ctx, name, entry, value, "save");
  }
  const store = secretStoreFor(ctx.config.config.dirs.data);
  const file = providerFile(ctx.config, name);
  const fields: [string, string][] = [["name", toml(keyName)], ...(env === undefined ? [] : [["api_key_env", toml(env)] as [string, string]])];
  if (secret !== undefined) store.set(name, keyName, secret);
  try {
    commitConfigEdits(ctx.config, [{
      file,
      edit: (before) => {
        let text = explicitKeyForm(name, entry)(before);
        if (keepImplicit) text = appendTomlArrayTable(text, keysPath(name), [["name", toml("default")], ["api_key_env", toml(implicit.apiKeyEnv)]], providerPath(name));
        return appendTomlArrayTable(text, keysPath(name), fields, providerPath(name));
      },
    }], `adding key ${keyName} to ${name}`);
  } catch (e) {
    if (secret !== undefined) store.remove(name, keyName);
    throw e;
  }
  if (check !== undefined && check.conclusive) noteCredentialStanding(name, keyName, check.standing, check.detail, now(ctx));
  const where = secret !== undefined ? `stored on daemon (${String(lastFour(secret))})` : `from env ${String(env)}${value === undefined || value === "" ? " (currently unset)" : ""}`;
  const kept = keepImplicit ? `; ${implicit.apiKeyEnv} stays first as "default"` : "";
  return changed(ctx, name, file, `Added key "${keyName}" to ${name}, ${where} · ${described(check)}${kept}`);
}

export async function updateCredential(ctx: ProviderAdminContext, args: OperationInput<"update_credential">): Promise<OperationResult<"update_credential">> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  if (usesOwnSignIn(sdkOf(name, entry))) return ownLoginChanged(ctx, name, renameAgyLogin(name, args));
  const login = loginTarget(ctx, name, entry);
  if (login !== undefined) return loginChanged(ctx, login, updateLogin(ctx, login, args));
  const index = keyIndex(name, entry, args.credential);
  const key = entry.keys[index] as ProviderKeyEntry;
  const file = providerFile(ctx.config, name);
  const block: ((text: string) => string)[] = [explicitKeyForm(name, entry)];
  const said: string[] = [];
  let unpin = false;
  if (args.enabled !== undefined) {
    block.push((text) => args.enabled === true ? unsetTomlArrayTableValue(text, keysPath(name), index, "enabled") : setTomlArrayTableValue(text, keysPath(name), index, "enabled", "false"));
    said.push(args.enabled ? "enabled" : "disabled");
    if (!args.enabled && entry.pin === key.name) unpin = true;
  }
  if (args.warn_on_fallback !== undefined) {
    block.push((text) => setTomlArrayTableValue(text, keysPath(name), index, "warn_on_fallback", String(args.warn_on_fallback)));
    said.push(args.warn_on_fallback ? "fallback warning enabled" : "fallback warning disabled");
  }
  let renamed: string | undefined;
  if (args.rename !== undefined) {
    renamed = args.rename.trim();
    if (!KEY_NAME.test(renamed)) throw invalidRequest(`Invalid key name ${JSON.stringify(renamed)}: must contain only letters, digits, ., _, @, and -`);
    if (renamed !== key.name && entry.keys.some((k) => k.name.toLowerCase() === (renamed as string).toLowerCase())) throw invalidRequest(`${name} already has a key named ${JSON.stringify(renamed)}`);
    const to = renamed;
    block.push((text) => setTomlArrayTableValue(text, keysPath(name), index, "name", toml(to)));
    if (entry.pin === key.name && !unpin) block.push((text) => setTomlValue(text, [...providerPath(name), "pin"], toml(to)).text);
    said.push(`renamed to "${to}" (earlier usage stays under "${key.name}")`);
  }
  if (unpin) {
    block.push((text) => unsetTomlValue(text, [...providerPath(name), "pin"]).text);
    said.push("unpinned");
  }
  let replacement: string | undefined;
  let check: Check | undefined;
  if (args.secret !== undefined) {
    if (!key.stored) throw invalidRequest(`"${key.name}" uses environment variable ${key.apiKeyEnv}; update it in the daemon environment, or remove this entry and add a stored key`);
    replacement = cleanSecret(args.secret);
    if (args.no_check !== true) check = await checkedKey(ctx, name, entry, replacement, "replace");
    said.push(`key replaced (${String(lastFour(replacement))}) · ${described(check)}`);
  }
  if (said.length === 0) throw invalidRequest("No changes specified");
  const store = secretStoreFor(ctx.config.config.dirs.data);
  const previous = store.get(name, key.name);
  if (replacement !== undefined) store.set(name, key.name, replacement);
  try {
    commitConfigEdits(ctx.config, [{ file, edit: (before) => block.reduce((text, edit) => edit(text), before) }], `changing key ${key.name} of ${name}`);
  } catch (e) {
    if (replacement !== undefined) {
      if (previous === undefined) store.remove(name, key.name);
      else store.set(name, key.name, previous);
    }
    throw e;
  }
  if (renamed !== undefined && renamed !== key.name) {
    if (key.stored) store.rename(name, key.name, renamed);
    forgetCredentialStanding(name, key.name, renamed);
  }
  if (check?.conclusive === true) noteCredentialStanding(name, renamed ?? key.name, check.standing, check.detail, now(ctx));
  else if (replacement !== undefined) forgetCredentialStanding(name, renamed ?? key.name);
  return changed(ctx, name, file, `${name} key "${key.name}": ${said.join(", ")}`);
}

export async function removeCredential(ctx: ProviderAdminContext, args: OperationInput<"remove_credential">): Promise<OperationResult<"remove_credential">> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  if (usesOwnSignIn(sdkOf(name, entry))) return ownLoginChanged(ctx, name, await removeAgyLogin(name, args.credential));
  const login = loginTarget(ctx, name, entry);
  if (login !== undefined) return loginChanged(ctx, login, removeLogin(ctx, login, args.credential));
  const index = keyIndex(name, entry, args.credential);
  const key = entry.keys[index] as ProviderKeyEntry;
  const file = providerFile(ctx.config, name);
  commitConfigEdits(ctx.config, [{
    file,
    edit: (before) => {
      let text = explicitKeyForm(name, entry)(before);
      if (entry.pin === key.name) text = unsetTomlValue(text, [...providerPath(name), "pin"]).text;
      return removeTomlArrayTable(text, keysPath(name), index);
    },
  }], `removing key ${key.name} from ${name}`);
  if (key.stored) secretStoreFor(ctx.config.config.dirs.data).remove(name, key.name);
  forgetCredentialStanding(name, key.name);
  const left = entry.keys.length - 1;
  const fallback = left === 0 ? `; ${name} now falls back to ${keysOf(name, { ...entry, keys: [] })[0]?.key.apiKeyEnv ?? "its default environment variable"}` : "";
  return changed(ctx, name, file, `Removed key "${key.name}" from ${name}${entry.pin === key.name ? "; automatic key selection restored" : ""}${fallback}`);
}

export async function testCredential(ctx: ProviderAdminContext, args: OperationInput<"test_credential">): Promise<OperationResult<"test_credential">> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  const login = loginTarget(ctx, name, entry);
  if (login !== undefined) return testLogin(ctx, login, args.credential);
  if (usesOwnSignIn(sdkOf(name, entry))) return testAgySignIn(name, args.credential, now(ctx));
  const implicit = entry.keys.length === 0 ? keysOf(name, entry)[0]?.key : undefined;
  const key = implicit !== undefined && implicit.name === args.credential ? implicit : entry.keys[keyIndex(name, entry, args.credential)] as ProviderKeyEntry;
  const secret = secretOf(ctx, name, key);
  if (secret === undefined) {
    return { provider: name, credential: key.name, ok: false, standing: "missing", detail: key.stored ? "no stored key" : `${key.apiKeyEnv} is not set`, model_count: null };
  }
  const check = await checkKey(name, entry, secret, ctx.fetchImpl);
  if (check.conclusive) noteCredentialStanding(name, key.name, check.standing, check.detail, now(ctx));
  return { provider: name, credential: key.name, ok: check.standing === "works", standing: check.standing, detail: check.detail, model_count: check.models };
}

export function orderCredentials(ctx: ProviderAdminContext, args: OperationInput<"order_credentials">): OperationResult<"order_credentials"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  refuseKeyChange(name, entry);
  if (signsIn(name, entry)) throw invalidRequest(`${name} uses the login you choose; specify one with \`shore provider auth use ${name} <name>\``);
  const wanted = args.order.map((raw) => keyIndex(name, entry, raw.trim()));
  if (new Set(wanted).size !== wanted.length) throw invalidRequest("Duplicate key in order list");
  const order = [...wanted, ...entry.keys.map((_, i) => i).filter((i) => !wanted.includes(i))];
  const file = providerFile(ctx.config, name);
  commitConfigEdits(ctx.config, [{ file, edit: (before) => reorderTomlArrayTables(explicitKeyForm(name, entry)(before), keysPath(name), order) }], `reordering ${name}'s keys`);
  const names = order.map((i) => entry.keys[i]?.name ?? "").join(", ");
  return changed(ctx, name, file, `${name} key order set to: ${names}${entry.pin === undefined ? "" : ` (pinned to "${entry.pin}")`}`);
}

export function selectCredential(ctx: ProviderAdminContext, args: OperationInput<"select_credential">): OperationResult<"select_credential"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  if (usesOwnSignIn(sdkOf(name, entry))) return ownLoginChanged(ctx, name, useAgyLogin(name, args.credential, now(ctx)));
  const login = loginTarget(ctx, name, entry);
  if (login !== undefined) return loginChanged(ctx, login, useLogin(ctx, login, args.credential));
  const file = providerFile(ctx.config, name);
  if (args.credential === null) {
    commitConfigEdits(ctx.config, [{ file, edit: (before) => unsetTomlValue(before, [...providerPath(name), "pin"]).text }], `unpinning ${name}`);
    return changed(ctx, name, file, `${name} unpinned; automatic key selection restored`);
  }
  const key = entry.keys[keyIndex(name, entry, args.credential)] as ProviderKeyEntry;
  if (!key.enabled) throw invalidRequest(`"${key.name}" is disabled; enable it before pinning`);
  commitConfigEdits(ctx.config, [{ file, edit: (before) => setTomlValue(explicitKeyForm(name, entry)(before), [...providerPath(name), "pin"], toml(key.name)).text }], `pinning ${name} to ${key.name}`);
  return changed(ctx, name, file, `${name} pinned to "${key.name}"; fallback to other keys is disabled`);
}

export function setCredentialLimit(ctx: ProviderAdminContext, args: OperationInput<"set_credential_limit">): OperationResult<"set_credential_limit"> {
  const { name, entry } = resolveProvider(ctx.config.config, args.provider);
  refuseKeyChange(name, entry);
  if (signsIn(name, entry)) throw invalidRequest(`${name} uses Claude logins, which have no limits to set`);
  if (args.cost_usd === undefined) throw invalidRequest("Specify a spend limit amount, or null to remove the limit");
  const index = keyIndex(name, entry, args.credential);
  const key = entry.keys[index] as ProviderKeyEntry;
  const file = providerFile(ctx.config, name);
  if (args.cost_usd === null) {
    commitConfigEdits(ctx.config, [{
      file,
      edit: (before) => ["spend_limit_usd", "spend_period"].reduce((text, field) => unsetTomlArrayTableValue(text, keysPath(name), index, field), explicitKeyForm(name, entry)(before)),
    }], `clearing the limit on ${name} key ${key.name}`);
    return changed(ctx, name, file, `Removed spend limit for ${name} key "${key.name}"`);
  }
  if (!Number.isFinite(args.cost_usd) || args.cost_usd <= 0) throw invalidRequest("Spend limit must be greater than $0");
  const period = args.period ?? key.spendLimit?.period ?? "month";
  if (!(SPEND_PERIODS as readonly string[]).includes(period)) throw invalidRequest(`Spend limit period must be one of: ${SPEND_PERIODS.join(", ")}`);
  const cost = args.cost_usd;
  commitConfigEdits(ctx.config, [{
    file,
    edit: (before) => {
      const text = setTomlArrayTableValue(explicitKeyForm(name, entry)(before), keysPath(name), index, "spend_limit_usd", tomlNumber(cost));
      return setTomlArrayTableValue(text, keysPath(name), index, "spend_period", toml(period));
    },
  }], `limiting ${name} key ${key.name}`);
  const next = entry.keys.filter((k) => k.enabled && k.name !== key.name).length > 0 && entry.pin === undefined;
  return changed(ctx, name, file, `Set spend limit for ${name} key "${key.name}" to $${cost.toFixed(2)}/${period}${next ? " (falls back to next key when exceeded)" : " (requests rejected when exceeded)"}`);
}
