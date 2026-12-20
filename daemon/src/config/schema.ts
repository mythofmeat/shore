import {
  appConfigShape,
  type ConfigTypeInfo,
  type ConfigValueSource,
  typeWords,
} from "./app.ts";
import { required } from "../util/required.ts";
import { requiresRestart } from "./restart.ts";
import { configPathText } from "./failure.ts";
import { formatConfigPath, isConfigTable, MODEL_FIELDS, parseConfigPath } from "./surface.ts";
import { GEMINI_THINKING_MODES } from "../llm/types.ts";
import { compareByCodePoint } from "../util/sort.ts";

import { isSecretConfigPath } from "./serialize.ts";
import type { ConfigSchemaEntry } from "../protocol/operations.ts";
import { TEXT_SPECS } from "../texts/registry.ts";

export type SchemaEntry = ConfigSchemaEntry & {
  description?: string;
  scope?: string;
  units?: string;
};

const DURATION_EXAMPLES = ["0s", "30s", "5m", "1h", "12h", "7d"] as const;
const BOOLEANS = ["true", "false"] as const;

function candidates(info: ConfigTypeInfo): readonly string[] {
  switch (info.kind) {
    case "boolean":
      return BOOLEANS;
    case "enum":
      return info.variants ?? [];
    case "duration":
      return DURATION_EXAMPLES;
    case "list":
      return info.item === undefined ? [] : candidates(info.item);
    default:
      return [];
  }
}

function scalar(info: ConfigTypeInfo): boolean {
  switch (info.kind) {
    case "boolean":
    case "string":
    case "integer":
    case "float":
    case "duration":
    case "enum":
      return true;
    default:
      return false;
  }
}

function settable(info: ConfigTypeInfo): boolean {
  if (scalar(info)) return true;
  return info.kind === "list" && info.item !== undefined && scalar(info.item);
}

function sourceOf(info: ConfigTypeInfo): ConfigValueSource | undefined {
  if (info.source !== undefined) return info.source;
  return info.kind === "list" ? info.item?.source : undefined;
}

function entry(key: string, info: ConfigTypeInfo): SchemaEntry {
  const width = info.kind === "list" ? info.item?.width : info.width;
  const source = sourceOf(info);
  return {
    key,
    kind: info.kind,
    ...(info.item === undefined ? {} : { item_kind: info.item.kind }),
    ...(width === undefined ? {} : { width }),
    type: typeWords(info),
    settable: settable(info),
    optional: info.optional === true,
    restart_required: requiresRestart(key),
    secret: isSecretConfigPath(key.split(".")),
    values: [...candidates(info)],
    ...(source === undefined ? {} : { source }),
    ...(info.keySource === undefined ? {} : { key_source: info.keySource }),
  };
}

export interface LiveInstances {
  instancesAt(key: string): readonly string[];
}

function walk(prefix: string, info: ConfigTypeInfo, live: LiveInstances, out: SchemaEntry[]): void {
  const key = prefix;
  out.push(entry(key, info));

  if (info.kind === "table") {
    const shape = info.table?.();
    const fields = shape?.fields ?? {};
    for (const [field, child] of Object.entries(fields)) {
      walk(`${key}.${field}`, child, live, out);
    }
    if (shape?.others === undefined) return;
    for (const instance of new Set(["<name>", ...live.instancesAt(key).filter((name) => !(name in fields))])) {
      walk(`${key}.${formatConfigPath([instance])}`, shape.others.item, live, out);
    }
  }

  if (info.kind === "map" && info.item !== undefined) {
    for (const instance of new Set(["<name>", ...live.instancesAt(key)])) {
      walk(`${key}.${formatConfigPath([instance])}`, info.item, live, out);
    }
  }
  if (info.kind === "list" && info.item?.kind === "table") walk(`${key}."<index>"`, info.item, live, out);
}

