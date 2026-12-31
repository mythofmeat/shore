import { haltCommand } from "./halt.ts";
import { requestCatalogue } from "../operations/requests.ts";
import { compact } from "./compact.ts";
import { deleteCharacter, exportBackup, exportCharacter, importArchive, importCharacter, type ArchiveContext } from "./archive.ts";
import { usage } from "./usage.ts";
import { markReport } from "./mark_report.ts";
import { usageConfigView } from "../ledger/budget.ts";
import { describeTool, runTool } from "./run_tool.ts";
import { segments } from "./segments.ts";
import { status, errorLog } from "./status.ts";
import { statusContext } from "./status_context.ts";
import { callLog } from "./call_log.ts";
import { keepalivePingNowCommand } from "./keepalive.ts";
import { sessionActivateCommand } from "./activate.ts";
import type { OperationPrerequisite } from "../protocol/operations.ts";
import { effectiveChatModel, listModels, favoriteModel, modelInfo, modelSettings, chosenModelName, resetModel, sessionThread, setModelSetting, switchModel, effortFits, effortValue } from "./models.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/contracts.ts";
import { defineOperation, discoverOperations, type OperationPresentation, type OperationRegistry } from "../operations/registry.ts";
import type { CommandDeps, CommandSession } from "./dispatch.ts";
import { internalError, invalidRequest } from "./errors.ts";
import { characterInfo, characterPrompt, createCharacter, listCharacters, switchCharacter, type CharacterInfoContext } from "./navigation.ts";
import { discoverCharacters } from "../config/dirs.ts";
import { required } from "../util/required.ts";
import { allThreads, archiveThread, forkThread, listThreads, markRead, newThread, switchThread, unarchiveThread, threadLabel, threadModel, threadEffort, threadHide, threadPin, threadProject } from "./threads.ts";
import { projectModelOf, threadModelOf, threadsTheCharacterSees } from "../engine/threads.ts";
import { findProject, readProjects, type ProjectRecord } from "../engine/projects.ts";
import { addReminder, cancelReminder, createProject, editReminder, editProject, listReminders, listProjects, renameProjectFolder, type ProjectsContext } from "./projects.ts";
import { archiveWithSignal, threadContext, threadListingContext } from "./thread_context.ts";
import { contextUse, refreshThreadPrompt, threadPrompt, type ThreadPromptContext } from "./thread_prompt.ts";
import { alt, deleteMessages, edit, get, historyPage, injectSystem, listAlternatives, log, recentMessages } from "./conversation.ts";
import { purge, type PurgeContext } from "./purge.ts";
import { forgetLiveRows, refreshHistoryIndex, scrubHistoryIndex, withHistoryIndexLock } from "../memory/history_index.ts";
import { claudeConfigDirs } from "../ledger/plan_limits.ts";
import { sharedAgyConnection } from "../llm/providers/agy_connection.ts";
import { hostZone } from "../ledger/zoned.ts";
import { listMarks, mark, unmark, type MarkContext } from "./marks.ts";
import { workspaceTurnsFor, type WorkspaceTurns } from "../tools/workspace_turns.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { config, configCheck, configSchemaCommand, configReload, tools } from "./config.ts";
import { listTexts } from "../texts/listing.ts";
import { markTextsSeen, seenWordings } from "../texts/seen.ts";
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

const LEDGER_UNAVAILABLE = "Usage reports require a configured usage ledger";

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
    warmedAt: (thread) => context.deps.keepalive?.keepalive.warmedAt(character, thread),
    threads: registry.listThreads(character),
    now: context.deps.now ?? Date.now,
  };
}

function workspaceTurnsOf(context: CommandOperationContext): WorkspaceTurns {
  const character = engineOf(context).characterName;
  return workspaceTurnsFor(context.session.config.dirs, character, characterWorkspace(context.session.config, character));
}

function characterInfoContext(context: CommandOperationContext): CharacterInfoContext {
  return {
    configDir: context.session.config.dirs.config,
    dataDir: context.session.dataDir,
    active: context.engine?.characterName,
    workspaceFor: (name) => characterWorkspace(context.session.config, name),
    threadsOf: (name) => threadsTheCharacterSees(context.deps.threads?.listThreads(name) ?? []).map((thread) => thread.id),
  };
}

