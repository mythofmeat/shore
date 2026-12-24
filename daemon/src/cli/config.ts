import { resolveShoreDirs } from "../config/dirs.ts";
import type { ConfigCheckResult, ConfigReloadResult, ConfigResult, ConfigSchemaResult, ConfigSetResult, TextEntry, TextListing, TextOwner, ToolAccessResult } from "../protocol/operations.ts";
import { chosenAddress } from "./address.ts";
import { Connection } from "./connection.ts";
import { charCount, screenOf, textLines, type Screen } from "./drawing.ts";
import { DaemonError } from "./failure.ts";
import { connect } from "./session.ts";
import { flag, text, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { readActiveCharacter } from "./state.ts";
import { printJson } from "./terminal.ts";
import { tomlDocument, tomlFrom } from "./toml_text.ts";
import { empty, indentTo, keyLine, note, Rows, section, warning } from "./vocab.ts";

type Json = Record<string, unknown>;

const SECRET_KEYS = ["api_key", "apikey", "key", "token", "secret", "password", "authorization"];
const LONG_VALUE_LINES = 2;
const LONG_VALUE_CHARS = 160;
const HIDDEN = "secrets redacted · pass --json to view";
const OWNERS: Readonly<Record<TextOwner, string>> = { shore: "default", yours: "custom", off: "disabled", cli: "CLI" };

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function differs(value: unknown, fallback: unknown): boolean {
  return fallback === undefined || !Bun.deepEquals(fallback, value);
}

function isSecret(path: readonly string[], key: string): boolean {
  if (path.includes("headers")) return true;
  const lowered = key.toLowerCase();
  return SECRET_KEYS.some((secret) => lowered === secret || lowered.endsWith(`_${secret}`));
}

function redacted(value: unknown): string {
  return value === "" || value === null ? "(unset)" : "(set, redacted)";
}

function scalar(value: unknown): string {
  if (value === null) return "(none)";
  if (value === "") return "(empty)";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "(none)" : value.map(scalar).join(", ");
  return "(table)";
}

function longText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const lines = textLines(value).length;
  if (lines > LONG_VALUE_LINES) return `(${String(lines)} lines)`;
  const chars = charCount(value);
  return chars > LONG_VALUE_CHARS ? `(${String(chars)} chars)` : undefined;
}

function isScalar(value: unknown): boolean {
  return Array.isArray(value) ? !value.some(isRecord) : !isRecord(value);
}

function interesting(value: unknown, fallback: unknown, all: boolean): boolean {
  if (all) return true;
  return isRecord(value) ? Object.entries(value).some(([key, child]) => interesting(child, field(fallback, key), false)) : differs(value, fallback);
}

function tree(screen: Screen, map: Json, defaults: unknown, depth: number, all: boolean, path: readonly string[]): string {
  const rows = new Rows(depth);
  for (const [key, value] of Object.entries(map)) {
    if (!isScalar(value) || (!all && !differs(value, field(defaults, key)))) continue;
    const secret = isSecret(path, key);
    rows.add(key, secret ? redacted(value) : (longText(value) ?? scalar(value)), { tone: secret ? "muted" : "plain" });
  }
  let drawn = rows.drawn(screen);
  for (const [key, value] of Object.entries(map)) {
    if (isScalar(value) || !interesting(value, field(defaults, key), all)) continue;
    const below = [...path, key];
    drawn += keyLine(screen, depth, key);
    if (isRecord(value)) drawn += tree(screen, value, field(defaults, key), depth + 1, all, below);
    else if (Array.isArray(value)) drawn += value.map((item: unknown, at) => (isRecord(item) ? `${keyLine(screen, depth + 1, `[${String(at)}]`)}${tree(screen, item, undefined, depth + 2, all, below)}` : "")).join("");
  }
  return drawn;
}

function anySecret(map: Json, path: readonly string[]): boolean {
  return Object.entries(map).some(([key, value]) => (isScalar(value) ? isSecret(path, key) : isRecord(value) && anySecret(value, [...path, key])));
}

function leaf(screen: Screen, scoped: string | undefined, value: unknown): string {
  if (scoped === undefined) return empty(screen, "nothing configured");
  const segments = scoped.split(".");
  const name = segments.pop() ?? scoped;
  const secret = isSecret(segments, name);
  const rows = new Rows();
  rows.add(name, secret ? redacted(value) : scalar(value), { tone: secret ? "muted" : "plain" });
  return `${rows.drawn(screen)}${secret ? `\n${note(screen, HIDDEN)}` : ""}`;
}

