import bash from "./completions/bash.txt" with { type: "text" };
import fish from "./completions/fish.txt" with { type: "text" };
import zsh from "./completions/zsh.txt" with { type: "text" };

import { chosenAddress } from "./address.ts";
import { Connection, type Fetch } from "./connection.ts";
import type { OperationInput } from "../operations/types.ts";
import type { BackgroundModelTarget, CallLogResult, GroupedUsageRow, RunToolResult, ToolAccessResult, ConfigSchemaResult, ConversationPage, ModelSettingsResult, ProviderListing, ProviderPresetListing } from "../protocol/operations.ts";
import { textLines } from "./drawing.ts";
import { field, isRecord, listed } from "./fields.ts";
import { modelsByProvider } from "./models.ts";
import { leafOf, optional, optionsIn, subcommand, targeted, type ArgSpec, type CommandSpec, type Completes, type OptionSpec, type Path } from "./spec.ts";
import { readActiveCharacter, readActiveThread } from "./state.ts";
import { turns } from "./transcript.ts";
import type { Terminal } from "./terminal.ts";

export const SHELLS = ["bash", "fish", "zsh"] as const;
export type Shell = (typeof SHELLS)[number];

const SCRIPTS: Readonly<Record<Shell, string>> = { bash, fish, zsh };
const LOOKUP_DEADLINE_MS = 4000;
const RECENT_MESSAGES = 20;
const RECENT_CALLS = 20;
const RECENT_RUNS = 10;
const SNIPPET_CHARS = 48;

export function registration(shell: Shell): string {
  return SCRIPTS[shell];
}

export interface Candidate {
  readonly value: string;
  readonly help?: string | undefined;
}

interface Line {
  readonly path: [CommandSpec, ...CommandSpec[]];
  readonly given: Map<string, string>;
  readonly gathered: Map<string, string[]>;
  pending: OptionSpec | undefined;
  position: number;
}

function walk(root: CommandSpec, words: readonly string[]): Line {
  const line: Line = { path: [root], given: new Map(), gathered: new Map(), pending: undefined, position: 0 };
  const option = (matches: (candidate: OptionSpec) => boolean): OptionSpec | undefined => optionsIn(line.path).find(matches);
  let rest = false;
  for (const word of words) {
    const leaf = leafOf(line.path);
    if (line.pending !== undefined) {
      line.given.set(line.pending.long, word);
      line.pending = undefined;
    } else if (rest || !word.startsWith("-") || word === "-") {
      const first = !rest && line.position === 0;
      const named = first ? subcommand(leaf, word) : undefined;
      const target = first ? leaf.target : undefined;
      const arg = leaf.args?.[line.position];
      if (named !== undefined) line.path.push(named);
      else if (target !== undefined) {
        line.given.set(`<${target.arg.name}>`, word);
        line.path.push(targeted(target, word));
      } else {
        if (arg !== undefined) line.given.set(`<${arg.name}>`, word);
        if (arg?.many === true) line.gathered.set(`<${arg.name}>`, [...(line.gathered.get(`<${arg.name}>`) ?? []), word]);
        else line.position += 1;
      }
    } else if (word === "--") rest = true;
    else {
      const long = word.startsWith("--");
      const [name = "", value] = long ? word.slice(2).split(/=(.*)/s) : [word.charAt(1), word.slice(2) || undefined];
      const found = option((candidate) => (long ? candidate.long : candidate.short) === name);
      if (found === undefined) continue;
      const given = value ?? (found.value === undefined ? "" : found.missing);
      if (given === undefined) line.pending = found;
      else line.given.set(found.long, given);
    }
  }
  return line;
}

export type Lookup = (completes: Completes, line: { readonly given: ReadonlyMap<string, string>; readonly gathered?: ReadonlyMap<string, readonly string[]> }) => Promise<readonly Candidate[]>;

async function values(source: { readonly choices?: readonly string[]; readonly suggests?: readonly string[]; readonly completes?: Completes }, line: Line, lookup: Lookup): Promise<readonly Candidate[]> {
  if (source.choices !== undefined) return source.choices.map((value) => ({ value }));
  const suggested = (source.suggests ?? []).map((value) => ({ value }));
  return source.completes === undefined ? suggested : [...suggested, ...(await lookup(source.completes, line))];
}

async function spelledOut(option: OptionSpec, current: string, line: Line, lookup: Lookup): Promise<readonly Candidate[]> {
  const prefix = `--${option.long}=`;
  if (option.missing === undefined || !current.startsWith("-") || !(prefix.startsWith(current) || current.startsWith(prefix))) return [];
  return (await values(option, line, lookup)).map((candidate) => ({ value: `${prefix}${candidate.value}`, help: candidate.help }));
}

