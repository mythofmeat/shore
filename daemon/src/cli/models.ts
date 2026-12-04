import type { OperationInput } from "../operations/types.ts";
import type { BackgroundModelTarget, ModelFavorite, ModelInfoResult, ModelListing, ModelOverviewRole, ModelResetResult, ModelSettingChanged, ModelSettingsDetail, ModelSettingsOverview, ModelSettingsResult, ModelSummary, ModelSwitchResult, ThreadListing } from "../protocol/operations.ts";
import { abbreviateModel, screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, optional, text, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson } from "./terminal.ts";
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
  if (data.favorites_only) return favorites.length > 0 ? out : `${out}${section(screen, "favorites")}${empty(screen, "none yet · shore model fav <name>")}`;
  out += section(screen, "models");
  out += rest.length > 0 ? modelRows(screen, rest, active) : empty(screen, favorites.length === 0 ? "no models available" : "nothing outside favorites");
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
  rows.add("target", `shore model setting ${role.flag}`, { tone: "muted" });
  if (role.error !== null) rows.add("unresolved", role.error, { tone: "bad" });
  const saved = new Rows(2);
  for (const setting of role.settings) saved.add(setting.key, scalar(setting.value), { note: setting.scope });
  return `${head.drawn(screen)}${rows.drawn(screen)}${saved.drawn(screen)}`;
}

function settingsOverview(screen: Screen, data: ModelSettingsOverview): string {
  const heading = section(screen, "model settings", data.character ?? undefined);
  if (data.roles.length === 0) return `${heading}${empty(screen, "nothing resolves to a model yet")}`;
  const inherited = data.inherited_count > 0 ? note(screen, `${String(data.inherited_count)} more role(s) inherit and are tuned by nothing, not shown`) : "";
  return `${heading}${data.roles.map((role) => overviewRole(screen, role)).join("\n")}\n${inherited}${note(screen, "add a target flag to see or set just one of these")}`;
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
  const unshown = ignored > 0 ? note(screen, `${String(ignored)} saved setting(s) this model's sdk ignores, not shown`) : "";
  return `${heading}${table.drawn(screen)}\n${note(screen, "from: character beats global beats default")}${unshown}`;
}

export function modelSettings(screen: Screen, data: ModelSettingsResult): string {
  return "roles" in data ? settingsOverview(screen, data) : settingsDetail(screen, data);
}

export function modelSwitched(data: ModelSwitchResult): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target === "role") return `Model for ${roleLabel(data.role)} set to: ${model}\n${data.cleared.length > 0 ? `  cleared ${joinNames(data.cleared)}\n` : ""}`;
  const shadowed = data.target === "character" ? data.shadowed_by_thread : undefined;
  const thread = shadowed === undefined ? "" : `  this thread${shadowed === null ? "" : ` (${shadowed})`} has its own model, so it keeps using that\n`;
  return `Switched to model: ${model}\n${thread}`;
}

export function modelFavorited(data: ModelFavorite): string {
  const name = abbreviateModel(data.qualified_name);
  if (data.favorite) return data.changed ? `Favorited ${name}.\n` : `${name} is already a favorite.\n`;
  return data.changed ? `Unfavorited ${name}.\n` : `${name} was not a favorite.\n`;
}

export function modelReset(data: ModelResetResult): string {
  const model = abbreviateModel(data.active ?? "(none)");
  if (data.target !== "role") return `Model reset to: ${model}\n`;
  const role = roleLabel(data.role);
  if (data.roles.every((each) => each.model === data.active && each.source === data.source)) return `Cleared the model for ${role}; now ${model} (${data.source ?? "config default"})\n`;
  const each = data.roles.map((one) => `  ${one.role}: ${abbreviateModel(one.model ?? "(none)")} (${one.source ?? "config default"})\n`);
  return `Cleared the model for ${role}; each now uses its own default:\n${each.join("")}`;
}

export function settingChanged(data: ModelSettingChanged): string {
  const value = data.value === null || data.value === undefined ? "(cleared)" : typeof data.value === "string" ? data.value : JSON.stringify(data.value);
  const model = abbreviateModel(data.model);
  const task = data.background_task === undefined ? "" : `${roleLabel(data.background_task === "all" ? "background" : data.background_task)}, `;
  return `[${data.scope}] ${data.key} = ${value}  (${task}${model})\n${data.warning === undefined ? "" : `warning: ${data.warning}\n`}`;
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
  terminal.out(modelSwitched(await connection.operation("switch_model", { name, ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) }, terminal)));
}