function configSet(screen: Screen, data: ConfigSetResult): string {
  const secret = isSecret([], data.set.split(".").pop() ?? data.set);
  const shown = (value: unknown): string => (secret ? redacted(value) : scalar(value));
  const rows = new Rows();
  if (Bun.deepEquals(data.previous, data.value)) rows.add("unchanged", shown(data.value), { tone: "muted" });
  else {
    rows.add("previous", shown(data.previous), { tone: "muted" });
    rows.add("current", shown(data.value), { tone: "good" });
  }
  rows.add("file", data.file, { tone: "muted" });
  let drawn = `${section(screen, "config set", data.set)}${rows.drawn(screen)}`;
  const restart = data.restart_required;
  if (restart.length > 0) drawn += `\n${warning(screen, `${restart.join(", ")} ${restart.length === 1 ? "requires" : "require"} a daemon restart to take effect`)}`;
  if (data.masked_by_preference !== null) drawn += `\n${note(screen, `overridden by character preference (${data.masked_by_preference}); run \`shore model reset\` to use the default`)}`;
  return drawn;
}

export function configView(screen: Screen, data: ConfigResult, all: boolean): string {
  if ("set" in data) return configSet(screen, data);
  const scoped = data.key ?? undefined;
  const head = section(screen, "config", scoped);
  if (!isRecord(data.config)) return `${head}${leaf(screen, scoped, data.config)}`;
  let drawn = `${head}${tree(screen, data.config, data.defaults, 0, all, [])}`;
  if (anySecret(data.config, [])) drawn += `\n${note(screen, HIDDEN)}`;
  if (!all && scoped === undefined) drawn += note(screen, "showing non-default values · pass -a for all settings");
  return drawn;
}

function withoutDefaults(value: unknown, defaults: unknown): unknown {
  if (!isRecord(value)) return differs(value, defaults) ? value : undefined;
  const kept = Object.entries(value).flatMap(([key, child]) => {
    const fallback = field(defaults, key);
    const inner = withoutDefaults(child, fallback);
    return inner === undefined ? [] : [[key, inner]];
  });
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

export function configToml(data: ConfigResult, all: boolean): string {
  const payload = "config" in data ? data.config : data;
  const effective = all ? payload : (withoutDefaults(payload, field(data, "defaults")) ?? {});
  const key = field(data, "key");
  const document = tomlFrom(typeof key === "string" ? { [key]: effective } : effective);
  if (!isRecord(document)) throw new Error("config payload is not a TOML table");
  return tomlDocument(document);
}

export function configSchema(screen: Screen, data: ConfigSchemaResult, filter: string | undefined): string {
  const rows = new Rows();
  for (const entry of data.schema) {
    if (!entry.settable || (filter !== undefined && !entry.key.includes(filter))) continue;
    if (entry.restart_required) rows.add(entry.key, entry.type, { note: "restart required", tone: "warn" });
    else rows.add(entry.key, entry.type, { tone: "muted" });
  }
  const head = section(screen, "config keys", filter);
  if (rows.empty) return `${head}${empty(screen, "no matching keys")}`;
  return `${head}${rows.drawn(screen)}\n${note(screen, "Use `shore config get <key>` to read a value and `shore config set <key> <value>` to update it")}`;
}

export function configCheck(screen: Screen, data: ConfigCheckResult): string {
  const rows = new Rows();
  rows.add("config dir", data.config_dir);
  rows.add("data dir", data.data_dir);
  const models = data.chat_models > 0 ? `${String(data.chat_models)} configured` : data.providers > 0 ? `discovered from ${data.providers === 1 ? "1 provider" : `${String(data.providers)} providers`}` : "none";
  rows.add("models", models);
  const found = data.warnings.length === 0 ? note(screen, "no problems found") : data.warnings.map((problem) => warning(screen, problem)).join("");
  return `${section(screen, "config check")}${rows.drawn(screen)}\n${found}`;
}

export function toolAccess(screen: Screen, data: ToolAccessResult): string {
  let drawn = section(screen, "tools");
  if (data.tools.length === 0) drawn += empty(screen, "no tools registered");
  else {
    const rows = new Rows();
    for (const tool of data.tools) rows.add(tool.tool, "", { mark: tool.main ? "on" : "off", tone: tool.main ? "plain" : "muted" });
    drawn += rows.drawn(screen);
  }
  return data.warnings.length === 0 ? drawn : `${drawn}\n${data.warnings.map((problem) => warning(screen, problem)).join("")}`;
}

function whose(entry: TextEntry): string {
  const owner = OWNERS[entry.owner];
  if (!entry.changed) return owner;
  return entry.previous === null ? `${owner}, new` : `${owner}, changed`;
}

function block(screen: Screen, title: string, body: string): string {
  return `${keyLine(screen, 0, title)}${textLines(body).map((line) => `${indentTo(1)}${line}\n`).join("")}`;
}

function textRows(screen: Screen, entries: readonly TextEntry[], tone: "plain" | "warn"): string {
  const rows = new Rows();
  for (const entry of entries) rows.add(entry.name, whose(entry), { note: entry.place, tone });
  return rows.drawn(screen);
}

export function textList(screen: Screen, listing: TextListing): string {
  const changed = listing.texts.filter((entry) => entry.changed);
  if (changed.length === 0) return textRows(screen, listing.texts, "plain");
  return [
    section(screen, "updated by Shore"),
    textRows(screen, changed, "warn"),
    note(screen, "Run `shore config texts --seen` to acknowledge updates"),
    "\n",
    section(screen, "texts"),
    textRows(screen, listing.texts.filter((entry) => !entry.changed), "plain"),
  ].join("");
}

export function textDetail(screen: Screen, entry: TextEntry): string {
  const rows = new Rows();
  rows.add("location", entry.place);
  if (entry.file !== null) rows.add("file", entry.file);
  if (entry.error !== null) rows.add("error", entry.error);
  if (entry.required) rows.add("required", "yes (cannot be disabled)");
  for (const value of entry.values) rows.add(`{{${value.name}}}`, value.about);
  let drawn = `${section(screen, entry.name, whose(entry))}${rows.drawn(screen)}\n${block(screen, "active text", entry.wording ?? "(none)")}`;
  if (entry.wording !== entry.shipped) drawn += `\n${block(screen, "default text", entry.shipped)}`;
  if (entry.previous !== null) drawn += `\n${block(screen, "previous default", entry.previous)}`;
  return drawn;
}

export function textsShown(screen: Screen, listing: TextListing, asked: string | undefined): string {
  if (asked === undefined) return textList(screen, listing);
  const found = listing.texts.find((entry) => entry.name === asked);
  if (found === undefined) throw new Error(`text ${JSON.stringify(asked)} not found; run \`shore config texts\` to list available texts`);
  return textDetail(screen, found);
}