export function configSchema(live: LiveInstances): SchemaEntry[] {
  const shape = appConfigShape();
  const internal: SchemaEntry[] = [];
  for (const [field, info] of Object.entries(shape.fields)) {
    walk(field, info, live, internal);
  }
  const out: SchemaEntry[] = [];
  for (const old of internal) {
    if (old.kind === "table" || old.kind === "map") continue;
    const path = parseConfigPath(old.key);
    const key = formatConfigPath(path);
    out.push({ ...old, key, secret: isSecretConfigPath(path), settable: old.settable && !path.includes("<index>"), description: describeOption(path), scope: "global or character", ...(unitsOf(path) === undefined ? {} : { units: unitsOf(path) as string }) });
  }
  const add = (path: string[], info: ConfigTypeInfo): void => {
    const key = formatConfigPath(path);
    const row = entry(key, info);
    out.push({ ...row, description: describeOption(path), scope: "global or character", settable: row.settable && !path.includes("<index>") });
  };
  for (const name of new Set(["<name>", ...live.instancesAt("providers")])) {
    const prefix = ["providers", name];
    for (const field of ["enabled", "subscription", "discover", "no_auth"]) add([...prefix, field], { kind: "boolean" });
    for (const field of ["sdk", "base_url", "api_key_env", "pin"]) add([...prefix, field], { kind: "string", optional: true });
    add([...prefix, "ignore_models"], { kind: "list", item: { kind: "string" } });
    add([...prefix, "keys"], { kind: "list", item: { kind: "table" } });
    add([...prefix, "keys", "<index>", "name"], { kind: "string" });
    add([...prefix, "keys", "<index>", "api_key_env"], { kind: "string", optional: true });
    for (const field of ["enabled", "warn_on_fallback"]) add([...prefix, "keys", "<index>", field], { kind: "boolean" });
    add([...prefix, "keys", "<index>", "spend_limit_usd"], { kind: "float", optional: true });
    add([...prefix, "keys", "<index>", "spend_period"], { kind: "enum", variants: ["hour", "day", "week", "month"], optional: true });
    add([...prefix, "keys", "<index>", "dir"], { kind: "string", optional: true });
    for (const field of ["session_limit", "weekly_limit"]) add([...prefix, "keys", "<index>", field], { kind: "float", optional: true });
    for (const field of MODEL_FIELDS) add([...prefix, field], modelInfo(field));
  }
  for (const identity of new Set(["<provider:model_id>", ...live.instancesAt("chat").filter((name) => name.includes(":"))])) {
    for (const field of [...MODEL_FIELDS, "sdk"]) add(["chat", identity, field], modelInfo(field));
  }
  const parents = new Set(out.flatMap((row) => parseConfigPath(row.key).slice(0, -1).map((_, at, path) => formatConfigPath(path.slice(0, at + 1)))));
  for (const key of parents) if (!out.some((row) => row.key === key)) out.push(entry(key, { kind: "table", ...(key === "tools" ? { keySource: "tools" } : {}) }));
  return out.sort((a, b) => compareByCodePoint(a.key, b.key));
}

function modelInfo(field: string): ConfigTypeInfo {
  if (field === "gemini_thinking_mode") return { kind: "enum", variants: GEMINI_THINKING_MODES, optional: true };
  if (field === "reasoning_replay") return { kind: "enum", variants: ["all", "none"], optional: true };
  if (field === "supports_images" || field === "zai_clear_reasoning") return { kind: "boolean", optional: true };
  if (field === "temperature" || field === "top_p") return { kind: "float", optional: true };
  if (["max_context_tokens", "max_output_tokens", "reasoning_budget_tokens", "max_tool_rounds"].includes(field)) return { kind: "integer", width: "u32", optional: true };
  if (field === "openrouter_routing") return { kind: "table", optional: true };
  if (field === "cache_ttl") return { kind: "duration", optional: true };
  return { kind: "string", optional: true };
}

const PLAN_LIMIT_DESCRIPTIONS: Record<string, string> = {
  warn_fractions: "Claude or agy plan usage fractions that trigger warnings (e.g. 0.8 = 80%). On agy, each model family has separate windows.",
  limit_fraction: "Claude or agy plan usage fraction at which limit_action triggers (1.0 = 100%).",
  limit_action: "Action when limit_fraction is reached: warn, block, pause_background, or pause_wakes. On agy, applies per model family.",
};

const WAKE_DESCRIPTIONS: Record<string, string> = {
  enabled: "Enable character reminders set via `shore self reminder add` (one-shot or recurring). Reminders with a `--check` command run the check first without calling the model and wake only on output, or on failure for one-shot reminders. One-shot reminders are kept until a wake succeeds, retried in the same thread after 1m and then at doubling intervals up to 1h. Disabled by default.",
  check_time_limit: "Maximum runtime for a reminder check command or pinned project command before termination. Defaults to 60s.",
  time_limit: "Maximum runtime for a wake turn before termination. Defaults to 30m.",
};

