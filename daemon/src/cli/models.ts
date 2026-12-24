import type { ModelFavorite, ModelInfoResult, ModelListing, ModelOverviewRole, ModelResetResult, ModelSettingChanged, ModelSettingsDetail, ModelSettingsOverview, ModelSettingsResult, ModelSummary, ModelSwitchResult, ThreadListing } from "../protocol/operations.ts";
import { abbreviateModel, screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, optional, text, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, printWarning } from "./terminal.ts";
import { count, empty, hidden, note, Rows, section, Table } from "./vocab.ts";

export function modelsByProvider(listing: Pick<ModelListing, "models">): (ModelSummary & { readonly provider: string })[] {
  return Object.entries(listing.models).flatMap(([provider, models]) => models.map((model) => ({ ...model, provider }))).toSorted((a, b) => Number(!a.favorite) - Number(!b.favorite));
}

function scalar(value: unknown): string {
  if (value === null || value === undefined || value === "") return "(unset)";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return Array.isArray(value) ? value.map(scalar).join(", ") : "(table)";
}

function tokens(value: number | null): number {
  const whole = value ?? 0;
  return Number.isSafeInteger(whole) ? Math.max(whole, 0) : 0;
}

function roles(screen: Screen, data: ModelListing): string {
  if (data.roles.length === 0) return "";
  const rows = new Rows();
  for (const role of data.roles) {
    const model = role.model ?? "";
    rows.add(role.role, model === "" ? "(not set)" : model, { note: role.source ?? "", tone: model === "" ? "muted" : "plain" });
  }
  return `${section(screen, "active")}${rows.drawn(screen)}\n`;
}

function modelRows(screen: Screen, models: readonly (ModelSummary & { readonly provider: string })[], active: string): string {
  const rows = new Rows();
  for (const model of models) {
    const isActive = active !== "" && model.qualified_name === active;
    rows.add(model.name, model.provider, { mark: isActive ? "active" : "none", tone: isActive ? "active" : "plain" });
  }
  return rows.drawn(screen);
}

export function modelList(screen: Screen, data: ModelListing): string {
  const active = data.active ?? "";
  const models = modelsByProvider(data);
  const favorites = models.filter((model) => model.favorite);
  const rest = models.filter((model) => !model.favorite);
  let out = roles(screen, data);
  if (favorites.length > 0) out += `${section(screen, "favorites")}${modelRows(screen, favorites, active)}${data.favorites_only ? "" : "\n"}`;
  if (data.favorites_only) return favorites.length > 0 ? out : `${out}${section(screen, "favorites")}${empty(screen, "no favorites; run `shore model fav <name>` to add one")}`;
  out += section(screen, "models");
  out += rest.length > 0 ? modelRows(screen, rest, active) : empty(screen, favorites.length === 0 ? "no models available; run `shore provider add` to add a provider" : "no non-favorite models");
  return !data.include_hidden && data.hidden_count > 0 ? `${out}\n${hidden(screen, data.hidden_count, "--all")}` : out;
}

export function modelInfo(screen: Screen, data: ModelInfoResult): string {
  const rows = new Rows();
  for (const [label, value] of [["provider", data.provider_key], ["model id", data.model_id], ["sdk", data.sdk], ["base url", data.base_url], ["api key env", data.api_key_env]] as const) rows.add(label, scalar(value));
  const context = tokens(data.max_context_tokens);
  if (context > 0) rows.add("context", count(context));
  const most = tokens(data.max_output_tokens);
  if (most > 0) rows.add("max output", count(most));
  return `${section(screen, data.qualified_name)}${rows.drawn(screen)}`;
}

function overviewRole(screen: Screen, role: ModelOverviewRole): string {
  const tuned = role.settings.length > 0;
  const head = new Rows();
  head.add(role.role, abbreviateModel(role.model ?? ""), { mark: tuned ? "active" : "off", tone: tuned ? "plain" : "muted" });
  const rows = new Rows(1);
  if ((role.source ?? "") !== "") rows.add("source", role.source ?? "");
  rows.add("update", "shore model setting KEY VALUE", { tone: "muted" });
  if (role.error !== null) rows.add("unresolved", role.error, { tone: "bad" });
  const saved = new Rows(2);
  for (const setting of role.settings) saved.add(setting.key, scalar(setting.value), { note: setting.scope });
  return `${head.drawn(screen)}${rows.drawn(screen)}${saved.drawn(screen)}`;
}

function settingsOverview(screen: Screen, data: ModelSettingsOverview): string {
  const heading = section(screen, "model settings", data.character ?? undefined);
  if (data.roles.length === 0) return `${heading}${empty(screen, "no models configured yet")}`;
  return `${heading}${data.roles.map((role) => overviewRole(screen, role)).join("\n")}`;
}

function sourceOf(key: string, data: ModelSettingsDetail): string {
  const saved = (settings: Readonly<Record<string, unknown>> | null): boolean => settings?.[key] !== undefined && settings[key] !== null;
  if (saved(data.saved_character)) return "character";
  return saved(data.saved_global) ? "global" : "default";
}

