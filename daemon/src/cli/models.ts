import type { OperationInput } from "../operations/types.ts";
import type { BackgroundModelTarget, ModelFavorite, ModelInfoResult, ModelListing, ModelOverviewRole, ModelResetResult, ModelSettingChanged, ModelSettingsDetail, ModelSettingsOverview, ModelSettingsResult, ModelSummary, ModelSwitchResult, ThreadListing } from "../protocol/operations.ts";
import { abbreviateModel, screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, optional, text, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, printWarning } from "./terminal.ts";
import { count, empty, hidden, note, Rows, section, Table } from "./vocab.ts";

type Target = Pick<OperationInput<"reset_model">, "background_task" | "subagent">;

export function modelsByProvider(listing: Pick<ModelListing, "models">): (ModelSummary & { readonly provider: string })[] {
  return Object.entries(listing.models).flatMap(([provider, models]) => models.map((model) => ({ ...model, provider }))).toSorted((a, b) => Number(!a.favorite) - Number(!b.favorite));
}

export function roleLabel(role: string): string {
  if (role === "background") return "wakes";
  if (role === "sub-agents") return "subagents";
  return role.startsWith("sub-agent: ") ? `subagent ${role.slice("sub-agent: ".length)}` : role;
}

function plural(label: string): boolean {
  return label === "wakes" || label === "subagents";
}

function joinNames(names: readonly string[]): string {
  const last = names.at(-1);
  return names.length < 2 ? (last ?? "") : `${names.slice(0, -1).join(", ")} and ${String(last)}`;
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
    rows.add(roleLabel(role.role), model === "" ? "(not set)" : model, { note: role.source ?? "", tone: model === "" ? "muted" : "plain" });
  }
  return `${section(screen, "in use")}${rows.drawn(screen)}\n`;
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
  if (data.favorites_only) return favorites.length > 0 ? out : `${out}${section(screen, "favorites")}${empty(screen, "none yet; `shore model fav <name>` adds one")}`;
  out += section(screen, "models");
  out += rest.length > 0 ? modelRows(screen, rest, active) : empty(screen, favorites.length === 0 ? "none yet; `shore provider add` adds a provider" : "nothing outside favorites");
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
  head.add(roleLabel(role.role), abbreviateModel(role.model ?? ""), { mark: tuned ? "active" : "off", tone: tuned ? "plain" : "muted" });
  const rows = new Rows(1);
  if ((role.source ?? "") !== "") rows.add("from", role.source ?? "");
  rows.add("change with", `shore model setting ${role.flag}`, { tone: "muted" });
  if (role.error !== null) rows.add("unresolved", role.error, { tone: "bad" });
  const saved = new Rows(2);
  for (const setting of role.settings) saved.add(setting.key, scalar(setting.value), { note: setting.scope });
  return `${head.drawn(screen)}${rows.drawn(screen)}${saved.drawn(screen)}`;
}

function settingsOverview(screen: Screen, data: ModelSettingsOverview): string {
  const heading = section(screen, "model settings", data.character ?? undefined);
  if (data.roles.length === 0) return `${heading}${empty(screen, "nothing resolves to a model yet")}`;
  const others = data.inherited_count;
  const inherited = others > 0 ? note(screen, others === 1 ? "1 more role has no settings of its own" : `${String(others)} more roles have no settings of their own`) : "";
  return `${heading}${data.roles.map((role) => overviewRole(screen, role)).join("\n")}${inherited === "" ? "" : `\n${inherited}`}`;
}

function sourceOf(key: string, data: ModelSettingsDetail): string {
  const saved = (settings: Readonly<Record<string, unknown>> | null): boolean => settings?.[key] !== undefined && settings[key] !== null;
  if (saved(data.saved_character)) return "character";
  return saved(data.saved_global) ? "global" : "default";
}