const IMAGE_DESCRIPTIONS: Record<string, string> = {
  max_tokens: "Maximum token cost per image (Claude bills 1 token per 28×28 patch). 1,600 fits a 4:3 photo at ~1270×952 (1,564 tokens); 0 disables the token cap and uses only max_edge and the model limit.",
  max_edge: "Maximum image dimension in pixels. On Claude 4.7+, a 4:3 photo costs 1,036 tokens at 1024px, 1,610 at 1280px, 2,352 at 1568px, and 3,888 at 2000px (earlier models cap at 1,568 tokens).",
  format: "keep leaves images within limits untouched and re-encodes others as PNG then WebP; jpeg, webp, and png always convert (jpeg falls back to WebP for transparent images). Affects byte size, not tokens.",
  quality: "JPEG and WebP quality (1-100). Lowered in steps of 10 down to 50 to meet max_bytes before downscaling. Affects byte size, not tokens.",
  png_compression: "PNG zlib compression level (0-9; 9 is smallest and slowest). Affects byte size, not tokens.",
  png_palette: "Quantize re-encoded PNGs to a 256-color palette (effective for screenshots). Affects byte size, not tokens.",
  max_bytes: "Maximum encoded size per image in bytes; enforced by lowering quality first, then downscaling.",
  tell_model: "Include a note with original/resized dimensions, format, and token cost when a workspace image is resized.",
  allow_original: "Allow the model to pass `original: true` to `read` to view an image at full model-supported resolution.",
};

const IMAGE_SECTIONS: Record<string, string> = {
  read: "workspace images read by the model (including Markdown embeds)",
  upload: "user-uploaded images",
  mcp: "images in MCP tool results",
};

function describeImageOption(path: readonly string[]): string | undefined {
  const leaf = path.at(-1) ?? "";
  const description = IMAGE_DESCRIPTIONS[leaf];
  const section = IMAGE_SECTIONS[path[1] ?? ""];
  return section === undefined || description === undefined || leaf === "tell_model" || leaf === "allow_original" ? description : `${description} Overrides images.${leaf} for ${section}.`;
}

const USER_DESCRIPTIONS: Record<string, string> = {
  tools: "Unix user for running character tools (`name`, `uid`, or `uid:gid`). Requires CAP_SETUID, CAP_SETGID, and CAP_KILL on the daemon. Runs `~/.init.sh` (logged to `~/.init.log`) as that user on daemon startup if present. Defaults to the daemon user.",
  mcp: "Unix user for running this stdio MCP server (`name`, `uid`, or `uid:gid`). Requires CAP_SETUID and CAP_SETGID. Defaults to the daemon user.",
};

const PROMPT_DESCRIPTIONS: Record<string, string> = {
  prompt: "Ordered list of system prompt sections (each specifies `file`, `workspace`, or `shore`). A character-level list replaces the global list.",
  file: "Config-directory template file (`{{char}}`, `{{user}}`), unreadable by the character and loaded fresh on each request. Missing files fail the request.",
  workspace: "Workspace-relative file readable and editable by the character, sent verbatim. Snapshotted at thread start and refreshed on idle pause or compaction. Missing or empty files are skipped.",
  shore: "Built-in Shore section: `overview` (active thread, pinned threads, projects, reminders) or `project` (project instructions and pinned files). Legacy names `thread` and `thread_pins` remain supported.",
  model: "Regex matched against `provider:model_id` to restrict which models receive this section (e.g. `claude-opus-5`, `gemini-4`, `^agy:`). A shorthand such as `claude_agent:sonnet` is also matched as the model it stands for, `claude_agent:claude-sonnet-5-5`. Unset sends to all models.",
};

