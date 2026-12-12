import { presenceCommand } from "./presence.ts";
import { haltCommand } from "./halt.ts";
import { requestCatalogue } from "../operations/requests.ts";
import { compact } from "./compact.ts";
import { deleteCharacter, exportBackup, exportCharacter, importArchive, importCharacter, type ArchiveContext } from "./archive.ts";
import { usage } from "./usage.ts";
import { markReport } from "./mark_report.ts";
import { usageConfigView } from "../ledger/budget.ts";
import { describeTool, runTool } from "./run_tool.ts";
import { segments } from "./segments.ts";
import { status, errorLog, wakeLog, wakeNow, setDormant, setActive } from "./status.ts";
import { statusContext } from "./status_context.ts";
import { callLog, transcript } from "./call_log.ts";
import { keepalivePingNowCommand } from "./keepalive.ts";
import { sessionActivateCommand } from "./activate.ts";
import type { OperationPrerequisite } from "../protocol/operations.ts";
import { effectiveChatModel, listModels, favoriteModel, modelInfo, modelSettings, qualifiedModelName, resetModel, sessionThread, setModelSetting, switchModel, threadEffortValue } from "./models.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/contracts.ts";
import { defineOperation, discoverOperations, type OperationPresentation, type OperationRegistry } from "../operations/registry.ts";
import type { CommandDeps, CommandSession } from "./dispatch.ts";
import { internalError, invalidRequest } from "./errors.ts";
import { characterInfo, createCharacter, listCharacters, switchCharacter } from "./navigation.ts";
import { discoverCharacters } from "../config/dirs.ts";
import { required } from "../util/required.ts";
import { allThreads, archiveThread, forkThread, listThreads, markRead, newThread, switchThread, threadCompaction, threadFavorite, threadHold, threadHome, unarchiveThread, threadLabel, threadLock, threadModel, threadEffort, threadPins, threadPurpose, threadTagDelete, threadTagRename, threadTags } from "./threads.ts";
import { archiveWithSignal, threadContext, threadListingContext } from "./thread_context.ts";
import { contextUse, refreshThreadPrompt, threadPrompt, type ThreadPromptContext } from "./thread_prompt.ts";
import { alt, deleteMessages, edit, get, historyPage, injectSystem, listAlternatives, log } from "./conversation.ts";
import { deleteWake, type WakeDeleteContext } from "./delete_wake.ts";
import { scheduledFeedPage, schedulePause, scheduleResume, scheduleRun, wakeCallOff, wakeStop, wakesView, type WakesContext } from "./wakes.ts";
import { purge, type PurgeContext } from "./purge.ts";
import { refreshHistoryIndex, scrubHistoryIndex, withHistoryIndexLock } from "../memory/history_index.ts";
import { claudeConfigDirs } from "../ledger/plan_limits.ts";
import { sharedAgyConnection } from "../llm/providers/agy_connection.ts";
import { hostZone } from "../ledger/zoned.ts";
import { characterDataDir } from "../config/dirs.ts";
import { listMarks, mark, unmark, type MarkContext } from "./marks.ts";
import { workspaceTurnsFor, type WorkspaceTurns } from "../tools/workspace_turns.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { config, configCheck, configSchemaCommand, configReload, tools } from "./config.ts";
import { listTexts } from "../texts/listing.ts";
import { markTextsSeen, seenWordings } from "../texts/seen.ts";
import { Texts } from "../texts/texts.ts";
import { listProviderModels, refreshProviderModels, refreshAllProviderModels, reportedNanoGptSubscription, type ProvidersContext } from "./providers.ts";
import {
  addCredential, addProvider, cancelSignIn, finishSignIn, listProviderStatuses, orderCredentials, providerPresets, refreshedProviderDetail, removeCredential, removeProvider,
  runsOnAgy, selectCredential, setCredentialLimit, startSignIn, testCredential, updateCredential, updateProvider, type ProviderAdminContext,
} from "./provider_admin.ts";

export interface CommandOperationContext {
  session: CommandSession;
  deps: CommandDeps;
  engine?: ConversationEngine;
}

const LEDGER_UNAVAILABLE = "provider error: usage reports need a ledger on disk; this client has none configured";

function engineOf(context: CommandOperationContext): ConversationEngine {
  if (context.engine === undefined) throw invalidRequest("This operation requires a character");
  return context.engine;
}

function threadPromptContext(context: CommandOperationContext): ThreadPromptContext {
  const { session } = context;
  const { registry, character } = threadContext(context.deps, engineOf(context));
  return {
    config: session.config,
    dataDir: session.dataDir,
    character,
    home: registry.homeThread(character),
    threads: registry.listThreads(character),
    now: context.deps.now ?? Date.now,
  };
}

function workspaceTurnsOf(context: CommandOperationContext): WorkspaceTurns {
  const character = engineOf(context).characterName;
  return workspaceTurnsFor(context.session.config.dirs, character, characterWorkspace(context.session.config, character));
}

function wakeDeleteContext(context: CommandOperationContext): WakeDeleteContext {
  const engine = engineOf(context);
  const { registry, character } = threadContext(context.deps, engine);
  const records = registry.listThreads(character);
  return {
    engine,
    characterDir: characterDataDir(context.session.dataDir, character),
    wakes: registry.wakesThread(character),
    feeds: records.filter((record) => record.feed === true).map((record) => record.id),
    threads: records.filter((record) => record.archived === undefined).map((record) => record.id),
    archived: records.filter((record) => record.archived !== undefined).map((record) => record.id),
    engineFor: async (thread) => await registry.getOrCreate(character, thread),
    texts: Texts.of(context.session.config),
    turns: workspaceTurnsOf(context),
  };
}

function purgeContext(context: CommandOperationContext): PurgeContext {
  const wake = wakeDeleteContext(context);
  const character = wake.engine.characterName;
  const progress = context.deps.historyIndex?.progressFor(character);
  return {
    ...wake,
    turns: required(wake.turns),
    data: context.session.dataDir,
    character,
    captures: context.deps.callStore,
    claudeConfigDirs,
    agy: { get path() { return sharedAgyConnection().paths.sessions; }, end: (id) => { sharedAgyConnection().end(id); } },
    ...(progress === undefined ? {} : { refreshIndex: async () => {
      await withHistoryIndexLock(progress.indexPath, async () => {
        await refreshHistoryIndex({ character, dbPath: progress.dbPath, mainConversationDir: progress.conversationDir }, progress.indexPath);
        scrubHistoryIndex(progress.indexPath);
      });
    } }),
    zone: hostZone(),
  };
}

function noted<T>(context: CommandOperationContext, result: T): T {
  context.deps.historyIndex?.noteMutation?.(engineOf(context).characterName);
  return result;
}

