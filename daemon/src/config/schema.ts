import {
  appConfigShape,
  type ConfigTypeInfo,
  type ConfigValueSource,
  typeWords,
} from "./app.ts";
import { requiresRestart } from "./restart.ts";
import { configPathText } from "./failure.ts";
import { formatConfigPath, isConfigTable, MODEL_FIELDS, parseConfigPath } from "./surface.ts";
import { GEMINI_THINKING_MODES } from "../llm/types.ts";
import { compareByCodePoint } from "../util/sort.ts";

import { isSecretConfigPath } from "./serialize.ts";
import type { ConfigSchemaEntry } from "../protocol/ConfigSchemaEntry.ts";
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
    if (shape === undefined) return;
    for (const [field, child] of Object.entries(shape.fields)) {
      walk(`${key}.${field}`, child, live, out);
    }
    if (shape.others === undefined) return;
    for (const instance of new Set(["<name>", ...live.instancesAt(key).filter((name) => !(name in shape.fields))])) {
      walk(`${key}.${formatConfigPath([instance])}`, shape.others.item, live, out);
    }
    return;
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
  for (const key of parents) if (!out.some((row) => row.key === key)) out.push(entry(key, { kind: "table", ...(key === "tools" ? { keySource: "tools" } : key === "subagents" ? { keySource: "subagents" } : {}) }));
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
  warn_fractions: "Claude plan utilization fractions that trigger warnings (0.8 means 80% of the window).",
  limit_fraction: "Claude plan utilization fraction at which limit_action applies; 1.0 is the whole window.",
  limit_action: "What reaching limit_fraction does to calls on the Claude subscription: warn, block, pause_background or pause_wakes, which pauses the character's wakes.",
};

const TRIGGER_DESCRIPTIONS: Record<string, string> = {
  enabled: "Give the character time of its own. It is woken by the triggers it keeps in TRIGGERS.toml in its workspace, which are schedules, things that happen and checks, and by nothing else. A check is a command run as the character with no model call, and needs it to have the bash tool. Off by default.",
  model: "Model wakes run on, as provider:model_id. Unset runs a wake on the chat model of the thread it runs in, and on the home thread's when its trigger names no thread.",
  wake_cooldown: "Least time between two wakes from the same trigger, unless the trigger sets its own cooldown. A trigger that comes due sooner waits, and its check isn't run until then. Defaults to 1h.",
  check_time_limit: "Longest a trigger's check, or a command in a thread's prompt files, may run before it is stopped. A check stopped this way counts as failed. Defaults to 60s.",
  max_wake_limit: "Longest a wake may run, whatever limit the character's trigger asks for. A trigger that asks for none gets 30 minutes. Defaults to 2h.",
  max_wrap_up_rounds: "Rounds of tool use a wake still gets once it has been told to wrap up. Defaults to 3.",
  max_idle_wakes: "Wakes in a row with no message from the user before the character goes dormant, so that nothing wakes it until the user writes again. Defaults to 3.",
  idle_timeout: "Time since the user's last message after which the character goes dormant. Defaults to 2d.",
  off: "Names of triggers that are switched off: they don't fire and their checks don't run until the name is taken out again.",
};

const IMAGE_DESCRIPTIONS: Record<string, string> = {
  max_tokens: "Most tokens an image may cost; Claude charges one per 28×28-pixel patch. 1,600 fits a 4:3 photo at about 1270×952 (1,564 tokens), 1,000 at 1008×756; 0 leaves only max_edge and the model's own limit.",
  max_edge: "Longest side in pixels. A 4:3 photo costs 1,036 tokens at 1024, 1,610 at 1280, 2,352 at 1568 and 3,888 at 2000 on Claude 4.7 and later; earlier models cap any image at 1,568 tokens (about 1270×952).",
  format: "keep sends an image within the limits untouched and re-encodes the rest as PNG, then WebP; jpeg, webp and png convert every image, and jpeg uses WebP for images that may be transparent. Changes bytes, not tokens.",
  quality: "JPEG and WebP quality, 1–100. To meet max_bytes it is lowered in steps of 10 toward 50 before the image is made smaller. Changes bytes, not tokens.",
  png_compression: "PNG zlib level, 0–9; 9 is smaller and slower. Changes bytes, not tokens.",
  png_palette: "Reduce re-encoded PNGs to 256 colours; very effective on screenshots. Changes bytes, not tokens.",
  max_bytes: "Largest encoded size of one image; met by lowering quality first and size second.",
  tell_model: "Tell the model when a workspace image it reads was reduced, with the original and sent size, format and token cost.",
  allow_original: "Let the model read a workspace image with original: true, at the full resolution its model accepts.",
};