const SETTING_DESCRIPTIONS: Record<string, string> = {
  "chat.display_name": "Your display name for `{{user}}` in templates. Defaults to `$USER`, or `User` if unset.",
  "chat.user_timestamps": "When to prepend timestamps to user messages: `auto` (after 30m+ gaps, hourly, and after truncated history), `always`, or `never`. Defaults to `auto`.",
  "chat.reasoning_replay": "Whether to replay prior reasoning blocks to the model: `all` or `none` (tool-call reasoning is always kept). Overridden by provider or model settings. Defaults to `all`.",
  "chat.max_retries": "Maximum retries for transient model errors (network, stream cutoff, rate limit, timeout, 5xx). Rejected API keys fail over immediately without retrying. Defaults to 5.",
  "chat.retry_backoff": "Initial retry delay for failed model calls (exponential backoff or provider Retry-After, capped at 30s). Defaults to 2s.",
  "compaction.keep_recent_turns": "Default number of recent turns retained in context when compacting a thread; older turns move into an archived segment. Defaults to 2.",
  "compaction.label_segments": "Generate a short label for each archived segment (produced alongside the handover, or separately when archiving a thread). Defaults to true.",
  "compaction.git_push": "Push the character's workspace repository to its git remote after compaction commits. Defaults to false.",
  "daemon.cache_forensics": "Log prompt-cache breakpoint placement and cache hit metrics for every model call to `cache_forensics.jsonl` in the cache directory. Defaults to false.",
  "daemon.web.enabled": "Run the HTTP/WebSocket server used by the browser UI and CLI. Defaults to true.",
  "tools.enabled": "Tools characters can use: built-in names such as `read`, or MCP tools as `mcp__<server>__<tool>`. `*` matches any part of a name.",
  "daemon.web.bind_addr": "Host and port for the HTTP/WebSocket server used by the browser UI and CLI (`host:port`). Defaults to `127.0.0.1:7340`.",
  "daemon.web.public_origin": "External origin (e.g. `https://shore.example.com`, no path) accepted when running behind a reverse proxy that does not preserve the Host header.",
  "daemon.web.tls_cert": "TLS certificate path for HTTPS (must be paired with `tls_key`).",
  "daemon.web.tls_key": "TLS private key path for HTTPS (must be paired with `tls_cert`).",
  "daemon.web.max_connections": "Maximum concurrent WebSocket client connections and in-flight sign-ins (1-256). Defaults to 16.",
  "daemon.web.max_queued_bytes": "Maximum outbound buffer per browser connection (1 KiB to 128 MiB). Slow clients exceeding this limit are disconnected and resync on reconnect. Defaults to 32 MiB.",
  "daemon.web.session_lifetime": "Browser session TTL (1m to 365d), renewed automatically while open. Defaults to 30d.",
  "notifications.min_generation_duration": "Minimum reply duration required to trigger a `message_complete` notification. Defaults to 0 (notify on all replies).",
  "notifications.url": "ntfy server URL when `via` is `ntfy`. Defaults to `https://ntfy.sh`.",
  "notifications.topic": "ntfy topic name on `notifications.url` (required when `via` is `ntfy`).",
  "notifications.token_env": "Environment variable holding the ntfy access token.",
  "notifications.command": "Command and arguments executed for each notification when `via` is `command` (`{title}` and `{body}` placeholders are substituted).",
  "tools.max_result_chars": "Maximum tool result characters sent to the model (oversized results are truncated from the middle; 0 = unlimited). Defaults to 50,000. On `agy`, capped at 9,000 bytes.",
  "tools.timeout": "Maximum runtime per tool call before termination (0 = unlimited). Defaults to 5m.",
  "usage.timezone": "Timezone used to bucket daily, weekly, and monthly usage (`local` or `utc`). Defaults to `local`.",
};

const MODEL_DESCRIPTIONS: Record<string, string> = {
  sdk: "Provider SDK: `anthropic`, `openai`, `openrouter`, `gemini`, `zai`, `deepseek`, `moonshot`, `claude_agent`, `nanogpt`, or `agy`.",
  temperature: "Sampling temperature (0 to 2).",
  top_p: "Nucleus sampling threshold (0 to 1).",
  max_output_tokens: "Maximum output tokens per reply.",
  max_context_tokens: "Context window size in tokens.",
  reasoning_effort: "Model reasoning effort level (e.g. `low`, `medium`, `high`).",
  reasoning_replay: "Overrides `chat.reasoning_replay` (`all` or `none`).",
  cache_ttl: "Prompt cache TTL (e.g. `5m`, `1h`) where supported by the provider.",
  supports_images: "Override image input support detection (unset uses model discovery and runtime rejection tracking).",
  gemini_thinking_mode: "Gemini thinking parameter format: `level` (Gemini 3+), `budget` (older models), or `auto`.",
  zai_clear_reasoning: "Z.ai only: passed as `clear_thinking` to control dropping prior-turn reasoning.",
  openrouter_routing: "OpenRouter only: provider routing preferences object passed verbatim.",
};