function settingsDetail(screen: Screen, data: ModelSettingsDetail): string {
  const honored = (key: string): boolean => data.setting_schema.some((entry) => entry.key === key && (entry.applicability === "always" || entry.applicability === "honored"));
  const table = new Table(["setting", "value", "source"], ["left", "left", "left"]);
  let ignored = 0;
  for (const [key, value] of Object.entries(data.effective_sampler)) {
    if (data.key !== undefined && data.key !== key) continue;
    const source = sourceOf(key, data);
    const isSet = value !== null || source !== "default";
    if (!honored(key)) ignored += isSet ? 1 : 0;
    else if (isSet) table.row([key, scalar(value), source]);
  }
  const heading = section(screen, "model settings", data.model);
  if (table.empty) {
    const why = data.key === undefined ? "no overrides set; using built-in defaults" : honored(data.key) ? "unset (using built-in default)" : "set, but ignored by this model's SDK";
    return `${heading}${empty(screen, why)}`;
  }
  const unshown = ignored > 0 ? note(screen, `${ignored === 1 ? "1 saved setting is" : `${String(ignored)} saved settings are`} hidden (ignored by this model's SDK)`) : "";
  return `${heading}${table.drawn(screen)}\n${note(screen, "precedence: character > global > default")}${unshown}`;
}

export function modelSettings(screen: Screen, data: ModelSettingsResult): string {
  return "roles" in data ? settingsOverview(screen, data) : settingsDetail(screen, data);
}

export function modelSwitched(data: ModelSwitchResult, effort?: string): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target === "current") return data.active === null ? "No chat model configured\n" : `Current chat model: ${model}\n`;
  const shadowed = data.target === "character" ? data.shadowed_by_thread : undefined;
  const thread = shadowed === undefined ? "" : `  note: thread override${shadowed === null ? "" : ` (${shadowed})`} takes precedence in this thread\n`;
  if (data.target === "thread") return `Thread model set to ${model}\n`;
  return `Chat model set to ${model}${effort === undefined ? "" : ` · ${effort}`}\n${thread}`;
}

export function modelFavorited(data: ModelFavorite): string {
  const name = abbreviateModel(data.qualified_name);
  if (data.favorite) return data.changed ? `Favorited ${name}\n` : `${name} is already a favorite\n`;
  return data.changed ? `Unfavorited ${name}\n` : `${name} is not a favorite\n`;
}

export function modelReset(data: ModelResetResult): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target === "thread") return `Reset thread model to character default${data.active === null ? "" : ` (${model})`}\n`;
  return `Reset chat model to ${model}\n`;
}

export function settingChanged(data: ModelSettingChanged): string {
  const model = abbreviateModel(data.model);
  const where = `${model} (${data.scope === "global" ? "global" : "character"})`;
  if (data.value === null || data.value === undefined) return `Cleared ${data.key} for ${where}\n`;
  return `${data.key} = ${typeof data.value === "string" ? data.value : JSON.stringify(data.value)} for ${where}\n`;
}

function namedThread(invocation: Invocation): string | undefined {
  const { thread } = invocation.leading;
  return thread === undefined || thread === "" ? undefined : thread;
}

function threadFor(threads: ThreadListing, name: string): ThreadListing["threads"][number] | undefined {
  return threads.threads.find((view) => view.id === name);
}

async function pinned(invocation: Invocation, name: string, model: string | undefined, effort?: string): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const threads = await connection.operation("thread_model", { name, ...optional("model", model), ...optional("effort", effort) }, terminal);
  if (flag(invocation, "json")) return printJson(terminal, threads);
  const own = threadFor(threads, name)?.chat_model ?? undefined;
  terminal.out(own === undefined ? `Reset thread ${name} to character default model\n` : `Set thread ${name} model to ${own}${effort === undefined ? "" : ` · ${effort}`}\n`);
}

async function reset(invocation: Invocation): Promise<void> {
  const thread = namedThread(invocation);
  if (thread !== undefined) return pinned(invocation, thread, undefined);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("reset_model", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelReset(data));
}

async function listModels(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const json = flag(invocation, "json");
  const data = await connection.operation("list_models", { ...optional("include_hidden", flag(invocation, "all") || undefined), ...optional("favorites_only", flag(invocation, "favorites") || undefined) }, terminal);
  if (json) printJson(terminal, data);
  else terminal.out(modelList(screenOf(terminal), data));
}

async function use(invocation: Invocation): Promise<void> {
  const name = text(invocation, "name") ?? "";
  const effort = text(invocation, "effort");
  const thread = namedThread(invocation);
  if (thread !== undefined) return pinned(invocation, thread, name, effort);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("switch_model", { name, ...optional("effort", effort) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelSwitched(data, effort));
}

async function info(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("model_info", { name: text(invocation, "name") ?? "" }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelInfo(screenOf(terminal), data));
}

async function threadEffort(invocation: Invocation, name: string, effort: string | undefined): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const listed = await connection.operation("thread_effort", { name, ...optional("effort", effort) }, terminal);
  if (flag(invocation, "json")) return printJson(terminal, listed);
  const own = threadFor(listed, name)?.reasoning_effort ?? undefined;
  terminal.out(own === undefined ? `Reset thread ${name} to default reasoning effort\n` : `Set thread ${name} reasoning effort to ${own}\n`);
}