const IMAGE_SECTIONS: Record<string, string> = {
  read: "workspace images the model reads, including images in Markdown",
  upload: "images a user sends",
  mcp: "images in MCP tool results",
};

function describeImageOption(path: readonly string[]): string | undefined {
  const leaf = path.at(-1) ?? "";
  const description = IMAGE_DESCRIPTIONS[leaf];
  if (path.length === 2 || description === undefined) return description;
  const section = IMAGE_SECTIONS[path[1] ?? ""];
  return section === undefined || leaf === "tell_model" || leaf === "allow_original" ? description : `${description} Overrides images.${leaf} for ${section}.`;
}

const USER_DESCRIPTIONS: Record<string, string> = {
  tools: "Unix user the character's tools run as: a name, uid or uid:gid. bash, apply_patch, read, edit and the daemon's work in the workspace then have that user's permissions, not the daemon's. The daemon needs CAP_SETUID, CAP_SETGID and CAP_KILL. When the daemon starts, it runs ~/.init.sh from that user's home as that user, if the script exists, with its output in ~/.init.log, and leaves whatever it starts running. Unset runs them as the daemon's user.",
  mcp: "Unix user this stdio server runs as: a name, uid or uid:gid. Unset runs it as the daemon's user. The daemon needs CAP_SETUID and CAP_SETGID.",
};

const PROMPT_DESCRIPTIONS: Record<string, string> = {
  prompt: "The parts of the system prompt, in the order they are sent. Each part takes one of file, workspace or shore. A character's own list replaces this one. Without a list a reply fails.",
  file: "File in the config directory, relative to it; the character can't read it. A template ({{char}}, {{user}}), read fresh on every request; a missing file is an error.",
  workspace: "File in the character's workspace, relative to its root; the character can read and edit it. Sent as written. It is held as it was when the conversation started, and an edit reaches the prompt after a long pause or a compaction. A missing or empty file is left out.",
  shore: "A part Shore writes: system_prompt is the file the model's system_prompt setting names, thread says which side thread this is, and thread_pins is that thread's prompt files. thread is only in side threads; thread_pins is in any thread with prompt files, home included.",
};