function markContext(context: CommandOperationContext): MarkContext {
  const now = context.deps.now;
  return {
    engine: engineOf(context),
    data: context.session.dataDir,
    marks: context.session.config.app.marks,
    now: now === undefined ? () => new Date().toISOString() : () => new Date(now()).toISOString(),
  };
}

function archiveContext({ session, deps }: CommandOperationContext): ArchiveContext {
  return archiveWithSignal(required(deps.archive), session.signal);
}

function providersContext({ session, deps }: CommandOperationContext): ProvidersContext {
  return { config: session.config, ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }) };
}

function adminContext({ session, deps }: CommandOperationContext): ProviderAdminContext {
  return {
    config: session,
    ledgerPath: deps.ledgerPath,
    threads: deps.threads,
    ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
}

function wakesContext(context: CommandOperationContext): WakesContext {
  return { character: engineOf(context).characterName, triggers: required(context.deps.triggers), now: context.deps.now ?? Date.now };
}

function register<N extends OperationName>(
  name: N,
  presentation: OperationPresentation<N>,
  handler: (context: CommandOperationContext, input: OperationInput<N>) => OperationResult<N> | Promise<OperationResult<N>>,
) {
  return defineOperation(name, presentation, handler);
}

const characterPresentation = {
  category: "Characters", scope: "global", prerequisites: [], effects: ["read"], confirmation: "none",
} as const;
const diagnosticPresentation = { category: "Diagnostics", scope: "character", prerequisites: [], effects: ["read"], confirmation: "none" } as const;
const diagnosticCount = { label: "Recent entries", hint: "Zero returns an empty list; omit for the command's default" } as const;
const storedDiagnosticCount = { ...diagnosticCount, hint: "Zero returns all stored entries; omit for the command's default" } as const;
const wakePresentation = { ...diagnosticPresentation, prerequisites: ["autonomy"], effects: ["runtime_write"] } as const;
const schedulePresentation = { category: "Wakes", scope: "character", prerequisites: ["autonomy", "schedules"], effects: ["runtime_write"], confirmation: "none" } as const;
const scheduleName = { label: "Schedule", hint: "Its name, as the Scheduled page lists it" } as const;
const modelPresentation = { category: "Models", scope: "optional_character", prerequisites: [], effects: ["read"], confirmation: "none" } as const;
const modelTargetFields = {
  name: { label: "Model", choices: "models", hint: "Omit for the active model; do not combine with role selectors" },
  background_task: { label: "Wakes", hint: "all or wake; both mean the model wakes run on" },
} as const;
const modelHiddenField = { label: "Include hidden models", hint: "Allow a model excluded by discovery filters" } as const;
const modelSettingField = { label: "Setting key", choices: "model_settings" } as const;
const configPresentation = {
  category: "Configuration", scope: "optional_character", prerequisites: [], effects: ["read"], confirmation: "none",
} as const;
const providerPresentation = {
  category: "Providers", scope: "global", prerequisites: [], effects: ["read"], confirmation: "none",
} as const;
const providerField = { label: "Provider", choices: "providers" } as const;
const providerWrite = { ...providerPresentation, effects: ["config_write"] } as const;
const credentialField = { label: "Key or login", hint: "Its name, as `shore provider show <provider>` lists it; a Claude login also goes by its email" } as const;
const secretField = { label: "API key", hint: "Sent to the daemon and saved in a file only it can read; never shown again", secret: true } as const;
const noCheck = { label: "Skip the check", hint: "Save the key without asking the provider whether it works" } as const;
const threadPresentation = {
  category: "Threads", scope: "character", prerequisites: ["threads"], effects: ["read"], confirmation: "none",
} as const;
const threadName = { label: "Thread", choices: "threads" } as const;
const tagName = { label: "Tag" } as const;
const conversationPresentation = {
  category: "Conversation", scope: "character", prerequisites: [], effects: ["read"], confirmation: "none",
} as const;
const messageRef = { label: "Message reference", hint: "Message ID, 1-based index, negative index from the end, or last" } as const;
const historyFields = {
  turns: { label: "Recent turns", hint: "Defaults to 64; takes precedence over messages" },
  count: { label: "Messages", hint: "The newest messages, a reply and its tool calls counting as one; used when recent turns is omitted" },
  role: { label: "Role filter" },
  segment: { label: "Segment", hint: "A segment's index; omit for the current context" },
} as const;

export const commandOperations: OperationRegistry<CommandOperationContext> = {
  export_character: register("export_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["read", "workspace_write"], label: "Export character", fields: {
    character: { label: "Character", choices: "characters" },
    output: { label: "Export file on the daemon's machine", hint: "Absolute path for a new export file; its folder must exist. Existing files are never overwritten. Omit to download it from /api/transfers/<transfer>." },
  }, policies: [{ condition: { kind: "absent", field: "output" }, effects: ["read"], confirmation: "none" }] }, (context, args) => exportCharacter(archiveContext(context), args)),
  export_backup: register("export_backup", { ...characterPresentation, prerequisites: ["archive"], label: "Back up every character and the global configuration", fields: {
    base: { label: "Previous backup", hint: "An upload to /api/transfers of the previous backup's manifest.json. Only files and database blocks that changed since then are sent." },
    include_secrets: { label: "Include stored API keys", hint: "Left out unless asked for; the backup then holds keys in plain text" },
  } }, (context, args) => exportBackup(archiveContext(context), args)),
  import_archive: register("import_archive", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], label: "Import an uploaded export or backup", fields: {
    transfer: { label: "Upload", hint: "An upload to /api/transfers holding a character export or a backup. Characters that exist and files already present are left alone." },
  } }, (context, args) => importArchive(archiveContext(context), args)),
  import_character: register("import_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], label: "Import character", fields: {
    archive: { label: "Export file on the daemon's machine", hint: "Absolute path to a character export. Existing characters are never overwritten." },
  } }, (context, args) => importCharacter(archiveContext(context), args)),
  delete_character: register("delete_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], confirmation: "delete", label: "Delete character", fields: {
    character: { label: "Character", choices: "characters" }, confirm: { label: "Repeat character name", hint: "Deletion permanently removes the character's workspace, configuration, history, usage records and cached data." },
    archive: { label: "Export first, to this path", hint: "Optional absolute path on the daemon's machine. If the export fails, nothing is deleted." },
  } }, (context, args) => deleteCharacter(archiveContext(context), args)),
  usage: register("usage", { category: "Usage", scope: "optional_character", prerequisites: ["ledger"], effects: ["read"], confirmation: "none", label: "Usage report", fields: {
    last: { label: "Period", hint: "today, week, month, all, or a count such as 4h, 7d, 2w, 1M; omit for the current budget window or today" },
    character: { label: "Character filter", choices: "characters", hint: "Omit for all characters, including when a conversation is selected" },
    provider: { label: "Provider filter", choices: "providers" }, api_key: { label: "API key name", hint: "Configured name, not a credential; unknown matches older records" },
    model: { label: "Model filter", hint: "Ledger model ID" }, call_type: { label: "Call type", hint: "For example message, tool_loop, or wake" },
    group_by: { label: "Group by" }, budget: { label: "Budgets only", hint: "Reports configured budget scopes independently of the report filters; takes precedence over other modes" },
    anomalies: { label: "Cache anomalies", hint: "today uses a seven-day lookback; exports and grouping take precedence" },
    export_csv: { label: "Export CSV", hint: "Full filtered ledger; takes precedence over grouping and anomalies" }, export_tsv: { label: "Export TSV", hint: "Full filtered ledger; takes precedence over CSV" },
  } }, ({ session, deps }, args) => {
    const chatModel = args.budget === true ? effectiveChatModel(session.config, session.characterName, sessionThread(session)) : undefined;
    const agyPlanLimits = args.budget === true
      ? chatModel?.sdk === "agy" ? { model: chatModel.modelId } : undefined
      : runsOnAgy(session.config) ? {} : undefined;
    return usage({ ledger: required(deps.ledgerPath), nanoGptSubscription: () => reportedNanoGptSubscription(session.config), usage: usageConfigView(session.config.app), callStore: deps.callStore, claudePlanLimits: chatModel?.sdk === "claude_agent", agyPlanLimits }, args);
  }),
  mark_report: register("mark_report", { category: "Usage", scope: "optional_character", prerequisites: ["ledger"], effects: ["read"], confirmation: "none", label: "Likes, dislikes and regenerates", fields: {
    last: { label: "Period", hint: "today, week, month, all, or a count such as 4h, 7d, 2w, 1M; omit for all time" },
    character: { label: "Character filter", choices: "characters", hint: "Omit for all characters" },
    by: { label: "Group by", hint: "model (with effort) or week; omit for model" },
  } }, ({ session, deps }, args) => markReport({ ledger: required(deps.ledgerPath), timezone: session.config.app.usage.timezone, ...(deps.now === undefined ? {} : { now: deps.now() }) }, args)),
  run_tool: register("run_tool", { category: "Tools", scope: "character", prerequisites: ["tool_execution"], effects: ["workspace_write", "history_write", "config_write", "provider_call"], confirmation: "execute", label: "Run tool", fields: {
    tool: { label: "Tool", choices: "tools", hint: "Built-in tool or connected MCP tool" },
    input: { label: "Tool input", hint: "Structured arguments; the daemon validates them using the selected tool's schema" },
    pairs: { label: "Argument overrides", hint: "Text values are converted using the tool schema and override matching Tool input fields" },
    raw: { label: "Include full output", hint: "Keep the complete result, including text omitted from the normal window" },
    describe: { label: "Describe only", hint: "Read the tool definition without running it" },
  }, policies: [{ condition: { kind: "equals", field: "describe", value: true }, effects: ["read"], confirmation: "none" }] }, (context, args) => {
    const engine = engineOf(context);
    const toolContext = { ...required(context.deps.runTool), config: context.session.config, dataDir: context.session.dataDir, ...(context.session.emit === undefined ? {} : { emit: context.session.emit }), ...(context.session.signal === undefined ? {} : { signal: context.session.signal }) };
    return args.describe === true ? describeTool(engine.characterName, toolContext, args) : runTool(engine.characterName, toolContext, args);
  }),
  compact: register("compact", { category: "Memory", scope: "character", prerequisites: ["compaction"], effects: ["history_write", "workspace_write", "provider_call"], confirmation: "archive", label: "Compact active context", fields: {
    dry_run: { label: "Preview only", hint: "Shows how many turns would be compacted, without compacting them" },
    keep_turns: { label: "Retain recent turns", hint: "Zero retains no recent user turns; omit for configured retention" },
  }, policies: [{ condition: { kind: "equals", field: "dry_run", value: true }, effects: ["read"], confirmation: "none" }] }, (context, args) => {
    const engine = engineOf(context);
    const compaction = context.deps.compaction;
    if (compaction === undefined) throw internalError("compact is not available in this build");
    return compact(engine, { ...compaction, config: context.session.config, autonomy: context.deps.autonomy }, args);
  }),
  segments: register("segments", { category: "Memory", scope: "character", prerequisites: [], effects: ["history_write"], confirmation: "none", label: "Inspect and manage segments", fields: {
    action: { label: "Segment action", hint: "Omit to list segments; inspection and edits require an index, find requires message ids" },
    index: { label: "Segment index" },
    value: { label: "Label or note", multiline: true, hint: "Used by label/note; explicitly unset or empty text clears the saved value" },
    msg_ids: { label: "Message IDs", hint: "Used by find: lists every thread and segment holding each message, in any thread" },
    thread: { label: "Thread", choices: "threads", hint: "The thread whose segments to list, show or change; omit for this conversation's thread" },
    auto: { label: "Have a model write the label", hint: "Used by label: a segment that already has a label is left alone" },
    replace: { label: "Replace the label it has", hint: "Used with auto" },
    model: { label: "Model to ask", choices: "models", hint: "Used with auto; omit for the chat model" },
  }, policies: [
    { condition: { kind: "absent", field: "action" }, effects: ["read"], confirmation: "none" },
    ...([null, "list", "show", "find"] as const).map((value) => ({ condition: { kind: "equals" as const, field: "action", value }, effects: ["read" as const], confirmation: "none" as const })),
  ] }, (context, args) => {
    const compaction = context.deps.compaction;
    return segments(context.session.dataDir, engineOf(context).characterName, engineOf(context).thread, args, context.deps.historyIndex,
      compaction?.label === undefined ? undefined : { ...compaction.run, generate: compaction.label, config: context.session.config });
  }),
  status: register("status", { ...diagnosticPresentation, label: "System status", fields: {} },
    (context) => status(statusContext(engineOf(context), context.session, context.deps))),
  error_log: register("error_log", { ...diagnosticPresentation, label: "Errors and key fallbacks", fields: { count: diagnosticCount } },
    (context, args) => errorLog(statusContext(engineOf(context), context.session, context.deps), args)),
  wake_log: register("wake_log", { ...diagnosticPresentation, label: "Wake events", fields: { count: diagnosticCount } },
    (context, args) => wakeLog(statusContext(engineOf(context), context.session, context.deps), args)),
  call_log: register("call_log", { ...diagnosticPresentation, label: "Inspect model calls", fields: {
    id: { label: "Call ID", hint: "Omit to list recent calls" }, count: storedDiagnosticCount,
    call_type: { label: "Call type", hint: "Filter the listing by its ledger call type" },
    character: { label: "Call character filter", choices: "characters", hint: "Optional listing filter; defaults to the selected character" },
    diff: { label: "Compare calls", hint: "Compare the chosen call with its previous call or an explicit comparison ID" },
    against: { label: "Compare against call ID" }, wire: { label: "Include full HTTP bodies", hint: "Inspect captured request/response bodies and redacted headers" },
  } }, (context, args) => callLog({ characterName: engineOf(context).characterName, callStore: context.deps.callStore }, args)),
  transcript: register("transcript", { ...diagnosticPresentation, label: "Read transcripts", fields: { source: { label: "Transcript source", hint: "wake" }, count: storedDiagnosticCount } },
    (context, args) => transcript({ characterName: engineOf(context).characterName, callStore: context.deps.callStore }, args)),
  scheduled_feed: register("scheduled_feed", {
    ...threadPresentation, label: "Read the runs of scheduled conversations, newest first",
    fields: { before: { label: "Before", hint: "The opener of the last run already shown; omit for the newest" }, count: { label: "Runs", hint: "20 when omitted" }, thread: { label: "Conversation", hint: "Only this scheduled conversation's runs; omit for every one" } },
  }, async (context, args) => await scheduledFeedPage(context.deps.feed, engineOf(context).characterName, args)),
  wakes: register("wakes", { ...schedulePresentation, label: "Schedules and wakes", effects: ["read"], fields: {} },
    async (context) => await wakesView(wakesContext(context))),
  schedule_pause: register("schedule_pause", { ...schedulePresentation, label: "Pause a schedule", fields: { name: scheduleName, until: { label: "Until", hint: "A time, like 2026-12-13T08:00:00Z; omit to pause until it is resumed" } } },
    async (context, args) => await schedulePause(wakesContext(context), args)),
  schedule_resume: register("schedule_resume", { ...schedulePresentation, label: "Resume a schedule", fields: { name: scheduleName } },
    async (context, args) => await scheduleResume(wakesContext(context), args)),
  schedule_run: register("schedule_run", { ...schedulePresentation, label: "Run a schedule once now", effects: ["runtime_write", "provider_call"], fields: { name: scheduleName } },
    async (context, args) => await scheduleRun(wakesContext(context), args)),
  wake_call_off: register("wake_call_off", { ...schedulePresentation, label: "Call off an asked wake", fields: { number: { label: "Wake number" } } },
    (context, args) => wakeCallOff(wakesContext(context), args)),
  wake_stop: register("wake_stop", { ...schedulePresentation, label: "Stop the running wake", fields: {} },
    (context) => wakeStop(wakesContext(context))),
  wake_now: register("wake_now", { ...wakePresentation, label: "Start a wake now", effects: ["runtime_write", "provider_call"], fields: {} },
    (context) => wakeNow(statusContext(engineOf(context), context.session, context.deps))),
  presence: register("presence", { category: "Application", scope: "optional_character", prerequisites: [], effects: ["runtime_write"], confirmation: "none", label: "Your status", fields: {
    on: { label: "Turn on", hint: "Statuses your characters then see for you, each with how long it has been on. One already on keeps its time" },
    off: { label: "Turn off", hint: "Statuses to take off" },
    clear: { label: "Turn all off", hint: "Take every status off, apart from any turned on in the same request" },
    forget: { label: "Forget", hint: "Statuses to stop offering from the ones used before" },
  } }, (context, args) => presenceCommand({ dataDir: context.session.dataDir, ...(context.deps.presenceChanged === undefined ? {} : { changed: context.deps.presenceChanged }) }, args)),
  halt: register("halt", { category: "Application", scope: "global", prerequisites: [], effects: ["runtime_write"], confirmation: "none", label: "Stop or resume everything", fields: {
    on: { label: "Stopped", hint: "On cuts off every model call in flight and starts none, nor any wake or schedule check, until it is turned off; omit to see whether Shore is stopped" },
  }, policies: [{ condition: { kind: "absent", field: "on" }, effects: ["read"], confirmation: "none" }] }, (context, args) => haltCommand(context.deps.halt, args, context.deps.now?.())),
  set_dormant: register("set_dormant", { ...wakePresentation, label: "Set dormant", fields: {} },
    (context) => setDormant(statusContext(engineOf(context), context.session, context.deps))),
  set_active: register("set_active", { ...wakePresentation, label: "Set awake", fields: {} },
    (context) => setActive(statusContext(engineOf(context), context.session, context.deps))),
  keepalive_ping_now: register("keepalive_ping_now", { ...diagnosticPresentation, prerequisites: ["keepalive"], label: "Send cache keepalive ping", effects: ["runtime_write", "provider_call"], fields: {} },
    (context) => keepalivePingNowCommand(engineOf(context).characterName, { ...required(context.deps.keepalive), config: context.session.config, dataDir: context.session.dataDir })),
  session_activate: register("session_activate", { ...diagnosticPresentation, prerequisites: ["keepalive", "session_activation"], label: "Start schedules and keepalive", effects: ["runtime_write", "provider_call"], fields: {} },
    (context) => sessionActivateCommand(engineOf(context).characterName, { ...required(context.deps.keepalive), ...required(context.deps.activate), autonomy: context.deps.autonomy, config: context.session.config, dataDir: context.session.dataDir, ...(context.deps.now === undefined ? {} : { now: context.deps.now }) })),

  list_models: register("list_models", { ...modelPresentation, scope: "global", label: "Browse models", fields: { include_hidden: modelHiddenField, favorites_only: { label: "Favorites only" } } },
    ({ session }, args) => listModels(session, args)),
  favorite_model: register("favorite_model", { ...modelPresentation, scope: "global", label: "Favorite model", effects: ["model_selection"], fields: { name: { ...modelTargetFields.name, hint: "The model whose favorite status will change" }, favorite: { label: "Favorite", hint: "Omit to toggle; explicit true/false avoids toggling twice" } } },
    ({ session }, args) => favoriteModel(session, args)),
  model_info: register("model_info", { ...modelPresentation, label: "Inspect model", fields: modelTargetFields },
    ({ session }, args) => modelInfo(session, args)),
  switch_model: register("switch_model", { ...modelPresentation, label: "Select model", effects: ["model_selection", "config_write"], fields: { ...modelTargetFields, name: { ...modelTargetFields.name, hint: "Model to select. Chat selection sets the character's model, which every thread without its own model uses; roles write global configuration." }, include_hidden: modelHiddenField } },
    ({ session }, args) => switchModel(session, args)),
  reset_model: register("reset_model", { ...modelPresentation, label: "Reset model selection", effects: ["model_selection", "config_write"], fields: { background_task: modelTargetFields.background_task } },
    ({ session }, args) => resetModel(session, args)),
  model_settings: register("model_settings", { ...modelPresentation, label: "Inspect model settings", fields: { ...modelTargetFields, key: modelSettingField, overview: { label: "Role overview", hint: "Show saved settings across roles" } } },
    ({ session }, args) => modelSettings(session, args)),
  set_model_setting: register("set_model_setting", { ...modelPresentation, label: "Change model setting", effects: ["model_selection"], fields: { ...modelTargetFields, key: modelSettingField, scope: { label: "Preference scope", hint: "character (default), or global to save across characters" }, value: { label: "Setting value", hint: "Omit or explicitly unset to clear the saved setting. Vendor object values have structured fields." } } },
    ({ session }, args) => setModelSetting(session, args)),

  config: register("config", { ...configPresentation, label: "Read or edit configuration", effects: ["read", "config_write"], fields: {
    key: { label: "Configuration key", choices: "config_keys", hint: "Omit to inspect the complete configuration" },
    value: { label: "New value", multiline: true, hint: "Omit to read; setting a value also requires a key. Lists accept bracketed values." },
  }, policies: [
    { condition: { kind: "absent", field: "value" }, effects: ["read"], confirmation: "none" },
    { condition: { kind: "equals", field: "value", value: null }, effects: ["read"], confirmation: "none" },
  ] }, ({ session }, args) => config(session, args)),
  config_schema: register("config_schema", { ...configPresentation, label: "Browse configuration schema", fields: {} },
    ({ session }) => configSchemaCommand(session)),
  config_check: register("config_check", { ...configPresentation, label: "Check configuration", fields: {} },
    ({ session }) => configCheck(session, session.env ?? process.env)),
  config_reload: register("config_reload", { ...configPresentation, label: "Reload configuration", effects: ["config_write"], fields: {
    apply: { label: "Apply configuration", hint: "Omit or leave false to preview changes without applying" },
    refresh_prompts: { label: "Refresh prompt snapshot", hint: "Requires a selected character and Apply configuration" },
  } }, ({ session }, args) => configReload(session, args)),
  tools: register("tools", { ...configPresentation, label: "Inspect tool access", fields: {} },
    ({ session, deps }) => tools(session, (deps.runTool?.mcpTools() ?? []).map((tool) => tool.full_name))),
  texts: register("texts", { ...configPresentation, label: "List what Shore writes for models", fields: {} },
    ({ session }) => listTexts(session.config, seenWordings(session.config.dirs.data))),
  texts_seen: register("texts_seen", { ...configPresentation, label: "Mark Shore's changed wording as seen", effects: ["runtime_write"], fields: {} },
    ({ session }) => {
      markTextsSeen(session.config.dirs.data);
      return listTexts(session.config, seenWordings(session.config.dirs.data));
    }),
  list_providers: register("list_providers", { ...providerPresentation, label: "Browse providers", fields: {} },
    (context) => listProviderStatuses(adminContext(context))),
  provider_detail: register("provider_detail", { ...providerPresentation, label: "Inspect provider", fields: { provider: providerField } },
    (context, args) => refreshedProviderDetail(adminContext(context), args)),
  provider_presets: register("provider_presets", { ...providerPresentation, label: "Browse known providers", fields: {} },
    ({ session }) => providerPresets(session)),
  add_provider: register("add_provider", { ...providerWrite, label: "Add provider", fields: {
    name: { label: "Name", hint: "A known provider such as openrouter, or a name of your own with an sdk and base url" },
    sdk: { label: "SDK", hint: "Omit for a known provider" },
    base_url: { label: "Base URL", hint: "Omit for a known provider's own endpoint" },
    no_auth: { label: "No key needed", hint: "For endpoints that take no API key, such as a model server on this machine" },
    discover: { label: "Discover models", hint: "On unless turned off" },
  } }, (context, args) => addProvider(adminContext(context), args)),
  update_provider: register("update_provider", { ...providerWrite, label: "Change provider", fields: {
    provider: providerField, enabled: { label: "Enabled" }, sdk: { label: "SDK", hint: "Null returns to the default" },
    base_url: { label: "Base URL", hint: "Null returns to the default" }, discover: { label: "Discover models" },
    ignore_models: { label: "Ignored models", hint: "Glob patterns; a leading ! shows a model again" }, subscription: { label: "Billed as a subscription" },
    no_auth: { label: "No key needed" }, setting: { label: "Model setting", hint: "A default for this provider's models, such as max_output_tokens" },
    value: { label: "Setting value", hint: "Null clears it" },
  } }, (context, args) => updateProvider(adminContext(context), args)),
  remove_provider: register("remove_provider", { ...providerWrite, confirmation: "delete", label: "Remove provider", fields: { provider: providerField } },
    (context, args) => removeProvider(adminContext(context), args)),
  add_credential: register("add_credential", { ...providerWrite, effects: ["config_write", "provider_call"], label: "Add API key", fields: {
    provider: providerField, name: { label: "Key name", hint: "Defaults to default, then key2, key3…" }, secret: secretField,
    env: { label: "Environment variable", hint: "Instead of the key itself: a variable in the daemon's environment that holds it" },
    no_check: noCheck,
  }, policies: [{ condition: { kind: "equals", field: "no_check", value: true }, effects: ["config_write"], confirmation: "none" }] }, (context, args) => addCredential(adminContext(context), args)),
  update_credential: register("update_credential", { ...providerWrite, label: "Change key or login", fields: {
    provider: providerField, credential: credentialField, enabled: { label: "Enabled" }, rename: { label: "New name" },
    secret: { ...secretField, label: "Replacement key" }, warn_on_fallback: { label: "Warn when calls move past it" }, no_check: noCheck,
  } }, (context, args) => updateCredential(adminContext(context), args)),
  remove_credential: register("remove_credential", { ...providerWrite, confirmation: "delete", label: "Remove key or login", fields: { provider: providerField, credential: credentialField } },
    (context, args) => removeCredential(adminContext(context), args)),
  test_credential: register("test_credential", { ...providerPresentation, effects: ["provider_call"], label: "Test key or login", fields: { provider: providerField, credential: credentialField } },
    (context, args) => testCredential(adminContext(context), args)),
  order_credentials: register("order_credentials", { ...providerWrite, label: "Order API keys", fields: {
    provider: providerField, order: { label: "Order", hint: "Key names, first tried first; keys left out keep their order after these" },
  } }, (context, args) => orderCredentials(adminContext(context), args)),
  select_credential: register("select_credential", { ...providerWrite, label: "Use only one key or login", fields: {
    provider: providerField, credential: { ...credentialField, hint: "Null goes back to automatic: the first key that works, in order, or a login with room" },
  } }, (context, args) => selectCredential(adminContext(context), args)),
  set_credential_limit: register("set_credential_limit", { ...providerWrite, label: "Limit key or login", fields: {
    provider: providerField, credential: credentialField, cost_usd: { label: "Limit (USD)", hint: "A key's spending; null removes the limit" },
    period: { label: "Period", hint: "hour, day, week or month; defaults to month" },
    windows: { label: "Window limits", hint: "A login's share of its session and weekly windows, as a fraction; null returns a window to the default" },
  } }, (context, args) => setCredentialLimit(adminContext(context), args)),
  start_sign_in: register("start_sign_in", { ...providerPresentation, effects: ["runtime_write"], label: "Start signing in a login", fields: {
    provider: providerField, credential: { label: "Login", hint: "The login to sign in, or the name for a new one; a new one left unnamed goes by its email" },
    add: { label: "New login", hint: "Create a login rather than signing in one that exists" },
  } }, (context, args) => startSignIn(adminContext(context), args)),
  finish_sign_in: register("finish_sign_in", { ...providerWrite, effects: ["config_write", "provider_call"], label: "Finish signing in a login", fields: {
    provider: providerField, credential: { label: "Login", hint: "The login start_sign_in named" },
    code: { label: "Code", hint: "The code the sign-in page shows", secret: true },
  } }, (context, args) => finishSignIn(adminContext(context), args)),
  cancel_sign_in: register("cancel_sign_in", { ...providerPresentation, effects: ["runtime_write"], label: "Stop signing in a login", fields: {
    provider: providerField, credential: { label: "Login", hint: "The login start_sign_in named" },
  } }, (context, args) => cancelSignIn(adminContext(context), args)),
  list_provider_models: register("list_provider_models", { ...providerPresentation, label: "Browse provider models", fields: {
    provider: providerField, include_hidden: { label: "Include hidden models", hint: "Include models excluded by discovery filters" },
  } }, (context, args) => listProviderModels(providersContext(context), args)),
  refresh_provider_models: register("refresh_provider_models", { ...providerPresentation, label: "Refresh provider models", effects: ["provider_discovery"], fields: { provider: providerField } },
    (context, args) => refreshProviderModels(providersContext(context), args)),
  refresh_all_provider_models: register("refresh_all_provider_models", { ...providerPresentation, label: "Refresh all providers", effects: ["provider_discovery"], fields: {} },
    (context) => refreshAllProviderModels(providersContext(context))),
  discover_operations: register("discover_operations", {
    category: "Application", scope: "optional_character", prerequisites: [], effects: ["read"], confirmation: "none", label: "Browse available actions", fields: {},
  }, (context) => ({ operations: commandCatalogue(context), requests: requestCatalogue(context.engine !== undefined) })),
  log: register("log", { ...conversationPresentation, label: "Read conversation history", fields: historyFields },
    (context, args) => log(engineOf(context), args)),
  history_page: register("history_page", { ...conversationPresentation, label: "Read earlier history", fields: { ...historyFields, before: { label: "Before cursor", hint: "A cursor from an earlier page; omit for the end of the segment" } } },
    (context, args) => historyPage(engineOf(context), args)),
  get: register("get", { ...conversationPresentation, label: "Inspect message", fields: { ref: messageRef, role: historyFields.role } },
    (context, args) => get(engineOf(context), args)),
  edit: register("edit", { ...conversationPresentation, label: "Edit message", effects: ["history_write"], fields: { ref: messageRef, content: { label: "Message text", multiline: true } } },
    (context, args) => edit(engineOf(context), args, workspaceTurnsOf(context))),
  delete: register("delete", { ...conversationPresentation, label: "Delete messages", effects: ["history_write", "workspace_write"], confirmation: "delete", fields: { refs: { label: "Message references", hint: "One reference or a collection; each selected turn includes its tool loop" } } },
    (context, args) => deleteMessages(engineOf(context), args, workspaceTurnsOf(context))),
  delete_wake: register("delete_wake", { ...conversationPresentation, prerequisites: ["threads"], label: "Delete a wake", effects: ["history_write", "workspace_write"], confirmation: "delete", fields: { ref: { ...messageRef, hint: "Any message of the wake. All it wrote goes from the thread it ran in, from the wakes thread and from the wake log, and the next wake there isn't told of it. For a wake from before Shore marked what wakes write, that is everything from its opening up to your next message" } } },
    (context, args) => deleteWake(wakeDeleteContext(context), args)),
  purge: register("purge", { ...conversationPresentation, prerequisites: ["threads"], label: "Purge", effects: ["history_write", "workspace_write"], confirmation: "delete", fields: {
    refs: { label: "Message references", hint: "A reply goes with its tool calls, your message with the replies to it, and any message of a wake with the whole wake" },
    segment: { label: "Segment", hint: "A segment's index in this thread; every message in it goes" },
    since: { label: "Since", hint: "A date and time; every reply and wake from then on goes, in every thread, with your messages among them" },
    thread: { label: "Thread", choices: "threads", hint: "The thread the references or segment are in; omit for this conversation's thread" },
  } }, (context, args) => purge(purgeContext(context), args)),
  list_alternatives: register("list_alternatives", { ...conversationPresentation, label: "Browse alternative responses", fields: { ref: { ...messageRef, hint: "Omit for the latest assistant message" } } },
    (context, args) => listAlternatives(engineOf(context), args)),
  alt: register("alt", { ...conversationPresentation, label: "Select alternative response", effects: ["history_write", "workspace_write"], fields: {
    ref: { ...messageRef, hint: "Omit for the latest assistant message" },
    index: { label: "Zero-based index", hint: "Takes precedence over position and direction" },
    position: { label: "One-based position", hint: "Used when index is omitted" },
    direction: { label: "Direction", hint: "Defaults to next; used when index and position are omitted" },
  } }, (context, args) => alt(engineOf(context), args, workspaceTurnsOf(context))),
  mark: register("mark", { ...conversationPresentation, label: "Mark a reply", effects: ["history_write"], fields: {
    ref: { ...messageRef, hint: "A reply's message ID or index, including replies in segments; omit for the latest reply" },
    position: { label: "Attempt", hint: "One-based attempt of the reply; omit for the one shown" },
    kind: { label: "Mark", hint: "like or dislike" },
    phrase: { label: "Phrase", hint: "Words from the attempt to mark instead of the whole reply" },
    reason: { label: "Reason", multiline: true, hint: "Why, in your own words; optional" },
    tags: { label: "Reason tags", hint: "Tags from marks.like_tags for a like or marks.dislike_tags for a dislike in your config; optional" },
  } }, async (context, args) => noted(context, await mark(markContext(context), args))),
  unmark: register("unmark", { ...conversationPresentation, label: "Remove a mark", effects: ["history_write"], fields: {
    ref: { ...messageRef, hint: "A reply's message ID or index, including replies in segments; omit for the latest reply" },
    position: { label: "Attempt", hint: "One-based attempt of the reply; omit for the one shown" },
    phrase: { label: "Phrase", hint: "The marked words; omit to remove the mark on the whole reply" },
  } }, async (context, args) => noted(context, await unmark(markContext(context), args))),
  marks: register("marks", { ...conversationPresentation, label: "Read marks", fields: {
    refs: { label: "Replies", hint: "One reply reference or a collection; omit for the latest reply" },
  } }, (context, args) => listMarks(markContext(context), args)),
  inject_system: register("inject_system", { ...conversationPresentation, label: "Add system instruction", effects: ["history_write"], fields: { text: { label: "Instruction", multiline: true } } },
    (context, args) => injectSystem(engineOf(context), args)),
  list_characters: register("list_characters", {
    ...characterPresentation, label: "Browse characters", fields: {},
  }, ({ session, engine }) => listCharacters(session.config.dirs.config, engine?.characterName)),
  create_character: register("create_character", {
    ...characterPresentation, label: "Create character", effects: ["workspace_write"],
    fields: { name: { label: "Character name" } },
  }, ({ session, deps }, args) => {
    const creating = createCharacter(session.config.dirs.config, args, (name) => characterWorkspace(session.config, name));
    return deps.onCharacterCreated === undefined
      ? creating
      : creating.then(async (result) => {
        await deps.onCharacterCreated?.(result.character);
        return result;
      });
  }),
  switch_character: register("switch_character", {
    ...characterPresentation, label: "Select character", scope: "selection", effects: ["selection"],
    fields: { name: { label: "Character", choices: "characters" }, thread: { label: "Thread", hint: "Omit for the character's home thread" } },
  }, ({ session, engine, deps }, args) => switchCharacter(session.config.dirs.config, engine?.characterName ?? session.characterName, args, (name) => deps.threads?.listThreads(name) ?? [])),
  character_info: register("character_info", {
    ...characterPresentation, label: "Inspect character", scope: "character",
    fields: { name: { label: "Character", choices: "characters", hint: "Omit for the selected character" } },
  }, (context, args) => characterInfo({
    configDir: context.session.config.dirs.config,
    dataDir: context.session.dataDir,
    active: engineOf(context).characterName,
    workspaceFor: (name) => characterWorkspace(context.session.config, name),
  }, args)),
  list_threads: register("list_threads", {
    ...threadPresentation, label: "Browse threads", fields: {},
  }, async (context) => listThreads(await threadListingContext(context.deps, engineOf(context), context.session))),
  workspace_files: register("workspace_files", {
    ...threadPresentation, label: "List workspace files", fields: {},
  }, async (context) => {
    const workspace = characterWorkspace(context.session.config, engineOf(context).characterName);
    return { files: await workspace.call("listFiles", { workspaceDir: workspace.dir }, context.session.signal) };
  }),
  switch_thread: register("switch_thread", {
    ...threadPresentation, label: "Select thread", effects: ["selection"],
    fields: { name: threadName, resync: { label: "Refresh history", hint: "Request a full history snapshot even if already selected" } },
  }, (context, args) => switchThread(threadContext(context.deps, engineOf(context), context.session.signal), args)),
  create_thread: register("create_thread", {
    ...threadPresentation, label: "Create thread", effects: ["history_write"],
    fields: {
      name: { label: "New thread ID" }, label: { label: "Label" },
      auto_label: { label: "Name from first message", hint: "With no label, the thread's chat model names it from the first message sent in it" },
      purpose: { label: "Purpose", multiline: true, hint: "What the thread is for; the character sees it in this thread" },
      pins: { label: "Prompt files", hint: "Workspace paths, [[links]] or !commands kept in this thread's prompt" },
      model: { label: "Chat model", choices: "models" }, compaction: { label: "Enable scheduled compaction" },
      from_schedule: { label: "Opened from", hint: "The scheduled conversation this thread answers, by ID" },
    },
  }, async (context, args) => newThread(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  archive_thread: register("archive_thread", {
    ...threadPresentation, label: "Archive thread", effects: ["history_write"], confirmation: "archive",
    fields: { name: threadName },
  }, async (context, args) => {
    const engine = engineOf(context);
    const result = await archiveThread(await threadListingContext(context.deps, engine, context.session), args);
    context.deps.historyIndex?.noteMutation?.(engine.characterName);
    return result;
  }),
  all_threads: register("all_threads", {
    ...threadPresentation, scope: "global", label: "List every character's threads", fields: {},
  }, async ({ session, deps }) => await allThreads(required(deps.threads), session.dataDir, discoverCharacters(session.config.dirs.config))),
  unarchive_thread: register("unarchive_thread", {
    ...threadPresentation, label: "Unarchive thread", effects: ["history_write"],
    fields: { name: threadName },
  }, async (context, args) => unarchiveThread(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  fork_thread: register("fork_thread", {
    ...threadPresentation, label: "Fork thread", effects: ["history_write"],
    fields: {
      name: { label: "New thread ID" }, from: { label: "Source thread", choices: "threads", hint: "Omit for the selected thread" },
      turns: { label: "Recent turns", hint: "Omit to copy the complete active context" },
    },
  }, async (context, args) => {
    const engine = engineOf(context);
    const result = await forkThread(await threadListingContext(context.deps, engine, context.session), args);
    context.deps.historyIndex?.noteMutation?.(engine.characterName);
    return result;
  }),
  thread_home: register("thread_home", {
    ...threadPresentation, label: "Set home thread", effects: ["history_write"], fields: { name: threadName },
  }, async (context, args) => threadHome(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_label: register("thread_label", {
    ...threadPresentation, label: "Label thread", effects: ["history_write"],
    fields: { name: threadName, label: { label: "Label", hint: "Leave empty to clear" } },
  }, async (context, args) => threadLabel(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_purpose: register("thread_purpose", {
    ...threadPresentation, label: "Set thread purpose", effects: ["history_write"],
    fields: { name: threadName, purpose: { label: "Purpose", multiline: true, hint: "Leave empty to clear" } },
  }, async (context, args) => threadPurpose(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_pins: register("thread_pins", {
    ...threadPresentation, label: "Set thread prompt files", effects: ["history_write"],
    fields: { name: threadName, pins: { label: "Prompt files", hint: "Workspace paths, [[links]] or !commands; leave empty to clear" } },
  }, async (context, args) => threadPins(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_prompt: register("thread_prompt", {
    ...threadPresentation, label: "Show thread prompt", fields: { name: threadName },
  }, async (context, args) => threadPrompt(threadPromptContext(context), args)),
  context_use: register("context_use", {
    ...threadPresentation, label: "Show how close the thread is to its next compaction", fields: {},
  }, async (context) => await contextUse(threadPromptContext(context), engineOf(context))),
  thread_prompt_refresh: register("thread_prompt_refresh", {
    ...threadPresentation, label: "Refresh thread prompt", effects: ["history_write"],
    fields: { name: threadName },
  }, async (context, args) => refreshThreadPrompt(threadPromptContext(context), args)),
  thread_lock: register("thread_lock", {
    ...threadPresentation, label: "Lock thread", effects: ["history_write"],
    fields: { name: threadName, locked: { label: "Locked", hint: "Only you change a locked thread's label, purpose, prompt files and tags; the character can't" } },
  }, async (context, args) => threadLock(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_hold: register("thread_hold", {
    ...threadPresentation, label: "Put a thread on hold", effects: ["history_write"],
    fields: { name: threadName, on_hold: { label: "On hold", hint: "The character doesn't see a thread on hold, and no wake runs in it; writing in it resumes it" } },
  }, async (context, args) => threadHold(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_compaction: register("thread_compaction", {
    ...threadPresentation, label: "Set whether a thread compacts", effects: ["history_write"],
    fields: { name: threadName, compaction: { label: "Compact", hint: "On: older turns are compacted at the compaction limits. Off: only when the thread nearly fills the model's context" } },
  }, async (context, args) => threadCompaction(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_tags: register("thread_tags", {
    ...threadPresentation, label: "Tag a thread", effects: ["history_write"],
    fields: { name: threadName, tags: { label: "Tags", hint: "The tags it has from now on, for finding it in the thread list; leave empty to clear" } },
  }, async (context, args) => threadTags(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_favorite: register("thread_favorite", {
    ...threadPresentation, label: "Make a thread a favorite", effects: ["history_write"],
    fields: { name: threadName, favorite: { label: "Favorite", hint: "A favorite stays at the top of the thread list, under home, whatever tag it is filtered by" } },
  }, async (context, args) => threadFavorite(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_tag_rename: register("thread_tag_rename", {
    ...threadPresentation, label: "Rename a tag", effects: ["history_write"], fields: { name: tagName, to: { label: "New name", hint: "Another tag's name merges the two" } },
  }, async (context, args) => threadTagRename(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_tag_delete: register("thread_tag_delete", {
    ...threadPresentation, label: "Take a tag off every thread", effects: ["history_write"], fields: { name: tagName },
  }, async (context, args) => threadTagDelete(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_model: register("thread_model", {
    ...threadPresentation, label: "Set thread model", effects: ["model_selection"],
    fields: { name: threadName, model: { label: "Chat model", choices: "models", hint: "Leave empty to inherit the character default" } },
  }, async (context, args) => {
    const model = typeof args.model === "string" && args.model !== "" ? qualifiedModelName(context.session, args.model) : args.model;
    return threadModel(await threadListingContext(context.deps, engineOf(context), context.session), { ...args, model });
  }),
  thread_effort: register("thread_effort", {
    ...threadPresentation, label: "Set thread reasoning effort", effects: ["model_selection"],
    fields: { name: threadName, effort: { label: "Reasoning effort", hint: "One of the levels the thread's model offers; leave empty to use the character's setting for that model" } },
  }, async (context, args) => {
    const listing = await threadListingContext(context.deps, engineOf(context), context.session);
    const own = listing.registry.listThreads(listing.character).find((record) => record.id === args.name)?.chat_model;
    const asked = args.effort?.trim() ?? "";
    const effort = asked === "" ? undefined : threadEffortValue(context.session, own, asked);
    return threadEffort(listing, { name: args.name, ...(effort === undefined ? {} : { effort }) });
  }),
  mark_thread_read: register("mark_thread_read", {
    ...threadPresentation, label: "Mark thread read", effects: ["runtime_write"],
    fields: { name: threadName, through: { label: "Read through", hint: "Timestamp of the last message shown; omit for everything so far" } },
  }, (context, args) => markRead(threadContext(context.deps, engineOf(context), context.session.signal), context.deps.reads, args)),
};

export function isRegisteredOperation(name: string): name is OperationName {
  return Object.hasOwn(commandOperations, name);
}

const prerequisiteAvailable: Record<OperationPrerequisite, (context: CommandOperationContext) => boolean> = {
  archive: (context) => context.deps.archive !== undefined,
  tool_execution: (context) => context.deps.runTool !== undefined,
  ledger: (context) => context.deps.ledgerPath !== undefined,
  compaction: (context) => context.deps.compaction !== undefined,
  threads: (context) => context.deps.threads !== undefined,
  autonomy: (context) => context.engine !== undefined && context.deps.autonomy.status(context.engine.characterName) !== undefined,
  schedules: (context) => context.deps.triggers !== undefined,
  keepalive: (context) => context.deps.keepalive !== undefined,
  session_activation: (context) => context.deps.activate !== undefined,
};

export function runRegisteredOperation<N extends OperationName>(
  name: N,
  context: CommandOperationContext,
  args: unknown,
): OperationResult<N> | Promise<OperationResult<N>> {
  const registration = commandOperations[name];
  if (registration.presentation.scope === "character") engineOf(context);
  for (const requirement of registration.presentation.prerequisites) {
    if (prerequisiteAvailable[requirement](context)) continue;
    if (requirement === "ledger") throw internalError(LEDGER_UNAVAILABLE);
    if (requirement === "autonomy") throw invalidRequest(`No autonomy state for character '${engineOf(context).characterName}'`);
    throw internalError(requirement === "threads" ? "thread commands need a character registry, and this one has none" : `${name} is not available in this build`);
  }
  const result = registration.invoke(context, args);
  if (TAG_CHANGES.has(name)) return announced(context, {}, result);
  return THREAD_CHANGES.has(name) ? announced(context, args, result) : result;
}

const THREAD_CHANGES: ReadonlySet<string> = new Set([
  "create_thread", "unarchive_thread", "fork_thread", "thread_home", "thread_label", "thread_purpose", "thread_pins", "thread_prompt", "thread_prompt_refresh", "thread_lock", "thread_hold", "thread_compaction", "thread_model", "thread_effort",
  "thread_tags", "thread_favorite",
]);

const TAG_CHANGES: ReadonlySet<string> = new Set(["thread_tag_rename", "thread_tag_delete"]);

async function announced<T>(context: CommandOperationContext, args: unknown, result: T | Promise<T>): Promise<T> {
  const settled = await result;
  const name = typeof args === "object" && args !== null && "name" in args && typeof args.name === "string" ? args.name : context.session.thread;
  if (name !== undefined && context.engine !== undefined) context.deps.threadsChanged?.(context.engine.characterName, name);
  return settled;
}

export function commandCatalogue(context?: CommandOperationContext) {
  return discoverOperations(commandOperations).map((operation) => ({
    ...operation,
    ...(context === undefined ? {} : { available:
      (operation.scope !== "character" || context.engine !== undefined) &&
      operation.prerequisites.every((requirement) => prerequisiteAvailable[requirement](context)) }),
  }));
}