async function info(invocation: Invocation): Promise<void> {
  const chosen = target(invocation);
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("model_info", { name: text(invocation, "name") ?? "", ...optional("background_task", chosen.background_task), ...optional("subagent", chosen.subagent) }, terminal);
  terminal.out(modelInfo(screenOf(terminal), data));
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
  terminal.out(modelFavorited(await connection.operation("favorite_model", { name: text(invocation, "name") ?? "", favorite: favored }, terminal)));
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const TARGET: readonly OptionSpec[] = [
  { long: "chat", help: "The chat model (the default)" },
  { long: "wake", help: "The model wakes run on", conflicts: ["chat", "background"] },
  { long: "background", value: "BACKGROUND", missing: "all", choices: ["all", "wake"], hidden: true, help: "The old spelling of --wake", conflicts: ["chat"] },
  { long: "subagent", value: "SUBAGENT", missing: "all", help: "Subagents: bare means all of them, `--subagent=<name>` one", conflicts: ["chat", "wake", "background"], completes: "subagents" },
];
const MODEL_NAME: ArgSpec = { name: "NAME", help: "Model name or provider:model_id", completes: "models" };

export const MODEL: CommandSpec = {
  name: "model",
  about: "List models, switch the one in use, or change its settings",
  options: [
    { long: "all", help: "Include hidden discovered models in the list" },
    { long: "favorites", short: "f", help: "List only favorited models", conflicts: ["all"] },
    JSON_OPTION,
    { long: "info", help: "Superseded by `shore model info`", hidden: true },
    { long: "reset", help: "Superseded by `shore model reset`", hidden: true },
  ],
  run: listModels,
  commands: [
    {
      name: "use",
      about: "Switch the model something runs on",
      more: "Bare, it sets the character's chat model, which threads without a model\nof their own use. With --thread (or SHORE_THREAD) it gives just that\nthread its own model. --wake and --subagent set the model those run on,\nin the config file, for every character.\n\n  shore model use opus\n  shore model use openrouter:glm-5 --wake",
      args: [MODEL_NAME],
      options: TARGET,
      run: use,
    },
    {
      name: "info",
      about: "Describe a model: its provider, SDK, limits, and where the choice comes from",
      more: "Bare, the chat model in use. With --wake or --subagent, the model that\nruns those.\n\n  shore model info --wake",
      args: [{ name: "NAME", help: "Model to describe; omit for the one in use", optional: true, completes: "models" }],
      options: TARGET,
      run: info,
    },
    {
      name: "setting",
      about: "Show or change a model's saved settings, such as temperature",
      more: "Bare, it lists every role with settings of its own. With a key and a\nvalue it saves that setting; --reset with a key clears it. --wake and\n--subagent change only those, not chat. With --thread (or SHORE_THREAD),\nreasoning_effort is saved for just that thread, and --reset clears it.\n\n  shore model setting temperature 0.8\n  shore model setting reasoning_effort low --wake\n\nKeys: temperature, top_p, reasoning_effort, reasoning_budget_tokens,\nmax_output_tokens, cache_ttl, cache_keepalive (time between cache\npings, or off), cache_keepalive_pings, sdk, reasoning_replay,\nmax_tool_rounds and supports_images, and for their providers\nopenrouter_routing, gemini_thinking_mode and zai_clear_reasoning.",
      args: [
        { name: "KEY", help: "Setting key (temperature, top_p, reasoning_effort, sdk, ...)", optional: true, completes: "setting-keys" },
        { name: "VALUE", help: "Value to save; true/false for booleans, off/none to stop reasoning", optional: true, completes: "setting-values" },
      ],
      options: [
        { long: "global", help: "Save it for every character, not just this one" },
        { long: "reset", help: "Clear the saved value for the named key" },
        ...TARGET,
        { long: "model", value: "MODEL", help: "Tune a named model without switching to it", conflicts: ["chat", "wake", "background", "subagent"], completes: "models" },
        JSON_OPTION,
      ],
      run: changeSetting,
    },
    {
      name: "fav",
      about: "Mark a model as a favorite, for every character, so it sorts to the top of every list",
      more: "A favorite stays listed even when discovery.ignore would hide it.",
      args: [MODEL_NAME],
      run: (invocation) => favorite(invocation, true),
    },
    {
      name: "unfav",
      about: "Drop a model's favorite mark",
      args: [{ ...MODEL_NAME, completes: "favorite-models" }],
      run: (invocation) => favorite(invocation, false),
    },
    {
      name: "reset",
      about: "Drop a model choice, so it goes back to the one it would otherwise use",
      more: "Bare, it clears the character's chat model, so chat.model or the first configured model is used. With --thread (or SHORE_THREAD) it clears that thread's own model, so the thread uses the character's. --wake clears the model wakes run on, and bare --subagent every subagent's.",
      options: TARGET,
      run: (invocation) => reset(invocation, target(invocation)),
    },
  ],
};