const SETTING_DESCRIPTIONS: Record<string, string> = {
  "chat.display_name": "Your name as the character knows it, which {{user}} stands for in templates. Unset uses $USER, or User without it.",
  "chat.user_timestamps": "When your messages show the model the time they were sent. auto shows it after a gap of 30 minutes or more, an hour after the last time shown, and on the first message when earlier ones are left out; always shows it on every message; never leaves it off. Defaults to auto.",
  "chat.reasoning_replay": "Whether the model gets back the reasoning of earlier replies: all sends it; none leaves it out, apart from reasoning that goes with a tool call. A model's or its provider's own setting wins. Defaults to all.",
  "chat.max_retries": "Times a model call is tried again after a network error, a cut-off stream, a rate limit, a timeout or a server error. A key that is refused isn't retried: the call moves on to the next key. Defaults to 5.",
  "chat.retry_backoff": "Wait before retrying a failed model call. It doubles with each retry, or is as long as the provider asks, up to 30s. Defaults to 2s.",
  "compaction.idle_after": "Quiet time after which a conversation with at least min_turns of your turns is compacted. 0 turns this off. Defaults to 2h.",
  "compaction.archive_after": "Quiet time after which a conversation is compacted whole, apart from replies you haven't read and the character's latest wake messages. 0, the default, turns this off.",
  "compaction.min_turns": "Fewest of your turns a conversation needs before max_turns, max_context_tokens or idle_after compact it. A conversation that has run out of room is compacted anyway. Defaults to 12.",
  "compaction.max_turns": "Your turns after which a conversation is compacted. 0 turns this off. Defaults to 30.",
  "compaction.max_context_tokens": "Context size after which a conversation is compacted. 0 turns this off. Defaults to 200,000.",
  "compaction.keep_recent_turns": "Your latest turns that stay in a conversation when it is compacted; everything before them goes into a segment. Defaults to 2.",
  "compaction.label_segments": "Give each segment a short label, written by one call to the thread's chat model. Defaults to true.",
  "compaction.git_push": "Push the character's workspace to its git remote after the commit made each time a conversation is compacted. Defaults to false.",
  "daemon.cache_forensics": "Write a line for each model call to cache_forensics.jsonl in the cache folder, saying where its prompt-cache breakpoints went and what the provider cached. For working out why the cache misses. Defaults to false.",
  "daemon.web.bind_addr": "Address and port the web server listens on, as host:port. The CLI connects here too. Defaults to 127.0.0.1:7340, which only this machine can reach.",
  "daemon.web.public_origin": "The address people open Shore at when a proxy sits in front of it, as an origin such as https://shore.example.com, with no path. Pages there are let in even when the proxy doesn't pass on the original Host header.",
  "daemon.web.tls_cert": "Certificate file for serving HTTPS. Set it together with tls_key.",
  "daemon.web.tls_key": "Private key file for serving HTTPS. Set it together with tls_cert.",
  "daemon.web.max_connections": "Most browser connections open at once, from 1 to 256. As many sign-ins can be under way at a time. Defaults to 16.",
  "daemon.web.max_queued_bytes": "Most bytes waiting to go out to one browser connection, from 1 KiB to 128 MiB. A browser that falls further behind is disconnected and catches up when it reconnects. Defaults to 32 MiB.",
  "daemon.web.session_lifetime": "How long a browser stays signed in, from 1m to 365d. An open Shore page keeps renewing it. Defaults to 30d.",
  "matrix.homeserver_url": "Address of the Matrix homeserver the bridge signs in to. The bridge's access token comes from $SHORE_MATRIX_ACCESS_TOKEN, or its password from $SHORE_MATRIX_PASSWORD.",
  "matrix.user_id": "Matrix user the bridge signs in as, such as @shore:example.org.",
  "matrix.room_id": "Room the bridge talks in when it starts, as a room id or an alias.",
  "matrix.mirror_user_messages": "Post the messages you send from other clients into the Matrix room too, so the room holds the whole conversation. Defaults to true.",
  "notifications.min_generation_duration": "Shortest time a reply must take to send a message_complete notification. 0, the default, notifies for every reply.",
  "notifications.url": "ntfy server notifications go to when via is ntfy. Defaults to https://ntfy.sh.",
  "notifications.topic": "ntfy topic notifications go to when via is ntfy, on the server in notifications.url. ntfy needs one.",
  "notifications.token_env": "Environment variable holding an access token for the ntfy server, for a topic that needs one.",
  "notifications.command": "Program and arguments run for each notification when via is command. {title} and {body} in an argument are replaced with the notification's title and text.",
  "tools.max_result_chars": "Most characters of a tool's result the model gets. A longer result keeps its start and end and loses its middle. 0 sends results whole. Defaults to 50,000.",
  "tools.timeout": "Longest a tool call may run before it is stopped. 0 means no limit. Defaults to 5m.",
  "usage.timezone": "Time zone that usage counts days, weeks and months in: local or utc. Defaults to local.",
};

const MODEL_DESCRIPTIONS: Record<string, string> = {
  sdk: "API the model is called through: anthropic, openai, openrouter, gemini, zai, deepseek, moonshot, claude_agent or nanogpt.",
  temperature: "Sampling temperature, from 0 to 2; higher is more varied.",
  top_p: "Nucleus sampling, from 0 to 1.",
  max_output_tokens: "Most tokens a reply may have.",
  max_context_tokens: "Context window, in tokens.",
  reasoning_effort: "How hard the model thinks, as one of the levels it offers, such as low, medium or high.",
  reasoning_replay: "Overrides chat.reasoning_replay: all or none.",
  cache_ttl: "How long the provider keeps the prompt cache, such as 5m or 1h, where it lets you choose.",
  supports_images: "Whether the model takes images. Unset goes by what model discovery found and by any image the model has refused.",
  gemini_thinking_mode: "How a Gemini model is told how much to think: level, as Gemini 3 and later take it, or budget, as earlier ones do. auto picks by the model's generation.",
  zai_clear_reasoning: "Z.ai only: sent as clear_thinking, which tells Z.ai whether to drop the reasoning of earlier turns. Unset leaves it to Z.ai.",
  openrouter_routing: "OpenRouter only: provider routing preferences, sent to OpenRouter as given.",
};