export function configReloaded(data: ConfigReloadResult): string {
  const changed = data.changed_prompt_files.join(", ");
  let shown = `Configuration reloaded from ${data.config_path}\n`;
  if (data.prompts_refreshed === true) shown += `Refreshed prompt files: ${changed} (next message will miss the prompt cache)\n`;
  else if (changed !== "") shown += `Modified prompt files not yet active: ${changed} (run \`shore config reload --yes\` to apply, or wait for next compaction)\n`;
  const restart = data.restart_required ?? [];
  if (restart.length > 0) shown += `Restart required for: ${restart.join(", ")}\n`;
  return shown;
}

function shownConfig(invocation: Invocation, data: ConfigResult): void {
  const { terminal } = invocation;
  const all = flag(invocation, "all");
  if (flag(invocation, "toml")) terminal.out(configToml(data, all));
  else if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(configView(screenOf(terminal), data, all));
}

async function configPath(invocation: Invocation): Promise<void> {
  const { terminal, leading } = invocation;
  const local = resolveShoreDirs(terminal.env).config;
  let connection: Connection;
  try {
    ({ connection } = await Connection.open(chosenAddress(leading.addr, terminal), terminal, leading.character ?? readActiveCharacter(terminal.env)));
  } catch (error) {
    if (!(error instanceof DaemonError) || !["connect", "timeout", "unauthorized"].includes(error.kind)) throw error;
    terminal.err(`${error.kind === "unauthorized" ? "Not signed in to daemon" : "Daemon unreachable"}; showing local config directory\n`);
    terminal.out(`${local}\n`);
    return;
  }
  const reported = field(await connection.data("status", {}, terminal), "config_dir");
  terminal.out(`${typeof reported === "string" ? reported : local}\n`);
}