async function flags(options: readonly OptionSpec[], current: string, line: Line, lookup: Lookup): Promise<readonly Candidate[]> {
  const shown = options.filter((option) => option.hidden !== true);
  const long = current.startsWith("--") || current === "";
  const forms = await Promise.all(shown.map(async (option) => [
    { value: long || option.short === undefined ? `--${option.long}` : `-${option.short}`, help: option.help },
    ...(await spelledOut(option, current, line, lookup)),
  ]));
  return forms.flat();
}

function offeredOptions(path: Path): OptionSpec[] {
  return optionsIn(path).filter((option) => path.length === 1 || option.global !== true);
}

export async function candidates(root: CommandSpec, words: readonly string[], current: string, lookup: Lookup): Promise<Candidate[]> {
  const line = walk(root, words);
  const leaf = leafOf(line.path);
  let offered: readonly Candidate[];
  if (line.pending !== undefined) offered = await values(line.pending, line, lookup);
  else if (current.startsWith("-")) offered = await flags(offeredOptions(line.path), current, line, lookup);
  else {
    const commands = line.position === 0 ? (leaf.commands ?? []).filter((command) => command.hidden !== true).map((command) => ({ value: command.name, help: command.about })) : [];
    const named = line.position === 0 ? leaf.target?.arg : undefined;
    const arg: ArgSpec | undefined = leaf.args?.[line.position];
    const offers = [...commands, ...(named === undefined ? [] : await values(named, line, lookup)), ...(arg === undefined ? [] : await values(arg, line, lookup))];
    offered = offers.length > 0 ? offers : await flags(offeredOptions(line.path), current, line, lookup);
  }
  return offered.filter((candidate) => candidate.value.startsWith(current));
}

export function shellOutput(shell: Shell, offered: readonly Candidate[], separator: string): string {
  if (shell === "fish") return offered.map((candidate) => `${candidate.value}${candidate.help === undefined ? "" : `\t${candidate.help}`}\n`).join("");
  if (shell === "bash") return offered.map((candidate) => candidate.value).join(separator);
  return offered.map((candidate) => `${candidate.value.replaceAll("\\", "\\\\").replaceAll(":", "\\:")}${candidate.help === undefined ? "" : `:${candidate.help}`}`).join(separator);
}

export function daemonLookup(terminal: Terminal, fetcher: Fetch = fetch): Lookup {
  const bounded: Fetch = (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(LOOKUP_DEADLINE_MS) });
  let opened: Promise<{ connection: Connection; characters: Candidate[] }> | undefined;
  const open = (given: ReadonlyMap<string, string>): Promise<{ connection: Connection; characters: Candidate[] }> => {
    const named = (option: string, variable: string): string | undefined => given.get(option) ?? (terminal.env[variable] === "" ? undefined : terminal.env[variable]);
    const character = named("character", "SHORE_CHARACTER") ?? readActiveCharacter(terminal.env);
    const thread = named("thread", "SHORE_THREAD") ?? (character === undefined ? undefined : readActiveThread(terminal.env, character));
    opened ??= Connection.open(chosenAddress(named("addr", "SHORE_ADDR"), terminal), terminal, character, thread, bounded)
      .then(({ connection, hello }) => ({ connection, characters: hello.characters.map((served) => ({ value: served.name })) }));
    return opened;
  };
  return async (completes, line) => {
    try {
      const { connection, characters } = await open(line.given);
      if (completes === "characters") return characters;
      if (completes === "messages") return recentMessages(await connection.operation("log", { count: RECENT_MESSAGES }, terminal));
      if (completes === "like-tags" || completes === "dislike-tags") {
        const listing = await connection.operation("marks", { refs: [] }, terminal);
        return (completes === "like-tags" ? listing.like_tags : listing.dislike_tags).map((value) => ({ value }));
      }
      if (completes === "segments") {
        const listing = await connection.operation("segments", {}, terminal);
        return "segments" in listing ? listing.segments.toSorted((a, b) => b.index - a.index).map((segment) => ({ value: String(segment.index), help: segment.label ?? turns(segment.turn_count) })) : [];
      }
      if (completes === "models" || completes === "favorite-models") {
        const models = modelsByProvider(await connection.operation("list_models", {}, terminal));
        return models.filter((model) => completes === "models" || model.favorite).map((model) => ({ value: model.name, help: model.provider }));
      }
      if (completes === "setting-keys" || completes === "setting-values") return settingCandidates(completes, await connection.operation("model_settings", settingsTarget(line.given), terminal), line.given);
      if (completes === "subagents") return (await connection.operation("tools", {}, terminal)).subagents.map((subagent) => ({ value: subagent.name }));
      if (completes === "providers" || completes === "credentials") return providerCandidates(completes, await connection.operation("list_providers", {}, terminal), line.given);
      if (completes === "provider-presets" || completes === "sdks" || (completes === "provider-setting-values" && settingKey(line.given) === "sdk")) return presetCandidates(completes, await connection.operation("provider_presets", {}, terminal));
      if (completes === "provider-settings" || completes === "provider-setting-values") return providerSettingCandidates(completes, await connection.operation("config_schema", {}, terminal), line.given);
      if (completes === "config-sections" || completes === "config-keys" || completes === "config-values") return configCandidates(completes, await connection.operation("config_schema", {}, terminal), line.given);
      if (completes === "texts") return (await connection.operation("texts", {}, terminal)).texts.map((entry) => ({ value: entry.name, help: entry.place }));
      if (completes === "sections") return (await connection.operation("status", {}, terminal)).sections.map((value) => ({ value }));
      if (completes === "statuses") return (await connection.operation("presence", {}, terminal)).history.map((value) => ({ value }));
      if (completes === "statuses-on") return (await connection.operation("presence", {}, terminal)).statuses.map((status) => ({ value: status.status }));
      if (completes === "usage-providers" || completes === "usage-api-keys" || completes === "usage-models" || completes === "call-types") return await usageCandidates(connection, terminal, completes);
      if (completes === "tools") return toolCandidates(await connection.operation("tools", {}, terminal));
      if (completes === "tool-arguments") {
        const tool = line.given.get("<NAME>");
        return tool === undefined ? [] : toolArguments(await connection.operation("run_tool", { tool, describe: true }, terminal), line.gathered?.get("<ARGS>") ?? []);
      }
      if (completes === "calls") return callCandidates(await connection.operation("call_log", { count: RECENT_CALLS }, terminal));
      if (completes === "subagent-runs") return (await connection.operation("subagent_trace", { count: RECENT_RUNS }, terminal)).entries.map((run) => ({ value: run.parent_tool_use_id, help: `${run.subagent} · ${run.ts}` }));
      if (completes === "workspace-files") return (await connection.operation("workspace_files", {}, terminal)).files.map((value) => ({ value }));
      const listing = await connection.operation("list_threads", {}, terminal);
      if (completes === "folders") return (listing.folders ?? []).map((folder) => ({ value: folder.name }));
      return listing.threads.map((thread) => ({ value: thread.id, help: thread.label ?? undefined }));
    } catch {
      return [];
    }
  };
}