function settingsDetail(screen: Screen, data: ModelSettingsDetail): string {
  const honored = (key: string): boolean => data.setting_schema.some((entry) => entry.key === key && (entry.applicability === "always" || entry.applicability === "honored"));
  const table = new Table(["setting", "value", "from"], ["left", "left", "left"]);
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
    const why = data.key === undefined ? "nothing set; every value is the built-in default" : honored(data.key) ? "not set; this one is the built-in default" : "set, but this model's sdk ignores it";
    return `${heading}${empty(screen, why)}`;
  }
  const unshown = ignored > 0 ? note(screen, `${ignored === 1 ? "1 saved setting isn't" : `${String(ignored)} saved settings aren't`} shown: this model's sdk ignores ${ignored === 1 ? "it" : "them"}`) : "";
  return `${heading}${table.drawn(screen)}\n${note(screen, "a character's setting wins over a global one, and a global one over the default")}${unshown}`;
}

export function modelSettings(screen: Screen, data: ModelSettingsResult): string {
  return "roles" in data ? settingsOverview(screen, data) : settingsDetail(screen, data);
}

function capitalized(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function modelSwitched(data: ModelSwitchResult): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target === "current") return data.active === null ? "No chat model is set\n" : `The chat model is ${model}\n`;
  if (data.target === "role") return `${capitalized(roleLabel(data.role))} now ${plural(roleLabel(data.role)) ? "run" : "runs"} on ${model}\n${data.cleared.length > 0 ? `  cleared ${joinNames(data.cleared)}\n` : ""}`;
  const shadowed = data.target === "character" ? data.shadowed_by_thread : undefined;
  const thread = shadowed === undefined ? "" : `  this thread${shadowed === null ? "" : ` (${shadowed})`} has its own model, so it keeps using that\n`;
  if (data.target === "thread") return `This thread now uses ${model}\n`;
  return `Switched the chat model to ${model}\n${thread}`;
}

export function modelFavorited(data: ModelFavorite): string {
  const name = abbreviateModel(data.qualified_name);
  if (data.favorite) return data.changed ? `Favorited ${name}\n` : `${name} is already a favorite\n`;
  return data.changed ? `Unfavorited ${name}\n` : `${name} wasn't a favorite\n`;
}

export function modelReset(data: ModelResetResult): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target === "thread") return `This thread is back to the character's model${data.active === null ? "" : `, ${model}`}\n`;
  if (data.target === "character") return `The chat model is back to ${model}\n`;
  const label = roleLabel(data.role);
  const role = `${capitalized(label)} ${plural(label) ? "are" : "is"}`;
  if (data.roles.every((each) => each.model === data.active && each.source === data.source)) return `${role} back to ${model} (${data.source ?? "config default"})\n`;
  const each = data.roles.map((one) => `  ${roleLabel(one.role)}: ${abbreviateModel(one.model ?? "(none)")} (${one.source ?? "config default"})\n`);
  return `${role} back to their defaults:\n${each.join("")}`;
}

export function settingChanged(data: ModelSettingChanged): string {
  const model = abbreviateModel(data.model);
  const where = `${data.background_task === undefined ? model : `wakes on ${model}`}, in ${data.scope === "global" ? "every character" : "this character"}`;
  if (data.value === null || data.value === undefined) return `Cleared ${data.key} for ${where}\n`;
  return `${data.key} = ${typeof data.value === "string" ? data.value : JSON.stringify(data.value)} for ${where}\n`;
}

function target(invocation: Invocation): Target & { readonly bare: boolean } {
  const background = text(invocation, "background") as BackgroundModelTarget | undefined;
  const wakes = flag(invocation, "wake") ? "wake" : background;
  const subagent = text(invocation, "subagent");
  return { ...optional("background_task", wakes), ...optional("subagent", subagent), bare: !flag(invocation, "chat") && wakes === undefined && subagent === undefined };
}

function namedThread(invocation: Invocation, chosen: Target): string | undefined {
  const { thread } = invocation.leading;
  return thread === undefined || thread === "" || chosen.background_task !== undefined || chosen.subagent !== undefined ? undefined : thread;
}

function threadFor(threads: ThreadListing, name: string): ThreadListing["threads"][number] | undefined {
  return threads.threads.find((view) => view.id === name);
}