const INSTANCE_DESCRIPTIONS: Record<string, Record<string, string>> = {
  chat: MODEL_DESCRIPTIONS,
  providers: {
    ...Object.fromEntries(Object.entries(MODEL_DESCRIPTIONS).map(([field, text]) => [field, `${text} Set here, it applies to each of the provider's models that doesn't set its own.`])),
    sdk: "API the provider speaks: anthropic, openai, openrouter, gemini, zai, deepseek, moonshot, claude_agent or nanogpt.",
    base_url: "Address of the provider's API, when it isn't the usual one for its sdk, such as a model server on this machine.",
    api_key_env: "Environment variable holding the provider's API key. For more than one key, list them as [[providers.<name>.keys]] instead; a provider can't have both.",
    subscription: "Calls to this provider are paid for by a subscription, so usage and budgets give them no cost. On by default for opencode-go, opencode, zai-sub and claude_agent, and for a provider on the claude_agent sdk.",
    ignore_models: "Models to leave out of the provider's list, as glob patterns on the model id. A pattern starting with ! brings matching models back, and a later pattern wins over an earlier one.",
  },
  mcp: {
    command: "Program that starts this server, for a server spoken to over stdio.",
    args: "Arguments given to command.",
    env: "An environment variable set for this stdio server.",
    working_dir: "Folder this stdio server starts in. Unset starts it in the daemon's working folder, or in its user's home when it runs as a user of its own.",
    url: "Address of this server, for a server spoken to over HTTP.",
    headers: "An HTTP header sent with every request to this server.",
  },
  subagents: {
    description: "What the subagent is for. It is the description of the character's ask tool for it, so the character reads it to decide when to ask. A template ({{char}}, {{user}}).",
    prompt: "The subagent's system prompt. A template ({{char}}, {{user}}), with prompt macros expanded.",
    tools: "Tools the subagent can use, by name.",
    timeout: "Longest one ask of the subagent may take. A timeout set for its ask tool under [tools] wins. Defaults to 1h.",
  },
  tools: {
    max_result_chars: "Overrides tools.max_result_chars for this tool.",
    timeout: "Overrides tools.timeout for this tool. For a subagent's ask tool it overrides the subagent's own timeout too.",
  },
};

function describeText(path: readonly string[]): string | undefined {
  if (path[0] !== "texts") return undefined;
  const spec = TEXT_SPECS.get(path[1] ?? "");
  return spec === undefined ? undefined : `${spec.where}${spec.required ? " It can't be switched off." : ""}`;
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
  const triggers = path[0] === "triggers" ? TRIGGER_DESCRIPTIONS[leaf] : undefined;
  if (triggers !== undefined) return triggers;
  const user = leaf === "user" ? USER_DESCRIPTIONS[path[0] ?? ""] : undefined;
  if (user !== undefined) return user;
  const image = path[0] === "images" ? describeImageOption(path) : undefined;
  if (image !== undefined) return image;
  const descriptions: Record<string, string> = {
    model: "Fallback model as provider:model_id. A model chosen for the character, or a thread's own model, comes first.",
    enabled: "Enable this feature or select the names granted access.",
    mcp: "MCP servers granted by name; each grants every tool of that [mcp.<name>] server.",
    bearer_token_env: "Environment variable holding a bearer token sent as the Authorization header; HTTP servers only.",
    via: "Notification delivery method; off disables delivery.",
    events: "Notification events to deliver; a list replaces the inherited selection.",
    discover: "Discover this provider's models; false by default.",
    no_auth: "The provider's endpoint takes no API key, as with a model server on this machine.",
    pin: "Name of the key or login every call to this provider uses. Without it, calls use the first key that works, in order, or the login with room left.",
    dir: "Folder in ~/.claude-accounts that holds this login, when it differs from the login's name.",
    session_limit: "Fraction of its 5-hour window this login may use before calls move on to another login, or are refused if none has room. Without it, shore moves on at 0.95 when another login has room.",
    weekly_limit: "Fraction of its weekly window this login may use before calls move on to another login, or are refused if none has room. Without it, shore moves on at 0.98 when another login has room.",
    spend_limit_usd: "Most this key may spend per spend_period, in US dollars. At the limit, calls move on to the provider's next key.",
    spend_period: "Window for spend_limit_usd: hour, day, week or month (the default).",
    reasoning_budget_tokens: "Maximum reasoning token budget, where supported by the model SDK.",
    max_tool_rounds: "Maximum model/tool iterations; positive integer.",
    system_prompt: "Markdown file, relative to the config directory, sent where the prompt list has shore = \"system_prompt\". A chat model's own setting wins over its provider's, which wins over chat.system_prompt; with none set, that part is left out. A template, read fresh on every request.",
    max_inline_image_bytes: "Total prepared (resized) image bytes sent to the model per tool result; defaults to 5 MiB. Zero disables inline images.",
    pass_env: "Environment variables of the daemon's that a character with its own tools.user gets. It gets no others besides its locale and time zone.",
    no_new_privs: "Whether a character with its own tools.user runs its commands under no_new_privs, which stops sudo and other setuid programs from raising privileges. True by default; false only takes effect when the daemon itself runs without NoNewPrivileges.",
    image_cache_bytes: "Most bytes the image cache keeps for every character together: images users send, their reduced copies and images tools return. Past it the least recently used go first; an image a model request read in the last hour stays. Defaults to 512 MiB.",
    shutdown_grace: "How long a stopping daemon waits for replies, wakes and compactions already running before it stops anyway. New messages are refused meanwhile, and a second stop signal stops at once. Defaults to 29m, which leaves a minute of a 30m Docker stop_grace_period for the exit itself.",
    cost_usd: "Spending ceiling in US dollars for this budget window.",
    allow_compaction: "Allow compaction to exceed this budget's ceiling.",
    warn_fractions: "Budget fractions that trigger warnings (0.9 means 90%).",
    pace_warn_fractions: "Pacing fractions that trigger warnings.",
    like_tags: "Reasons you can give in one click when you like a reply, in the order they are offered. A written reason can go with them. Empty by default, which offers none.",
    dislike_tags: "Reasons you can give in one click when you dislike a reply or regenerate one with a reason, in the order they are offered. A written reason can go with them. Defaults to didn't look hard enough, out of character, too long and repetitive.",
    push_topic: "ntfy topic a message the character sends with `push` goes to, on the server in notifications.url. Give it a topic of its own, apart from notifications.topic. Unset means the character can't push.",
    push_every: "Least time between two pushes from the character. Defaults to 1d.",
  };
  return descriptions[leaf] ?? `${leaf.replaceAll("_", " ")} for ${path[0]}.`;
}