function toolCandidates(access: ToolAccessResult): Candidate[] {
  const names = [...access.tools.map((tool) => tool.tool), ...access.mcp, ...access.subagents.map((subagent) => `ask_${subagent.name}`)];
  return [...new Set(names)].toSorted().map((value) => ({ value }));
}

function toolArguments(described: RunToolResult, used: readonly string[]): Candidate[] {
  return "mode" in described ? schemaArguments(described.input_schema, used) : [];
}

function schemaArguments(schema: Readonly<Record<string, unknown>>, used: readonly string[]): Candidate[] {
  const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"] : []);
  const taken = new Set(used.map((pair) => pair.split("=")[0]));
  const names = Object.keys(properties).toSorted((left, right) => Number(required.has(right)) - Number(required.has(left)));
  return names.filter((name) => !taken.has(name)).flatMap((name) => {
    const property = properties[name];
    const description = field(property, "description");
    const help = typeof description === "string" ? description.split("\n")[0] : undefined;
    const choices = listed(property, "enum").filter((choice) => typeof choice === "string");
    const spelled = choices.length > 0 ? choices : field(property, "type") === "boolean" ? ["true", "false"] : [""];
    return spelled.map((value) => ({ value: `${name}=${value}`, help }));
  });
}

function callCandidates(listing: CallLogResult): Candidate[] {
  return "entries" in listing ? listing.entries.map((call) => ({ value: String(call.id), help: [call.call_type, call.model, call.ts].filter((part) => part !== null).join(" · ") })) : [];
}

const USAGE_GROUPS = { "usage-providers": "provider", "usage-api-keys": "api_key", "usage-models": "model", "call-types": "call_type" } as const;

async function usageCandidates(connection: Connection, terminal: Terminal, completes: keyof typeof USAGE_GROUPS): Promise<Candidate[]> {
  const report = await connection.operation("usage", { last: "all", group_by: USAGE_GROUPS[completes] }, terminal);
  return report.mode === "summary_by" ? usageGroups(report.summary, completes === "usage-api-keys" || completes === "usage-models") : [];
}

function usageGroups(rows: readonly GroupedUsageRow[], underProvider: boolean): Candidate[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const space = row.group.indexOf(" ");
    const candidate = underProvider && space !== -1 ? { value: row.group.slice(space + 1), help: row.group.slice(0, space) } : { value: row.group };
    if (seen.has(candidate.value)) return [];
    seen.add(candidate.value);
    return [candidate];
  });
}