async function configCheckCommand(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("config_check", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(configCheck(screenOf(terminal), data));
}

async function showConfig(invocation: Invocation): Promise<void> {
  const { connection } = await connect(invocation);
  shownConfig(invocation, await connection.operation("config", {}, invocation.terminal));
}

async function readSetting(invocation: Invocation, value: string | undefined): Promise<void> {
  const { connection } = await connect(invocation);
  shownConfig(invocation, await connection.operation("config", { key: text(invocation, "key") ?? "", ...(value === undefined ? {} : { value }) }, invocation.terminal));
}

async function listKeys(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("config_schema", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(configSchema(screenOf(terminal), data, text(invocation, "filter")));
}

async function refreshing(invocation: Invocation, changed: readonly string[]): Promise<boolean> {
  const { terminal } = invocation;
  if (changed.length === 0) return false;
  if (flag(invocation, "yes")) return true;
  if (!terminal.inIsTerminal) {
    terminal.err(`Modified prompt files not yet applied: ${changed.join(", ")}; pass --yes to apply\n`);
    return false;
  }
  terminal.err(["The following prompt files were modified since last loaded:", ...changed.map((file) => `  ${file}`), "Applying them now will invalidate the prompt cache for the next message.", "Apply now? [y/N]", ""].join("\n"));
  return ["y", "yes"].includes((await terminal.readLine()).trim().toLowerCase());
}

async function reload(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const checked = await connection.operation("config_reload", {}, terminal);
  const refresh = await refreshing(invocation, checked.changed_prompt_files);
  const data = await connection.operation("config_reload", { apply: true, refresh_prompts: refresh }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(configReloaded(data));
}

async function listTools(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("tools", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(toolAccess(screenOf(terminal), data));
}

async function texts(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation(flag(invocation, "seen") ? "texts_seen" : "texts", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(textsShown(screenOf(terminal), data, text(invocation, "name")));
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const TOML_HELP = "Output as TOML";
const ALL_OPTION: OptionSpec = { long: "all", short: "a", help: "Include keys with default values" };

export const CONFIG: CommandSpec = {
  name: "config",
  about: "View or modify configuration",
  more: "Without a subcommand, displays settings that differ from defaults.",
  exclusive: true,
  options: [
    JSON_OPTION,
    { long: "toml", help: TOML_HELP, conflicts: ["json"] },
    ALL_OPTION,
  ],
  run: showConfig,
  commands: [
    {
      name: "get",
      about: "Show a setting or configuration section",
      examples: ["shore config get chat.model", "shore config get compaction"],
      args: [{ name: "KEY", help: "Dotted config key, e.g. wakes.enabled or daemon.web.bind_addr", completes: "config-sections" }],
      options: [JSON_OPTION, { long: "toml", help: TOML_HELP, conflicts: ["json"] }, ALL_OPTION],
      run: (invocation) => readSetting(invocation, undefined),
    },
    {
      name: "set",
      about: "Update a setting in config.toml and apply it",
      more: "Values are type-checked. Keys under [daemon] and [notifications] require a daemon restart.",
      examples: ["shore config set chat.model anthropic:claude-opus-4-5", "shore config set compaction.keep_recent_turns 4", "shore config set tools.enabled bash,search"],
      args: [
        { name: "KEY", help: "Dotted config key, e.g. wakes.enabled or compaction.keep_recent_turns", completes: "config-keys" },
        { name: "VALUE", help: "New value (use commas for lists)", completes: "config-values" },
      ],
      options: [JSON_OPTION],
      run: (invocation) => readSetting(invocation, text(invocation, "value") ?? ""),
    },
    {
      name: "keys",
      about: "List all settable keys and their types",
      args: [{ name: "FILTER", help: "Filter keys by substring", optional: true, completes: "config-sections" }],
      options: [JSON_OPTION],
      run: listKeys,
    },
    {
      name: "check",
      about: "Validate configuration and report warnings",
      options: [JSON_OPTION],
      run: configCheckCommand,
    },
    {
      name: "path",
      about: "Print the configuration directory path",
      run: configPath,
    },
    {
      name: "reload",
      about: "Reload configuration files",
      more: "Prompts before applying modified prompt files, since refreshing them invalidates the prompt cache.",
      options: [{ long: "yes", short: "y", help: "Apply modified prompt files without prompting" }, JSON_OPTION],
      run: reload,
    },
    {
      name: "tools",
      about: "Show enabled tools",
      more: "Also warns about unknown tool names in config.",
      options: [JSON_OPTION],
      run: listTools,
    },
    {
      name: "texts",
      about: "List or inspect built-in prompt texts",
      more: "Lists each text name, source (default, custom, disabled), and location. Pass a name to inspect its active text, template variables, and default wording. Updated defaults remain flagged until acknowledged with --seen. Override a text by pointing its name to a file under [texts] in config.toml.",
      args: [{ name: "NAME", help: "Text name to inspect", optional: true, completes: "texts" }],
      options: [{ long: "seen", help: "Mark updated default texts as seen" }, JSON_OPTION],
      run: texts,
    },
  ],
};