function unitsOf(path: readonly string[]): string | undefined {
  const leaf = path.at(-1) ?? "";
  return leaf.endsWith("_bytes") ? "bytes" : leaf.endsWith("_chars") ? "characters" : leaf.endsWith("_tokens") ? "tokens" : leaf.endsWith("_fractions") || leaf === "limit_fraction" ? "fraction" : leaf === "cost_usd" ? "USD" : leaf === "max_edge" ? "pixels" : undefined;
}

export function findSchemaEntry(entries: readonly SchemaEntry[], key: string): SchemaEntry | undefined {
  const exact = entries.find((e) => e.key === key);
  if (exact !== undefined) return exact;
  const path = parseConfigPath(key);
  const template = entries.find((candidate) => {
    const pattern = parseConfigPath(candidate.key);
    return pattern.length === path.length && pattern.every((part, i) => part === path[i] || part === "<name>" || part === "<index>" && /^[0-9]+$/.test(path[i] ?? "") || part === "<provider:model_id>" && path[i]?.includes(":") === true);
  });
  return template === undefined ? undefined : { ...template, key };
}

const RETIRED_KEYS = new Map([
  ["marks.tags", "is now two lists: marks.like_tags for a like and marks.dislike_tags for a dislike"],
  ["daemon.listen_addr", "is gone with the raw TCP port: everything, the CLI included, now uses daemon.web.bind_addr (port 7340 unless changed). Delete the line"],
]);

export function validateConfigSource(input: Record<string, unknown>, source: string): void {
  const entries = configSchema({ instancesAt: () => [] });
  const visit = (value: unknown, path: (string | number)[]): void => {
    const shown = configPathText(path);
    const info = findSchemaEntry(entries, formatConfigPath(path.map(String)));
    if (info === undefined) {
      const retired = RETIRED_KEYS.get(shown);
      if (retired !== undefined) throw new Error(`${source}: ${shown} ${retired}`);
      const expected = entries.filter((candidate) => parseConfigPath(candidate.key).length === 1).map((candidate) => `\`${candidate.key}\``);
      throw new Error(`${source}: unknown field \`${shown}\`${path.length === 1 ? `, expected one of ${expected.join(", ")}` : ""}`);
    }
    if (info.kind === "table") {
      if (!isConfigTable(value)) throw new Error(`${source}: ${shown} must be a table`);
      if (path.at(-1) === "openrouter_routing") return;
      for (const [name, child] of Object.entries(value)) visit(child, [...path, name]);
    } else if (info.kind === "list" && info.item_kind === "table" && Array.isArray(value)) {
      for (const [index, child] of value.entries()) visit(child, [...path, index]);
    } else if (info.kind === "enum" && !info.values.includes(String(value))) {
      throw new Error(`${source}: ${shown} must be ${info.values.join(", ")}`);
    }
  };
  for (const [key, value] of Object.entries(input)) visit(value, [key]);
}