async function changeSetting(invocation: Invocation): Promise<void> {
  const key = text(invocation, "key");
  const value = text(invocation, "value");
  const clearing = flag(invocation, "reset");
  const model = text(invocation, "model");
  const thread = namedThread(invocation);
  const forThread = thread !== undefined && key?.trim() === "reasoning_effort" && !flag(invocation, "global") && model === undefined && (clearing || value !== undefined);
  if (forThread) return threadEffort(invocation, thread, clearing ? undefined : value);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const json = flag(invocation, "json");
  const aimed = optional("name", model);
  if (key !== undefined && (clearing || value !== undefined)) {
    const changed = await connection.operation("set_model_setting", { ...aimed, key, value: clearing ? null : value?.trim(), scope: flag(invocation, "global") ? "global" : "character" }, terminal);
    if (json) printJson(terminal, changed);
    else terminal.out(settingChanged(changed));
    if (!json && changed.warning !== undefined) printWarning(terminal, changed.warning);
    return;
  }
  const overview = key === undefined && model === undefined;
  const data = await connection.operation("model_settings", { ...aimed, ...optional("key", key), ...optional("overview", overview || undefined) }, terminal);
  if (json) printJson(terminal, data);
  else terminal.out(modelSettings(screenOf(terminal), data));
}

async function favorite(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("favorite_model", { name: text(invocation, "name") ?? "", favorite: !flag(invocation, "off") }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelFavorited(data));
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const MODEL_NAME: ArgSpec = { name: "NAME", help: "Model name or provider:model_id", completes: "models" };

export const MODEL: CommandSpec = {
  name: "model",
  about: "List models, switch active model, or configure settings",
  options: [
    { long: "all", help: "Include models hidden by discovery.ignore" },
    { long: "favorites", short: "f", help: "Show favorites only", conflicts: ["all"] },
    JSON_OPTION,
  ],
  run: listModels,
  commands: [
    {
      name: "use",
      about: "Set the active chat model",
      more: "Sets the character's default chat model (used by threads without an override). With -t, sets a model override for that thread only.",
      examples: ["shore model use opus", "shore model use opus --effort max", "shore -t side model use sonnet"],
      args: [MODEL_NAME],
      options: [{ long: "effort", value: "LEVEL", help: "Reasoning effort to use with it, e.g. low or high" }, JSON_OPTION],
      run: use,
    },
    {
      name: "info",
      about: "Show model provider, SDK, and token limits",
      more: "Defaults to the active chat model if NAME is omitted.",
      examples: ["shore model info"],
      args: [{ name: "NAME", help: "Model name (default: active chat model)", optional: true, completes: "models" }],
      options: [JSON_OPTION],
      run: info,
    },
    {
      name: "setting",
      about: "View or configure model settings (e.g. temperature)",
      more: "Without KEY, lists roles with configured overrides. Pass KEY and VALUE to set a value, or KEY --reset to clear it. With -t, reasoning_effort applies to that thread only.\n\nKeys: temperature, top_p, reasoning_effort, reasoning_budget_tokens, max_output_tokens, cache_ttl, cache_keepalive (ping interval or off), cache_keepalive_pings, sdk, reasoning_replay, max_tool_rounds, supports_images; provider-specific: openrouter_routing, gemini_thinking_mode, zai_clear_reasoning.",
      examples: ["shore model setting temperature 0.8", "shore model setting temperature --reset"],
      args: [
        { name: "KEY", help: "Setting key, e.g. temperature or reasoning_effort", optional: true, completes: "setting-keys" },
        { name: "VALUE", help: "Setting value (true/false for booleans; off/none to disable reasoning)", optional: true, completes: "setting-values" },
      ],
      options: [
        { long: "global", help: "Apply globally to all characters instead of only the active character" },
        { long: "reset", help: "Clear saved override for KEY" },
        { long: "model", value: "MODEL", help: "Target a specific model without switching to it", completes: "models" },
        JSON_OPTION,
      ],
      run: changeSetting,
    },
    {
      name: "fav",
      about: "Favorite or unfavorite a model",
      more: "Favorites sort first across all characters and remain visible even if matched by discovery.ignore.",
      examples: ["shore model fav opus", "shore model fav opus --off"],
      args: [MODEL_NAME],
      options: [{ long: "off", help: "Remove from favorites" }, JSON_OPTION],
      run: favorite,
    },
    {
      name: "reset",
      about: "Reset chat model to default",
      more: "Clears the character's chat model override (falling back to chat.model in config or the first available model). With -t, clears that thread's model override.",
      options: [JSON_OPTION],
      run: reset,
    },
  ],
};