async function pinned(invocation: Invocation, name: string, model: string | undefined): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const threads = await connection.operation("thread_model", { name, ...optional("model", model) }, terminal);
  if (flag(invocation, "json")) return printJson(terminal, threads);
  const own = threadFor(threads, name)?.chat_model ?? undefined;
  terminal.out(own === undefined ? `Thread ${name} now uses the character's model\n` : `Thread ${name} now has its own model: ${own}\n`);
}

async function reset(invocation: Invocation, chosen: Target): Promise<void> {
  const thread = namedThread(invocation, chosen);
  if (thread !== undefined) return pinned(invocation, thread, undefined);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("reset_model", { ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelReset(data));
}

async function listModels(invocation: Invocation): Promise<void> {
  if (flag(invocation, "reset")) return reset(invocation, {});
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const json = flag(invocation, "json");
  if (flag(invocation, "info")) {
    const data = await connection.operation("model_info", {}, terminal);
    if (json) printJson(terminal, data);
    else terminal.out(modelInfo(screenOf(terminal), data));
    return;
  }
  const data = await connection.operation("list_models", { ...optional("include_hidden", flag(invocation, "all") || undefined), ...optional("favorites_only", flag(invocation, "favorites") || undefined) }, terminal);
  if (json) printJson(terminal, data);
  else terminal.out(modelList(screenOf(terminal), data));
}

async function use(invocation: Invocation): Promise<void> {
  const chosen = target(invocation);
  const name = text(invocation, "name") ?? "";
  const thread = namedThread(invocation, chosen);
  if (thread !== undefined) return pinned(invocation, thread, name);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("switch_model", { name, ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelSwitched(data));
}

async function info(invocation: Invocation): Promise<void> {
  const chosen = target(invocation);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("model_info", { name: text(invocation, "name") ?? "", ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelInfo(screenOf(terminal), data));
}

async function threadEffort(invocation: Invocation, name: string, effort: string | undefined): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const listed = await connection.operation("thread_effort", { name, ...optional("effort", effort) }, terminal);
  if (flag(invocation, "json")) return printJson(terminal, listed);
  const own = threadFor(listed, name)?.reasoning_effort ?? undefined;
  terminal.out(own === undefined ? `Thread ${name} now uses the character's reasoning effort\n` : `Thread ${name} now has its own reasoning effort: ${own}\n`);
}

async function changeSetting(invocation: Invocation): Promise<void> {
  const chosen = target(invocation);
  const key = text(invocation, "key");
  const value = text(invocation, "value");
  const clearing = flag(invocation, "reset");
  const model = text(invocation, "model");
  const thread = namedThread(invocation, chosen);
  const forThread = thread !== undefined && key?.trim() === "reasoning_effort" && !flag(invocation, "global") && model === undefined && (clearing || value !== undefined);
  if (forThread) return threadEffort(invocation, thread, clearing ? undefined : value);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const json = flag(invocation, "json");
  const aimed = { ...optional("name", model), ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) };
  if (key !== undefined && (clearing || value !== undefined)) {
    const changed = await connection.operation("set_model_setting", { ...aimed, key, value: clearing ? null : value?.trim(), scope: flag(invocation, "global") ? "global" : "character" }, terminal);
    if (json) printJson(terminal, changed);
    else terminal.out(settingChanged(changed));
    if (!json && changed.warning !== undefined) printWarning(terminal, changed.warning);
    return;
  }
  const overview = key === undefined && chosen.bare && model === undefined;
  const data = await connection.operation("model_settings", { ...aimed, ...optional("key", key), ...optional("overview", overview || undefined) }, terminal);
  if (json) printJson(terminal, data);
  else terminal.out(modelSettings(screenOf(terminal), data));
}

async function favorite(invocation: Invocation, favored: boolean): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("favorite_model", { name: text(invocation, "name") ?? "", favorite: favored }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(modelFavorited(data));
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const TARGET: readonly OptionSpec[] = [
  { long: "chat", help: "The chat model (the default)" },
  { long: "wake", help: "The model wakes run on", conflicts: ["chat", "background"] },
  { long: "background", value: "BACKGROUND", missing: "all", choices: ["all", "wake"], hidden: true, help: "The old spelling of --wake", conflicts: ["chat"] },
  { long: "subagent", value: "SUBAGENT", missing: "all", help: "Subagents: all of them, or one with --subagent=<name>", conflicts: ["chat", "wake", "background"], completes: "subagents" },
];
const MODEL_NAME: ArgSpec = { name: "NAME", help: "The model's name, or provider:model_id", completes: "models" };

export const MODEL: CommandSpec = {
  name: "model",
  about: "List models, switch the one in use, or change its settings",
  options: [
    { long: "all", help: "Also list the models discovery.ignore hides" },
    { long: "favorites", short: "f", help: "List only favorites", conflicts: ["all"] },
    JSON_OPTION,
    { long: "info", help: "Superseded by `shore model info`", hidden: true },
    { long: "reset", help: "Superseded by `shore model reset`", hidden: true },
  ],
  run: listModels,
  commands: [
    {
      name: "use",
      about: "Switch the model something runs on",
      more: "Without a flag, it sets the character's chat model, which every thread without a model of its own uses. With -t it gives only that thread its own model. --wake and --subagent set what those run on, in the config file, for every character.",
      examples: ["shore model use opus", "shore model use openrouter:glm-5 --wake", "shore -t side model use sonnet"],
      args: [MODEL_NAME],
      options: [...TARGET, JSON_OPTION],
      run: use,
    },
    {
      name: "info",
      about: "Describe a model: its provider, SDK and limits",
      more: "Without a name, it describes the chat model in use, or with --wake or --subagent, the model those run on.",
      examples: ["shore model info", "shore model info --wake"],
      args: [{ name: "NAME", help: "The model to describe", optional: true, completes: "models" }],
      options: [...TARGET, JSON_OPTION],
      run: info,
    },
    {
      name: "setting",
      about: "Show or change a model's settings, such as temperature",
      more: "Without a key, it lists each role that has settings of its own. With a key and a value it saves that setting, and --reset with a key clears it. --wake and --subagent change only those. With -t, reasoning_effort is saved for that thread alone.\n\nKeys: temperature, top_p, reasoning_effort, reasoning_budget_tokens, max_output_tokens, cache_ttl, cache_keepalive (the time between cache pings, or off), cache_keepalive_pings, sdk, reasoning_replay, max_tool_rounds and supports_images, and for their providers openrouter_routing, gemini_thinking_mode and zai_clear_reasoning.",
      examples: ["shore model setting temperature 0.8", "shore model setting reasoning_effort low --wake", "shore model setting temperature --reset"],
      args: [
        { name: "KEY", help: "The setting, such as temperature or reasoning_effort", optional: true, completes: "setting-keys" },
        { name: "VALUE", help: "The value to save: true or false for switches, off or none to stop reasoning", optional: true, completes: "setting-values" },
      ],
      options: [
        { long: "global", help: "Save it for every character, not just this one" },
        { long: "reset", help: "Clear the saved value for KEY" },
        ...TARGET,
        { long: "model", value: "MODEL", help: "Tune a named model without switching to it", conflicts: ["chat", "wake", "background", "subagent"], completes: "models" },
        JSON_OPTION,
      ],
      run: changeSetting,
    },
    {
      name: "fav",
      about: "Mark a model as a favorite, so it sorts first in every list",
      more: "Favorites are shared by every character. A favorite stays listed even when discovery.ignore would hide it.",
      args: [MODEL_NAME],
      options: [JSON_OPTION],
      run: (invocation) => favorite(invocation, true),
    },
    {
      name: "unfav",
      about: "Stop a model being a favorite",
      args: [{ ...MODEL_NAME, completes: "favorite-models" }],
      options: [JSON_OPTION],
      run: (invocation) => favorite(invocation, false),
    },
    {
      name: "reset",
      about: "Go back to the model something would use if you hadn't chosen one",
      more: "Without a flag, it clears the character's chat model, so chat.model in the config, or else the first model there is, is used. With -t it clears that thread's own model, so the thread uses the character's. --wake clears the model wakes run on, and --subagent every subagent's.",
      options: [...TARGET, JSON_OPTION],
      run: (invocation) => reset(invocation, target(invocation)),
    },
  ],
};