function settingsTarget(given: ReadonlyMap<string, string>): OperationInput<"model_settings"> {
  const background = given.get("background");
  const wakes: BackgroundModelTarget | undefined = given.has("wake") ? "wake" : background === "all" || background === "wake" ? background : undefined;
  return { ...optional("name", given.get("model")), ...optional("background_task", wakes), ...optional("subagent", given.get("subagent")) };
}

function settingCandidates(completes: "setting-keys" | "setting-values", settings: ModelSettingsResult, given: ReadonlyMap<string, string>): Candidate[] {
  if (!("setting_schema" in settings)) return [];
  const usable = settings.setting_schema.filter((entry) => entry.applicability === "always" || entry.applicability === "honored");
  if (completes === "setting-values") return (usable.find((entry) => entry.key === given.get("<KEY>"))?.suggestions ?? []).map((value) => ({ value }));
  return usable.map((entry) => {
    const current = settings.effective_sampler[entry.key];
    return { value: entry.key, help: current === undefined || current === null ? "unset" : typeof current === "string" ? current : JSON.stringify(current) };
  });
}

function providerCandidates(completes: "providers" | "credentials", listing: ProviderListing, given: ReadonlyMap<string, string>): Candidate[] {
  if (completes === "providers") return listing.providers.map((provider) => ({ value: provider.name, help: provider.sdk }));
  const named = given.get("<NAME>")?.toLowerCase();
  const provider = listing.providers.find((candidate) => candidate.name.toLowerCase() === named);
  return (provider?.credentials ?? []).map((credential) => ({ value: credential.name, help: `${credential.kind} · ${credential.standing}` }));
}

function presetCandidates(completes: Completes, listing: ProviderPresetListing): Candidate[] {
  if (completes === "provider-presets") return listing.presets.filter((preset) => !preset.configured).map((preset) => ({ value: preset.name, help: preset.sdk }));
  return listing.sdks.map((value) => ({ value }));
}

function settingKey(given: ReadonlyMap<string, string>): string {
  return (given.get("<SETTING>") ?? "").trim().replaceAll("-", "_");
}

export function configValues(schema: ConfigSchemaResult, key: string): readonly string[] {
  const entry = schema.schema.find((candidate) => candidate.key === key);
  if (entry === undefined) return [];
  const sourced = entry.source === undefined || entry.source === null ? [] : schema.sources[entry.source];
  return sourced.length > 0 ? sourced : entry.values;
}

function configCandidates(completes: "config-sections" | "config-keys" | "config-values", schema: ConfigSchemaResult, given: ReadonlyMap<string, string>): Candidate[] {
  if (completes === "config-values") return configValues(schema, given.get("<KEY>") ?? "").map((value) => ({ value }));
  return schema.schema
    .filter((entry) => !entry.key.includes("<") && (completes === "config-sections" || entry.settable))
    .map((entry) => ({ value: entry.key, help: entry.restart_required ? `${entry.type}; daemon restart required` : entry.type }));
}

function providerSettingCandidates(completes: "provider-settings" | "provider-setting-values", schema: ConfigSchemaResult, given: ReadonlyMap<string, string>): Candidate[] {
  const provider = given.get("<NAME>") ?? "";
  if (completes === "provider-settings") {
    const under = (prefix: string): Candidate[] => schema.schema
      .filter((entry) => entry.settable && entry.key.startsWith(prefix) && !entry.key.slice(prefix.length).includes("."))
      .map((entry) => ({ value: entry.key.slice(prefix.length).replaceAll("_", "-"), help: entry.type }));
    const named = under(`providers.${provider}.`);
    return named.length > 0 ? named : under("providers.<name>.");
  }
  const key = settingKey(given);
  const named = configValues(schema, `providers.${provider}.${key}`);
  return (named.length > 0 ? named : configValues(schema, `providers.<name>.${key}`)).map((value) => ({ value }));
}

type Listed = ConversationPage["messages"][number];

function snippet(message: Listed): string {
  const first = message.content_blocks.find((block) => block.type === "text");
  const line = textLines(first?.type === "text" ? first.text : message.content)[0] ?? "";
  return Array.from(line).slice(0, SNIPPET_CHARS).join("");
}

export function recentMessages(page: ConversationPage): Candidate[] {
  return page.messages.toReversed().slice(0, RECENT_MESSAGES).map((message) => ({ value: message.msg_id, help: `${message.role} ${snippet(message)}` }));
}

export function wordsAtCursor(argv: readonly string[], index: string | undefined): { words: string[]; current: string } {
  const escape = argv.indexOf("--");
  const words = escape === -1 ? [] : argv.slice(escape + 2);
  const given = /^\d+$/.test(index ?? "") ? Number(index) : 0;
  const cursor = given > 0 ? given - 1 : words.length - 1;
  return { words: words.slice(0, cursor), current: words[cursor] ?? "" };
}