const INSTANCE_DESCRIPTIONS: Record<string, Record<string, string>> = {
  chat: MODEL_DESCRIPTIONS,
  providers: {
    ...Object.fromEntries(Object.entries(MODEL_DESCRIPTIONS).map(([field, text]) => [field, `${text} Applies as the default for models under this provider.`])),
    sdk: "Provider SDK: `anthropic`, `openai`, `openrouter`, `gemini`, `zai`, `deepseek`, `moonshot`, `claude_agent`, `nanogpt`, or `agy`.",
    base_url: "Custom API base URL overriding the SDK default (e.g. a local server).",
    enabled: "Whether models from this provider can be used. Defaults to true.",
    api_key_env: "Environment variable containing the API key. For multiple keys, use `[[providers.<name>.keys]]` instead.",
    subscription: "Mark calls to this provider as subscription-covered (excluded from API spend tracking and budgets). Defaults to true for subscription providers and `claude_agent`/`agy`.",
    ignore_models: "Glob patterns on model IDs to exclude from model discovery (prefix with `!` to re-include; later patterns take precedence).",
  },
  mcp: {
    command: "Executable to launch for a stdio MCP server.",
    args: "Command-line arguments passed to `command`.",
    env: "Environment variable passed to this stdio MCP server.",
    working_dir: "Working directory for this stdio MCP server (defaults to the daemon directory, or the configured user's home directory).",
    url: "Endpoint URL for an HTTP MCP server.",
    headers: "HTTP header sent with requests to this MCP server.",
  },
  tools: {
    max_result_chars: "Overrides `tools.max_result_chars` for this tool.",
    timeout: "Overrides `tools.timeout` for this tool.",
  },
};

function describeText(path: readonly string[]): string | undefined {
  if (path[0] !== "texts") return undefined;
  const spec = TEXT_SPECS.get(path[1] ?? "");
  return spec === undefined ? undefined : `${spec.where}${spec.required ? " Cannot be disabled." : ""}`;
}

function describeOption(path: readonly string[]): string {
  const text = describeText(path);
  if (text !== undefined) return text;
  const own = SETTING_DESCRIPTIONS[path.join(".")] ?? INSTANCE_DESCRIPTIONS[path[0] ?? ""]?.[path[2] ?? ""];
  if (own !== undefined) return own;
  const leaf = path.at(-1) ?? "configuration";
  const prompt = path[0] === "prompt" ? PROMPT_DESCRIPTIONS[leaf] : undefined;
  if (prompt !== undefined) return prompt;
  const plan = path[0] === "plan_limits" ? PLAN_LIMIT_DESCRIPTIONS[leaf] : undefined;
  if (plan !== undefined) return plan;
  const wakes = path[0] === "wakes" ? WAKE_DESCRIPTIONS[leaf] : undefined;
  if (wakes !== undefined) return wakes;
  const user = leaf === "user" ? USER_DESCRIPTIONS[path[0] ?? ""] : undefined;
  if (user !== undefined) return user;
  const image = path[0] === "images" ? describeImageOption(path) : undefined;
  if (image !== undefined) return image;
  const descriptions: Record<string, string> = {
    model: "Fallback chat model (`provider:model_id`), overridden by character, project, or thread selections.",
    enabled: "Enable this feature.",
    mcp: "Enabled MCP server names from `[mcp.<name>]` (grants all tools from each listed server).",
    bearer_token_env: "Environment variable containing the bearer token for the Authorization header (HTTP servers only).",
    via: "Notification delivery backend (`off` disables notifications).",
    events: "Notification event types to send (replaces inherited list).",
    discover: "Enable automatic model discovery for this provider. Defaults to false.",
    no_auth: "Skip API key authentication for this provider (e.g. local servers).",
    pin: "Pin all requests on this provider to a specific key or login name instead of automatic failover/rotation.",
    dir: "Account directory name under `~/.claude-accounts` if different from the login name.",
    session_limit: "5-hour usage window fraction at which requests rotate to another login (or fail if none has capacity). Defaults to 0.95 for rotation.",
    weekly_limit: "Weekly usage window fraction at which requests rotate to another login (or fail if none has capacity). Defaults to 0.98 for rotation.",
    spend_limit_usd: "Maximum spend in USD per `spend_period` before rotating to the next key.",
    spend_period: "Budget window for `spend_limit_usd`: `hour`, `day`, `week`, or `month` (default).",
    reasoning_budget_tokens: "Maximum reasoning token budget where supported by the SDK.",
    max_tool_rounds: "Maximum tool-call rounds per turn (positive integer; unset = unlimited).",
    max_inline_image_bytes: "Maximum total resized image bytes per tool result (defaults to 5 MiB; 0 disables inline images). On `agy`, images over 9,000 bytes also send an inline preview alongside the saved full file.",
    pass_env: "Daemon environment variables forwarded to characters running with `tools.user` (only locale and timezone are forwarded by default).",
    no_new_privs: "Run commands under `no_new_privs` when using `tools.user` (prevents setuid privilege escalation). Defaults to true.",
    image_cache_bytes: "Maximum shared image cache size across all characters (LRU eviction; images used in the last hour are retained). Defaults to 512 MiB.",
    shutdown_grace: "Maximum wait for in-flight replies, wakes, and compactions during daemon shutdown (second signal forces immediate exit). Defaults to 29m.",
    cost_usd: "Maximum spend in USD for this budget window.",
    allow_compaction: "Allow compaction calls even when this budget limit is reached.",
    warn_fractions: "Budget fractions that trigger warnings (0.9 = 90%).",
    pace_warn_fractions: "Budget pacing fractions that trigger warnings.",
    like_tags: "Quick-select tags shown when liking a reply. Empty by default.",
    dislike_tags: "Quick-select tags shown when disliking or regenerating a reply with feedback. Defaults to `didn't look hard enough`, `out of character`, `too long`, and `repetitive`.",
  };
  return descriptions[leaf] ?? `${leaf.replaceAll("_", " ")} for ${path[0]}.`;
}