function purgeContext(context: CommandOperationContext): PurgeContext {
  const engine = engineOf(context);
  const { registry, character } = threadContext(context.deps, engine);
  const records = registry.listThreads(character);
  const progress = context.deps.historyIndex?.progressFor(character);
  return {
    engine,
    threads: records.filter((record) => record.archived === undefined).map((record) => record.id),
    archived: records.filter((record) => record.archived !== undefined).map((record) => record.id),
    engineFor: async (thread) => await registry.getOrCreate(character, thread),
    turns: workspaceTurnsOf(context),
    data: context.session.dataDir,
    character,
    captures: context.deps.callStore,
    claudeConfigDirs,
    agy: { get path() { return sharedAgyConnection().paths.sessions; }, end: (id) => { sharedAgyConnection().end(id); } },
    ...(progress === undefined ? {} : { refreshIndex: async (rewritten) => {
      await withHistoryIndexLock(progress.indexPath, async () => {
        forgetLiveRows(progress.indexPath, rewritten);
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

async function withIndexHeld<T>(context: CommandOperationContext, run: () => Promise<T>): Promise<T> {
  const character = engineOf(context).characterName;
  const indexPath = context.deps.historyIndex?.progressFor?.(character)?.indexPath;
  try {
    return indexPath === undefined ? await run() : await withHistoryIndexLock(indexPath, run);
  } finally {
    context.deps.historyIndex?.noteMutation?.(character);
  }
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

function projectsContext(context: CommandOperationContext): ProjectsContext {
  const { registry, character } = threadContext(context.deps, engineOf(context), context.session.signal);
  return {
    data: context.session.dataDir,
    character,
    resolveFiles: async (files) => registry.resolveProjectFiles === undefined ? [...files] : await registry.resolveProjectFiles(character, files, false),
    threads: {
      listed: () => registry.listThreads(character),
      archive: async (project) => await withIndexHeld(context, async () => await registry.archiveProjectThreads(character, [project])),
      unarchive: async (project, archived) => await withIndexHeld(context, async () => await registry.unarchiveProjectThreads(character, project, archived)),
    },
    changed: (what) => { context.deps.characterChanged?.(character, what); },
    now: context.deps.now,
  };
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
const reminderPresentation = { category: "Reminders", scope: "character", prerequisites: ["threads"], effects: ["read"], confirmation: "none" } as const;
const modelPresentation = { category: "Models", scope: "optional_character", prerequisites: [], effects: ["read"], confirmation: "none" } as const;
const modelTargetFields = {
  name: { label: "Model", choices: "models", hint: "Omit for the active model; do not combine with role selectors" },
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
const credentialField = { label: "Key or login", hint: "Credential name from `shore provider show <provider>` (Claude logins also accept email)" } as const;
const secretField = { label: "API key", hint: "Stored securely on the daemon; write-only", secret: true } as const;
const noCheck = { label: "Skip validation", hint: "Save the key without testing it against the provider" } as const;
const threadPresentation = {
  category: "Threads", scope: "character", prerequisites: ["threads"], effects: ["read"], confirmation: "none",
} as const;
const threadName = { label: "Thread", choices: "threads" } as const;
const projectField = { label: "Project", hint: "Project ID from list_projects" } as const;
const projectModelField = (hint: string) => ({ label: "Chat model", choices: "models", hint: `Default chat model for threads in this project; ${hint}` } as const);

const projectEffortField = (hint: string) => ({ label: "Reasoning effort", hint: `Default reasoning effort for threads in this project; ${hint}` } as const);

function withProjectChoices<T extends { model?: string | null; include_hidden?: boolean | null; effort?: string | null }>(session: CommandSession, args: T, saved?: ProjectRecord): T {
  const chosen = chosenModelName(session, args);
  const asked = args.effort?.trim() ?? "";
  const named = chosen === undefined ? args : { ...args, model: chosen };
  const model = args.model === undefined ? saved?.chat_model : chosen;
  if (asked !== "") return { ...named, effort: effortValue(session, model, asked, "project") };
  const kept = args.model === undefined || args.effort !== undefined ? undefined : saved?.reasoning_effort;
  return kept === undefined || effortFits(session, model, kept) ? named : { ...named, effort: null };
}
const conversationPresentation = {
  category: "Conversation", scope: "character", prerequisites: [], effects: ["read"], confirmation: "none",
} as const;
const messageRef = { label: "Message reference", hint: "Message ID, 1-based index, negative index from the end, or last" } as const;
const historyFields = {
  turns: { label: "Recent turns", hint: "Defaults to 64; takes precedence over messages" },
  count: { label: "Messages", hint: "Maximum messages to return (tool loops count as one); ignored if turns is set" },
  role: { label: "Role filter" },
  segment: { label: "Segment", hint: "A segment's index; omit for the current context" },
} as const;

export const commandOperations: OperationRegistry<CommandOperationContext> = {
  export_character: register("export_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["read", "workspace_write"], label: "Export character", fields: {
    character: { label: "Character", choices: "characters" },
    output: { label: "Output path on daemon host", hint: "Absolute path for the export file (parent directory must exist; will not overwrite). Omit to download via /api/transfers/<transfer>." },
  }, policies: [{ condition: { kind: "absent", field: "output" }, effects: ["read"], confirmation: "none" }] }, (context, args) => exportCharacter(archiveContext(context), args)),
  export_backup: register("export_backup", { ...characterPresentation, prerequisites: ["archive"], label: "Export full backup", fields: {
    base: { label: "Previous backup", hint: "Transfer ID of an uploaded manifest.json from a previous backup for incremental export." },
    include_secrets: { label: "Include API keys", hint: "Omitted by default; when enabled, stored API keys and .env are included in plain text" },
  } }, (context, args) => exportBackup(archiveContext(context), args)),
  import_archive: register("import_archive", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], label: "Import uploaded archive", fields: {
    transfer: { label: "Upload", hint: "Transfer ID from /api/transfers containing a character export or backup. Existing characters and files are preserved." },
  } }, (context, args) => importArchive(archiveContext(context), args)),
  import_character: register("import_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], label: "Import character", fields: {
    archive: { label: "Archive path on daemon host", hint: "Absolute path to a character export archive. Existing characters are not overwritten." },
  } }, (context, args) => importCharacter(archiveContext(context), args)),
  delete_character: register("delete_character", { ...characterPresentation, prerequisites: ["archive"], effects: ["workspace_write", "history_write", "config_write", "runtime_write"], confirmation: "delete", label: "Delete character", fields: {
    character: { label: "Character", choices: "characters" }, confirm: { label: "Repeat character name", hint: "Deletion permanently removes the character's workspace, configuration, history, usage records, and cached data." },
    archive: { label: "Backup archive path", hint: "Optional absolute path on the daemon host to export before deleting. Deletion is aborted if export fails." },
  } }, (context, args) => deleteCharacter(archiveContext(context), args)),
  usage: register("usage", { category: "Usage", scope: "optional_character", prerequisites: ["ledger"], effects: ["read"], confirmation: "none", label: "Usage report", fields: {
    last: { label: "Period", hint: "today, week, month, all, or a duration such as 4h, 7d, 2w, 1M; omit for the current budget window or today" },
    character: { label: "Character filter", choices: "characters", hint: "Omit for all characters, including when a conversation is selected" },
    provider: { label: "Provider filter", choices: "providers" }, api_key: { label: "API key name", hint: "Configured name, not a credential; unknown matches older records" },
    model: { label: "Model filter", hint: "Ledger model ID" }, call_type: { label: "Call type", hint: "For example message, tool_loop, or wake" },
    group_by: { label: "Group by" }, budget: { label: "Budgets only", hint: "Reports configured budget scopes independently of the report filters; takes precedence over other modes" },
    anomalies: { label: "Cache anomalies", hint: "Covers the last 7 days unless a period is given; exports and grouping take precedence" },
    export_csv: { label: "Export CSV", hint: "Full filtered ledger; takes precedence over grouping and anomalies" }, export_tsv: { label: "Export TSV", hint: "Full filtered ledger; takes precedence over CSV" },
  } }, ({ session, deps }, args) => {
    const chatModel = args.budget === true ? effectiveChatModel(session.config, session.characterName, sessionThread(session)) : undefined;
    const agyPlanLimits = args.budget === true
      ? chatModel?.sdk === "agy" ? { model: chatModel.modelId } : undefined
      : runsOnAgy(session.config) ? {} : undefined;
    return usage({ ledger: required(deps.ledgerPath), nanoGptSubscription: () => reportedNanoGptSubscription(session.config), usage: usageConfigView(session.config.app), callStore: deps.callStore, claudePlanLimits: chatModel?.sdk === "claude_agent", agyPlanLimits, dataDir: session.dataDir }, args);
  }),
  mark_report: register("mark_report", { category: "Usage", scope: "optional_character", prerequisites: ["ledger"], effects: ["read"], confirmation: "none", label: "Reply feedback report", fields: {
    last: { label: "Period", hint: "today, week, month, all, or a duration such as 4h, 7d, 2w, 1M; omit for all time" },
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
  compact: register("compact", { category: "Memory", scope: "character", prerequisites: ["compaction"], effects: ["history_write", "workspace_write", "provider_call"], confirmation: "archive", label: "Compact thread", fields: {
    dry_run: { label: "Preview only", hint: "Shows how many turns would be compacted, without compacting them" },
    keep_turns: { label: "Retain recent turns", hint: "Number of recent turns to keep (0 keeps none; omit for default)" },
    handover: { label: "Generate handover", hint: "Set to false to archive older turns without one" },
    focus: { label: "Focus", multiline: true, hint: "Optional topics to emphasize in the handover" },
  }, policies: [
    { condition: { kind: "equals", field: "dry_run", value: true }, effects: ["read"], confirmation: "none" },
    { condition: { kind: "equals", field: "handover", value: false }, effects: ["history_write", "workspace_write"], confirmation: "archive" },
  ] }, (context, args) => {
    const engine = engineOf(context);
    const compaction = context.deps.compaction;
    if (compaction === undefined) throw internalError("compact is not available in this build");
    return compact(engine, { ...compaction, config: context.session.config, signal: context.session.signal }, args);
  }),
  segments: register("segments", { category: "Memory", scope: "character", prerequisites: [], effects: ["history_write"], confirmation: "none", label: "Inspect and manage segments", fields: {
    action: { label: "Segment action", hint: "Omit to list segments; inspection and edits require an index, find requires message ids" },
    index: { label: "Segment index", hint: "Segment index (for handover, omit to target the current thread handover)" },
    value: { label: "Label, note or handover", multiline: true, hint: "Text for label, note, or handover (empty or null clears the value)" },
    msg_ids: { label: "Message IDs", hint: "Message IDs to locate across all threads and segments (for find)" },
    thread: { label: "Thread", choices: "threads", hint: "Target thread (omit for the active thread)" },
    auto: { label: "Auto-generate label", hint: "Generate a label using a model (skips segments that already have a label)" },
    replace: { label: "Overwrite existing label", hint: "Used with auto" },
    model: { label: "Model", choices: "models", hint: "Model to use with auto (omit for thread chat model)" },
  }, policies: [
    { condition: { kind: "absent", field: "action" }, effects: ["read"], confirmation: "none" },
    ...([null, "list", "show", "find"] as const).map((value) => ({ condition: { kind: "equals" as const, field: "action", value }, effects: ["read" as const], confirmation: "none" as const })),
  ] }, async (context, args) => {
    const compaction = context.deps.compaction;
    const character = engineOf(context).characterName;
    const result = await segments(context.session.dataDir, character, engineOf(context).thread, args, context.deps.historyIndex,
      compaction?.label === undefined ? undefined : { env: compaction.handover.env, generate: compaction.label, config: context.session.config });
    if ("handover" in result) (await context.deps.threads?.getOrCreate(character, result.thread))?.broadcastHistory();
    return result;
  }),
  status: register("status", { ...diagnosticPresentation, label: "System status", fields: {} },
    (context) => status(statusContext(engineOf(context), context.session, context.deps))),
  error_log: register("error_log", { ...diagnosticPresentation, label: "Errors and key fallbacks", fields: { count: diagnosticCount } },
    (context, args) => errorLog(statusContext(engineOf(context), context.session, context.deps), args)),
  call_log: register("call_log", { ...diagnosticPresentation, label: "Inspect model calls", fields: {
    id: { label: "Call ID", hint: "Omit to list recent calls" }, count: storedDiagnosticCount,
    call_type: { label: "Call type", hint: "Filter the listing by its ledger call type" },
    character: { label: "Call character filter", choices: "characters", hint: "Optional listing filter; defaults to the selected character" },
    diff: { label: "Compare calls", hint: "Compare the chosen call with its previous call or an explicit comparison ID" },
    against: { label: "Compare against call ID" }, wire: { label: "Include full HTTP bodies", hint: "Inspect captured request/response bodies and redacted headers" },
  } }, (context, args) => callLog({ characterName: engineOf(context).characterName, callStore: context.deps.callStore }, args)),
  list_reminders: register("list_reminders", { ...reminderPresentation, label: "List reminders", fields: {} },
    (context) => listReminders(projectsContext(context))),
  add_reminder: register("add_reminder", { ...reminderPresentation, label: "Schedule reminder", effects: ["runtime_write"], fields: {
    when: { label: "When", hint: "When it comes due: a local time ('18:00', 'tomorrow 9:00', '2026-12-24 08:00'), 'in 2h', or an ISO instant" },
    note: { label: "Note", multiline: true, hint: "What the character is told when the reminder comes due" },
    every: { label: "Repeats every", hint: "Optional interval such as 30m, 2h, 1d or 1w" },
    project: { label: "Project", hint: "Optional project name or ID the wake thread belongs to" },
    check: { label: "Check", hint: "Optional command run first; wakes only if it prints output" },
    cwd: { label: "Check folder", hint: "Optional workspace folder the check runs in" },
  } }, async (context, args) => await addReminder(projectsContext(context), args)),
  cancel_reminder: register("cancel_reminder", { ...reminderPresentation, label: "Cancel reminder", effects: ["runtime_write"], fields: { id: { label: "Reminder", hint: "Reminder ID" } } },
    async (context, args) => await cancelReminder(projectsContext(context), args)),
  edit_reminder: register("edit_reminder", { ...reminderPresentation, label: "Change reminder", effects: ["runtime_write"], fields: {
    id: { label: "Reminder", hint: "Reminder ID" },
    when: { label: "When", hint: "Next time it is due: a local time ('18:00', 'tomorrow 9:00', '2026-12-24 08:00'), 'in 2h', or an ISO instant; omit to keep" },
    note: { label: "Note", multiline: true, hint: "What the character is told when it comes due; omit to keep" },
    every: { label: "Repeats every", hint: "Interval such as 30m, 2h, 1d or 1w; empty makes it one-shot; omit to keep" },
    project: { label: "Project", hint: "Project name or ID the wake thread belongs to; empty for no project; omit to keep" },
    check: { label: "Check", hint: "Command run first; wakes only on output; empty removes it; omit to keep" },
    cwd: { label: "Check folder", hint: "Workspace folder the check runs in; empty for the workspace root; omit to keep" },
  } }, async (context, args) => await editReminder(projectsContext(context), args)),
  halt: register("halt", { category: "Application", scope: "global", prerequisites: [], effects: ["runtime_write"], confirmation: "none", label: "Halt or resume daemon", fields: {
    on: { label: "Halted", hint: "When true, aborts in-flight model calls and pauses new calls and reminders until false; omit to check status" },
  }, policies: [{ condition: { kind: "absent", field: "on" }, effects: ["read"], confirmation: "none" }] }, (context, args) => haltCommand(context.deps.halt, args, context.deps.now?.())),
  running: register("running", { ...diagnosticPresentation, scope: "global", label: "List running work", fields: {} }, ({ deps }) => {
    if (deps.running === undefined) throw internalError("running work is not tracked by this daemon");
    return { work: deps.running().work };
  }),
  keepalive_ping_now: register("keepalive_ping_now", { ...diagnosticPresentation, prerequisites: ["keepalive"], label: "Send cache keepalive ping", effects: ["runtime_write", "provider_call"], fields: {} },
    (context) => keepalivePingNowCommand(engineOf(context).characterName, { ...required(context.deps.keepalive), config: context.session.config, dataDir: context.session.dataDir })),
  session_activate: register("session_activate", { ...diagnosticPresentation, prerequisites: ["keepalive", "session_activation"], label: "Start keepalive", effects: ["runtime_write", "provider_call"], fields: {} },
    (context) => sessionActivateCommand(engineOf(context).characterName, { ...required(context.deps.keepalive), ...required(context.deps.activate), config: context.session.config, dataDir: context.session.dataDir, ...(context.deps.now === undefined ? {} : { now: context.deps.now }) })),

  list_models: register("list_models", { ...modelPresentation, scope: "global", label: "Browse models", fields: { include_hidden: modelHiddenField, favorites_only: { label: "Favorites only" } } },
    ({ session }, args) => listModels(session, args)),
  favorite_model: register("favorite_model", { ...modelPresentation, scope: "global", label: "Favorite model", effects: ["model_selection"], fields: { name: { ...modelTargetFields.name, hint: "The model whose favorite status will change" }, favorite: { label: "Favorite", hint: "Omit to toggle; explicit true/false avoids toggling twice" } } },
    ({ session }, args) => favoriteModel(session, args)),
  model_info: register("model_info", { ...modelPresentation, label: "Inspect model", fields: modelTargetFields },
    ({ session }, args) => modelInfo(session, args)),
  switch_model: register("switch_model", { ...modelPresentation, label: "Select model", effects: ["model_selection", "config_write"], fields: { ...modelTargetFields, name: { ...modelTargetFields.name, hint: "Model to select. Chat selection sets the character's model, which every thread without its own model uses; roles write global configuration." }, include_hidden: modelHiddenField, effort: { label: "Reasoning effort", hint: "Saved with the model as the character's setting for it; null clears the saved one, and omitting it leaves that as it is" } } },
    ({ session }, args) => switchModel(session, args)),
  reset_model: register("reset_model", { ...modelPresentation, label: "Reset model selection", effects: ["model_selection", "config_write"], fields: {} },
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
    ({ session, deps }) => tools(session, (deps.runTool?.mcpTools(session.config.app.mcp) ?? []).map((tool) => tool.full_name))),
  texts: register("texts", { ...configPresentation, label: "List prompt templates", fields: {} },
    ({ session }) => listTexts(session.config, seenWordings(session.config.dirs.data))),
  texts_seen: register("texts_seen", { ...configPresentation, label: "Acknowledge prompt template changes", effects: ["runtime_write"], fields: {} },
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
    name: { label: "Name", hint: "Preset name (e.g. openrouter) or custom provider name with sdk and base_url" },
    sdk: { label: "SDK", hint: "Omit to use preset default" },
    base_url: { label: "Base URL", hint: "Omit to use preset default" },
    no_auth: { label: "No authentication", hint: "For endpoints that do not require an API key (e.g. local model servers)" },
    discover: { label: "Discover models", hint: "Enabled by default" },
  } }, (context, args) => addProvider(adminContext(context), args)),
  update_provider: register("update_provider", { ...providerWrite, label: "Update provider", fields: {
    provider: providerField, enabled: { label: "Enabled" }, sdk: { label: "SDK", hint: "Set null to reset to default" },
    base_url: { label: "Base URL", hint: "Set null to reset to default" }, discover: { label: "Discover models" },
    ignore_models: { label: "Ignored models", hint: "Glob patterns; prefix with ! to re-include a model" }, subscription: { label: "Billed as a subscription" },
    no_auth: { label: "No authentication" }, shore_bash: { label: "Use Shore's bash" }, setting: { label: "Model setting", hint: "Default setting for this provider's models, such as max_output_tokens" },
    value: { label: "Setting value", hint: "Set null to clear" },
  } }, (context, args) => updateProvider(adminContext(context), args)),
  remove_provider: register("remove_provider", { ...providerWrite, confirmation: "delete", label: "Remove provider", fields: { provider: providerField } },
    (context, args) => removeProvider(adminContext(context), args)),
  add_credential: register("add_credential", { ...providerWrite, effects: ["config_write", "provider_call"], label: "Add API key", fields: {
    provider: providerField, name: { label: "Key name", hint: "Defaults to default, then key2, key3…" }, secret: secretField,
    env: { label: "Environment variable", hint: "Environment variable name on the daemon host holding the API key" },
    no_check: noCheck,
  }, policies: [{ condition: { kind: "equals", field: "no_check", value: true }, effects: ["config_write"], confirmation: "none" }] }, (context, args) => addCredential(adminContext(context), args)),
  update_credential: register("update_credential", { ...providerWrite, label: "Update credential", fields: {
    provider: providerField, credential: credentialField, enabled: { label: "Enabled" }, rename: { label: "New name" },
    secret: { ...secretField, label: "Replacement key" }, warn_on_fallback: { label: "Warn on fallback" }, no_check: noCheck,
  } }, (context, args) => updateCredential(adminContext(context), args)),
  remove_credential: register("remove_credential", { ...providerWrite, confirmation: "delete", label: "Remove credential", fields: { provider: providerField, credential: credentialField } },
    (context, args) => removeCredential(adminContext(context), args)),
  test_credential: register("test_credential", { ...providerPresentation, effects: ["provider_call"], label: "Test credential", fields: { provider: providerField, credential: credentialField } },
    (context, args) => testCredential(adminContext(context), args)),
  order_credentials: register("order_credentials", { ...providerWrite, label: "Order API keys", fields: {
    provider: providerField, order: { label: "Order", hint: "Ordered list of key names; omitted keys retain their relative order afterward" },
  } }, (context, args) => orderCredentials(adminContext(context), args)),
  select_credential: register("select_credential", { ...providerWrite, label: "Pin credential", fields: {
    provider: providerField, credential: { ...credentialField, hint: "Set null to restore automatic credential selection" },
  } }, (context, args) => selectCredential(adminContext(context), args)),
  set_credential_limit: register("set_credential_limit", { ...providerWrite, label: "Set credential limit", fields: {
    provider: providerField, credential: credentialField, cost_usd: { label: "Limit (USD)", hint: "Maximum spend for an API key; null removes the limit" },
    period: { label: "Period", hint: "hour, day, week, or month; defaults to month" },
  } }, (context, args) => setCredentialLimit(adminContext(context), args)),
  start_sign_in: register("start_sign_in", { ...providerPresentation, effects: ["runtime_write"], label: "Start sign-in", fields: {
    provider: providerField, credential: { label: "Login", hint: "Existing login name, or name for a new login (defaults to account email)" },
    add: { label: "New login", hint: "Create a new login instead of re-authenticating an existing one" },
  } }, (context, args) => startSignIn(adminContext(context), args)),
  finish_sign_in: register("finish_sign_in", { ...providerWrite, label: "Complete sign-in", fields: {
    provider: providerField, credential: { label: "Login", hint: "Login name returned by start_sign_in" },
    code: { label: "Code", hint: "Authorization code from the sign-in page", secret: true },
  } }, (context, args) => finishSignIn(adminContext(context), args)),
  cancel_sign_in: register("cancel_sign_in", { ...providerPresentation, effects: ["runtime_write"], label: "Cancel sign-in", fields: {
    provider: providerField, credential: { label: "Login", hint: "Login name returned by start_sign_in" },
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
  recent_messages: register("recent_messages", { ...conversationPresentation, prerequisites: ["threads"], label: "Read the latest turns of every thread", fields: {
    turns: { label: "Recent turns", hint: "Across every thread together; defaults to 64" },
    role: historyFields.role,
  } }, async (context, args) => {
    const { registry, character } = threadContext(context.deps, engineOf(context));
    return await recentMessages(context.session.dataDir, character, registry.listThreads(character), args);
  }),
  get: register("get", { ...conversationPresentation, label: "Inspect message", fields: { ref: messageRef, role: historyFields.role } },
    (context, args) => get(engineOf(context), args)),
  edit: register("edit", { ...conversationPresentation, label: "Edit message", effects: ["history_write"], fields: { ref: messageRef, content: { label: "Message text", multiline: true } } },
    (context, args) => edit(engineOf(context), args, workspaceTurnsOf(context))),
  delete: register("delete", { ...conversationPresentation, label: "Delete messages", effects: ["history_write", "workspace_write"], confirmation: "delete", fields: { refs: { label: "Message references", hint: "One reference or a collection; each selected turn includes its tool loop" } } },
    (context, args) => deleteMessages(engineOf(context), args, workspaceTurnsOf(context))),
  purge: register("purge", { ...conversationPresentation, prerequisites: ["threads"], label: "Purge", effects: ["history_write", "workspace_write"], confirmation: "delete", fields: {
    refs: { label: "Message references", hint: "Message references to purge (includes associated tool calls and replies)" },
    segment: { label: "Segment", hint: "Segment index in this thread to purge completely" },
    since: { label: "Since", hint: "Timestamp; purges all messages from this time onward across all threads" },
    thread: { label: "Thread", choices: "threads", hint: "Target thread for refs or segment (omit for active thread)" },
    dry_run: { label: "Dry run", hint: "Preview what would be purged without deleting anything" },
  }, policies: [{ condition: { kind: "equals", field: "dry_run", value: true }, effects: ["read"], confirmation: "none" }] }, (context, args) => purge(purgeContext(context), args)),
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
    phrase: { label: "Phrase", hint: "Specific phrase from the reply to mark instead of the entire reply" },
    reason: { label: "Reason", multiline: true, hint: "Optional explanation" },
    tags: { label: "Reason tags", hint: "Tags from marks.like_tags for a like or marks.dislike_tags for a dislike in your config; optional" },
  } }, async (context, args) => noted(context, await mark(markContext(context), args))),
  unmark: register("unmark", { ...conversationPresentation, label: "Remove a mark", effects: ["history_write"], fields: {
    ref: { ...messageRef, hint: "A reply's message ID or index, including replies in segments; omit for the latest reply" },
    position: { label: "Attempt", hint: "One-based attempt of the reply; omit for the one shown" },
    phrase: { label: "Phrase", hint: "Marked phrase to remove; omit to remove the reply-level mark" },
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
    fields: { name: { label: "Character name" }, prompt: { label: "System prompt", multiline: true } },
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
    fields: { name: { label: "Character", choices: "characters" }, thread: { label: "Thread", hint: "Omit for the most recently active thread" } },
  }, ({ session, engine, deps }, args) => switchCharacter(session.config.dirs.config, engine?.characterName ?? session.characterName, args, (name) => deps.threads?.listThreads(name) ?? [])),
  character_info: register("character_info", {
    ...characterPresentation, label: "Inspect character", scope: "character",
    fields: { name: { label: "Character", choices: "characters", hint: "Omit for the selected character" } },
  }, (context, args) => characterInfo(characterInfoContext(context), args)),
  character_prompt: register("character_prompt", {
    ...characterPresentation, label: "Read or update character prompt", scope: "character", effects: ["workspace_write"],
    fields: { name: { label: "Character", choices: "characters", hint: "Omit for the selected character" }, content: { label: "Prompt content", multiline: true } },
  }, (context, args) => characterPrompt(characterInfoContext(context), args)),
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
      auto_label: { label: "Name from first message", hint: "Auto-generate thread title from the first message if no label is provided" },
      project: { ...projectField, hint: "Project ID (omit for none)" },
      model: { label: "Chat model", choices: "models" }, include_hidden: modelHiddenField,
    },
  }, async (context, args) => newThread(await threadListingContext(context.deps, engineOf(context), context.session), { ...args, model: chosenModelName(context.session, args) })),
  archive_thread: register("archive_thread", {
    ...threadPresentation, label: "Archive thread", effects: ["history_write"], confirmation: "archive",
    fields: {
      name: { ...threadName, hint: "One thread, or several to archive together" },
      exclude: { label: "Exclude from search", hint: "Exclude all segments of the archived threads from character search" },
    },
  }, async (context, args) => await withIndexHeld(context, async () => await archiveThread(await threadListingContext(context.deps, engineOf(context), context.session), args))),
  all_threads: register("all_threads", {
    ...threadPresentation, scope: "global", label: "List all threads", fields: {},
  }, async ({ session, deps }) => await allThreads(required(deps.threads), session.dataDir, discoverCharacters(session.config.dirs.config))),
  unarchive_thread: register("unarchive_thread", {
    ...threadPresentation, label: "Unarchive thread", effects: ["history_write"],
    fields: { name: threadName },
  }, async (context, args) => {
    const listed = async () => await threadListingContext(context.deps, engineOf(context), context.session);
    await withIndexHeld(context, async () => await unarchiveThread(await listed(), args));
    return listThreads(await listed());
  }),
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
  thread_label: register("thread_label", {
    ...threadPresentation, label: "Label thread", effects: ["history_write"],
    fields: { name: threadName, label: { label: "Label", hint: "Leave empty to clear" }, auto: { label: "Auto-generate label", hint: "Generate a title from recent turns using the thread's chat model" } },
  }, async (context, args) => threadLabel(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_prompt: register("thread_prompt", {
    ...threadPresentation, label: "Show thread prompt", fields: { name: threadName },
  }, async (context, args) => threadPrompt(threadPromptContext(context), args)),
  context_use: register("context_use", {
    ...threadPresentation, label: "Show thread context usage", fields: {},
  }, async (context) => await contextUse(threadPromptContext(context), engineOf(context))),
  thread_prompt_refresh: register("thread_prompt_refresh", {
    ...threadPresentation, label: "Refresh thread prompt", effects: ["history_write"],
    fields: { name: threadName },
  }, async (context, args) => refreshThreadPrompt(threadPromptContext(context), args)),
  thread_pin: register("thread_pin", {
    ...threadPresentation, label: "Pin thread", effects: ["history_write"],
    fields: { name: threadName, pinned: { label: "Pinned", hint: "Keep thread pinned at the top of the list" } },
  }, async (context, args) => threadPin(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_hide: register("thread_hide", {
    ...threadPresentation, label: "Hide thread", effects: ["history_write"],
    fields: { name: threadName, hidden: { label: "Hidden", hint: "Keep thread out of the web sidebar; it is listed on the Hidden page instead" } },
  }, async (context, args) => threadHide(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  thread_project: register("thread_project", {
    ...threadPresentation, label: "Assign thread to project", effects: ["history_write"],
    fields: { name: threadName, project: { ...projectField, hint: "Project ID (omit or leave empty to unassign)" } },
  }, async (context, args) => threadProject(await threadListingContext(context.deps, engineOf(context), context.session), args)),
  list_projects: register("list_projects", { ...threadPresentation, label: "List projects", fields: {} },
    (context) => listProjects(projectsContext(context))),
  create_project: register("create_project", {
    ...threadPresentation, label: "Create project", effects: ["history_write", "model_selection"],
    fields: {
      name: { label: "Name" }, folder: { label: "Folder", hint: "Folder name for grouping (omit for none)" },
      instructions: { label: "Instructions", multiline: true, hint: "Included in the system prompt of all threads in this project" },
      files: { label: "Files", hint: "Workspace paths or !commands included in the system prompt of all threads in this project" },
      model: projectModelField("omit to inherit character default"), include_hidden: modelHiddenField,
      effort: projectEffortField("omit to inherit character setting"),
    },
  }, async (context, args) => await createProject(projectsContext(context), withProjectChoices(context.session, args))),
  edit_project: register("edit_project", {
    ...threadPresentation, label: "Update project", effects: ["history_write", "model_selection"],
    fields: {
      id: projectField, name: { label: "Name", hint: "Omit to keep current value" },
      folder: { label: "Folder", hint: "Folder name (omit to keep current, empty to remove from folder)" },
      instructions: { label: "Instructions", multiline: true, hint: "Omit to keep current; empty clears instructions" },
      files: { label: "Files", hint: "Replacement file list (omit to keep current)" },
      model: projectModelField("omit to keep current; empty inherits character default"), include_hidden: modelHiddenField,
      effort: projectEffortField("omit to keep current, unless a new model doesn't support it; empty inherits character setting"),
      archived: { label: "Archived", hint: "Archive the project and every thread in it, or bring back the project and the threads archived with it" },
    },
  }, async (context, args) => {
    const projects = projectsContext(context);
    return await editProject(projects, withProjectChoices(context.session, args, findProject(readProjects(projects.data, projects.character), args.id)));
  }),
  rename_project_folder: register("rename_project_folder", {
    ...threadPresentation, label: "Rename project folder", effects: ["history_write"],
    fields: {
      from: { label: "Folder", hint: "Current folder name" },
      to: { label: "New name", hint: "New folder name (existing name merges folders; empty unassigns projects)" },
    },
  }, async (context, args) => await renameProjectFolder(projectsContext(context), args)),
  thread_model: register("thread_model", {
    ...threadPresentation, label: "Set thread model", effects: ["model_selection"],
    fields: { name: threadName, model: { label: "Chat model", choices: "models", hint: "Leave empty to inherit the character default" }, include_hidden: modelHiddenField, effort: { label: "Reasoning effort", hint: "Reasoning effort supported by the model; null inherits the project or character setting, and omitting it keeps the thread's own" } },
  }, async (context, args) => {
    const model = chosenModelName(context.session, args);
    const listing = await threadListingContext(context.deps, engineOf(context), context.session);
    const asked = args.effort?.trim() ?? "";
    if (asked === "") return threadModel(listing, { ...args, model, ...(args.effort === undefined ? {} : { effort: null }) });
    const record = listing.registry.listThreads(listing.character).find((each) => each.id === args.name);
    const runs = model ?? projectModelOf(record, readProjects(context.session.dataDir, listing.character).projects)?.model;
    return threadModel(listing, { ...args, model, effort: effortValue(context.session, runs, asked, "thread") });
  }),
  thread_effort: register("thread_effort", {
    ...threadPresentation, label: "Set thread reasoning effort", effects: ["model_selection"],
    fields: { name: threadName, effort: { label: "Reasoning effort", hint: "Reasoning effort supported by the thread's model; leave empty to inherit project or character setting" } },
  }, async (context, args) => {
    const listing = await threadListingContext(context.deps, engineOf(context), context.session);
    const own = threadModelOf(listing.registry.listThreads(listing.character), args.name, readProjects(context.session.dataDir, listing.character).projects);
    const asked = args.effort?.trim() ?? "";
    const effort = asked === "" ? undefined : effortValue(context.session, own, asked, "thread");
    return threadEffort(listing, { name: args.name, ...(effort === undefined ? {} : { effort }) });
  }),
  mark_thread_read: register("mark_thread_read", {
    ...threadPresentation, label: "Mark thread read", effects: ["runtime_write"],
    fields: { name: threadName, through: { label: "Read through", hint: "Timestamp of the last read message; omit to mark all messages read" } },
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
  keepalive: (context) => context.deps.keepalive !== undefined,
  session_activation: (context) => context.deps.activate !== undefined,
};

export function needsCharacter(name: OperationName, args: unknown): boolean {
  const { scope, fields } = commandOperations[name].presentation;
  const named = "name" in fields && fields.name.choices === "characters" && (args as { name?: string } | undefined)?.name;
  return scope === "character" && !named;
}

export function runRegisteredOperation<N extends OperationName>(
  name: N,
  context: CommandOperationContext,
  args: unknown,
): OperationResult<N> | Promise<OperationResult<N>> {
  const registration = commandOperations[name];
  if (needsCharacter(name, args)) engineOf(context);
  for (const requirement of registration.presentation.prerequisites) {
    if (prerequisiteAvailable[requirement](context)) continue;
    if (requirement === "ledger") throw internalError(LEDGER_UNAVAILABLE);
    throw internalError(requirement === "threads" ? "Thread commands require a character registry" : `${name} is not available in this build`);
  }
  const result = registration.invoke(context, args);
  return THREAD_CHANGES.has(name) ? announced(context, (args as { name: string }).name, result) : result;
}

const THREAD_CHANGES: ReadonlySet<string> = new Set([
  "create_thread", "unarchive_thread", "fork_thread", "thread_label", "thread_prompt", "thread_prompt_refresh", "thread_model", "thread_effort",
  "thread_pin", "thread_hide", "thread_project",
]);

async function announced<T>(context: CommandOperationContext, thread: string, result: T | Promise<T>): Promise<T> {
  const settled = await result;
  context.deps.threadsChanged?.(engineOf(context).characterName, thread);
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