function unitsOf(path: readonly string[]): string | undefined {
  const leaf = path.at(-1) ?? "";
  return leaf.endsWith("_bytes") ? "bytes" : leaf.endsWith("_chars") ? "characters" : leaf.endsWith("_tokens") ? "tokens" : leaf.endsWith("_fractions") || leaf === "limit_fraction" ? "fraction" : leaf === "cost_usd" ? "USD" : leaf === "max_edge" ? "pixels" : undefined;
}

function templateOf(entries: readonly SchemaEntry[], key: string): SchemaEntry | undefined {
  const exact = entries.find((e) => e.key === key);
  if (exact !== undefined) return exact;
  const path = parseConfigPath(key);
  return entries.find((candidate) => {
    const pattern = parseConfigPath(candidate.key);
    return pattern.length === path.length && pattern.every((part, i) => part === path[i] || part === "<name>" || part === "<index>" && /^[0-9]+$/.test(path[i] ?? "") || part === "<provider:model_id>" && path[i]?.includes(":") === true);
  });
}

export function findSchemaEntry(entries: readonly SchemaEntry[], key: string): SchemaEntry | undefined {
  const template = templateOf(entries, key);
  return template === undefined ? undefined : { ...template, key };
}

interface Retired {
  keys: Set<string>;
  variants: Map<string, readonly string[]>;
}

function retiredNames(): Retired {
  const retired: Retired = { keys: new Set(), variants: new Map() };
  const visit = (path: string[], info: ConfigTypeInfo): void => {
    if (info.retiredVariants !== undefined) retired.variants.set(formatConfigPath(path), info.retiredVariants);
    if (info.kind === "list") visit([...path, "<index>"], required(info.item));
    const shape = info.table?.();
    for (const name of shape?.retired ?? []) retired.keys.add(formatConfigPath([...path, name]));
    for (const [field, child] of Object.entries(shape?.fields ?? {})) visit([...path, field], child);
  };
  for (const [field, info] of Object.entries(appConfigShape().fields)) visit([field], info);
  return retired;
}

export function validateConfigSource(input: Record<string, unknown>, source: string): void {
  const entries = configSchema({ instancesAt: () => [] });
  const retired = retiredNames();
  const visit = (value: unknown, path: (string | number)[]): void => {
    const shown = configPathText(path);
    const key = formatConfigPath(path.map(String));
    const info = templateOf(entries, key);
    if (info === undefined) {
      if (retired.keys.has(key)) return;
      const expected = entries.filter((candidate) => parseConfigPath(candidate.key).length === 1).map((candidate) => `\`${candidate.key}\``);
      throw new Error(`${source}: unknown field \`${shown}\`${path.length === 1 ? `, expected one of ${expected.join(", ")}` : ""}`);
    }
    if (info.kind === "table") {
      if (!isConfigTable(value)) throw new Error(`${source}: ${shown} must be a table`);
      if (path.at(-1) === "openrouter_routing") return;
      for (const [name, child] of Object.entries(value)) visit(child, [...path, name]);
    } else if (info.kind === "list" && info.item_kind === "table" && Array.isArray(value)) {
      for (const [index, child] of value.entries()) visit(child, [...path, index]);
    } else if (info.kind === "enum" && !info.values.includes(String(value)) && retired.variants.get(info.key)?.includes(String(value)) !== true) {
      throw new Error(`${source}: ${shown} must be ${info.values.join(", ")}`);
    }
  };
  for (const [key, value] of Object.entries(input)) visit(value, [key]);
}
