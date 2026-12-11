import { type Static } from "typebox";
import { type Requests, Responses } from "./schema.ts";
import { Message } from "./types.ts";
import { OperationCatalogue } from "./operations/catalogue.ts";
import { ExportCharacterArgs, ImportCharacterArgs, DeleteCharacterArgs, ExportCharacterResult, ExportBackupArgs, BackupExported, ImportArchiveArgs, ArchiveImported, ImportCharacterResult, DeleteCharacterResult } from "./operations/archives.ts";
import { UsageArgs, UsageResult } from "./operations/usage.ts";
import { WakesView, SchedulePauseArgs, SchedulePauseResult, ScheduleNameArgs, ScheduleRunResult, WakeNumberArgs, WakesDone, ScheduleChangesArgs, ScheduleChangesResult } from "./operations/wakes.ts";
import { RunToolArgs, RunToolResult } from "./operations/tools.ts";
import { CompactArgs, SegmentsArgs, SegmentsResult, CompactionReport } from "./operations/segments.ts";
import { DiagnosticCountArgs, CallLogArgs, TranscriptArgs, WakeLogResult, ErrorLogResult, StatusReport } from "./operations/status.ts";
import { CallLogResult, TranscriptResult, WakeControlResult } from "./operations/calls.ts";
import { PresenceArgs, PresenceResult, HaltArgs, HaltState, KeepalivePingResult, SessionActivated } from "./operations/presence.ts";
import { ListModelsArgs, FavoriteModelArgs, ModelInfoArgs, SwitchModelArgs, ResetModelArgs, ModelSettingsArgs, SetModelSettingArgs, ModelListing, ModelFavorite, ModelInfoResult, ModelSwitchResult, ModelResetResult, ModelSettingChanged, ModelSettingsResult } from "./operations/models.ts";
import { ConfigSchemaResult, ConfigArgs, ConfigReloadArgs, ConfigResult, ConfigCheckResult, ConfigReloadResult } from "./operations/config.ts";
import { ToolAccessResult } from "./operations/tool_access.ts";
import { TextListing } from "./operations/texts.ts";
import { ProviderArgs, ProviderModelsArgs, ProviderStatus, ProviderListing, ProviderPresetListing, AddProviderArgs, UpdateProviderArgs, ProviderChanged, ProviderRemoved, AddCredentialArgs, UpdateCredentialArgs, CredentialArgs, OrderCredentialsArgs, SelectCredentialArgs, SetCredentialLimitArgs, StartSignInArgs, SignInStarted, FinishSignInArgs, SignInCancelled, CredentialTested, ProviderModelListing, ProviderRefreshed, ProvidersRefreshed } from "./operations/providers.ts";
import { ConversationLogArgs, HistoryPageArgs, GetMessageArgs, EditMessageArgs, DeleteMessagesArgs, DeleteWakeArgs, PurgeArgs, Purged, ListAlternativesArgs, SelectAlternativeArgs, InjectSystemArgs, ConversationPage, MessageEdited, MessagesDeleted, WakeDeleted, AlternativeListing, AlternativeSelected, MarkArgs, UnmarkArgs, ListMarksArgs, MarkListing, MarkChanged, MarkReportArgs, MarkReport, SystemInjected } from "./operations/messages.ts";
import { EmptyOperationArgs, NamedOperationArgs, CharacterInfoArgs, CreateThreadArgs, SwitchCharacterArgs, SwitchThreadArgs, ThreadLabelArgs, ThreadPurposeArgs, WorkspaceFileListing, ThreadPromptView, AllThreads, ThreadContextUse, ThreadPinsArgs, ThreadLockArgs, ThreadHoldArgs, ThreadTagsArgs, ThreadFavoriteArgs, ThreadTagRenameArgs, ThreadCompactionArgs, ThreadModelArgs, ThreadEffortArgs, MarkThreadReadArgs, ForkThreadArgs, CharacterListing, CharacterCreated, CharacterDetails, CharacterSelection, ThreadSelection, ThreadUnread, ThreadListing, ThreadForkResult } from "./operations/threads.ts";

export * from "./operations/catalogue.ts";
export * from "./operations/archives.ts";
export * from "./operations/usage.ts";
export * from "./operations/tools.ts";
export * from "./operations/segments.ts";
export * from "./operations/status.ts";
export * from "./operations/calls.ts";
export * from "./operations/presence.ts";
export * from "./operations/models.ts";
export * from "./operations/config.ts";
export * from "./operations/tool_access.ts";
export * from "./operations/texts.ts";
export * from "./operations/providers.ts";
export * from "./operations/messages.ts";
export * from "./operations/threads.ts";
export * from "./operations/wakes.ts";

export const operationContracts = {
  export_character: { input: ExportCharacterArgs, output: ExportCharacterResult },
  import_character: { input: ImportCharacterArgs, output: ImportCharacterResult },
  delete_character: { input: DeleteCharacterArgs, output: DeleteCharacterResult },
  export_backup: { input: ExportBackupArgs, output: BackupExported },
  import_archive: { input: ImportArchiveArgs, output: ArchiveImported },
  usage: { input: UsageArgs, output: UsageResult },
  run_tool: { input: RunToolArgs, output: RunToolResult },
  compact: { input: CompactArgs, output: CompactionReport },
  segments: { input: SegmentsArgs, output: SegmentsResult },
  status: { input: EmptyOperationArgs, output: StatusReport },
  error_log: { input: DiagnosticCountArgs, output: ErrorLogResult },
  wake_log: { input: DiagnosticCountArgs, output: WakeLogResult },
  call_log: { input: CallLogArgs, output: CallLogResult },
  transcript: { input: TranscriptArgs, output: TranscriptResult },
  wake_now: { input: EmptyOperationArgs, output: WakeControlResult },
  wakes: { input: EmptyOperationArgs, output: WakesView },
  schedule_pause: { input: SchedulePauseArgs, output: SchedulePauseResult },
  schedule_resume: { input: ScheduleNameArgs, output: WakesDone },
  schedule_run: { input: ScheduleNameArgs, output: ScheduleRunResult },
  schedule_changes: { input: ScheduleChangesArgs, output: ScheduleChangesResult },
  wake_call_off: { input: WakeNumberArgs, output: WakesDone },
  wake_stop: { input: EmptyOperationArgs, output: WakesDone },
  presence: { input: PresenceArgs, output: PresenceResult },
  halt: { input: HaltArgs, output: HaltState },
  set_dormant: { input: EmptyOperationArgs, output: WakeControlResult },
  set_active: { input: EmptyOperationArgs, output: WakeControlResult },
  keepalive_ping_now: { input: EmptyOperationArgs, output: KeepalivePingResult },
  session_activate: { input: EmptyOperationArgs, output: SessionActivated },
  discover_operations: { input: EmptyOperationArgs, output: OperationCatalogue },
  list_models: { input: ListModelsArgs, output: ModelListing },
  favorite_model: { input: FavoriteModelArgs, output: ModelFavorite },
  model_info: { input: ModelInfoArgs, output: ModelInfoResult },
  switch_model: { input: SwitchModelArgs, output: ModelSwitchResult },
  reset_model: { input: ResetModelArgs, output: ModelResetResult },
  model_settings: { input: ModelSettingsArgs, output: ModelSettingsResult },
  set_model_setting: { input: SetModelSettingArgs, output: ModelSettingChanged },
  config: { input: ConfigArgs, output: ConfigResult },
  config_check: { input: EmptyOperationArgs, output: ConfigCheckResult },
  config_schema: { input: EmptyOperationArgs, output: ConfigSchemaResult },
  config_reload: { input: ConfigReloadArgs, output: ConfigReloadResult },
  tools: { input: EmptyOperationArgs, output: ToolAccessResult },
  texts: { input: EmptyOperationArgs, output: TextListing },
  texts_seen: { input: EmptyOperationArgs, output: TextListing },
  list_providers: { input: EmptyOperationArgs, output: ProviderListing },
  list_provider_models: { input: ProviderModelsArgs, output: ProviderModelListing },
  refresh_provider_models: { input: ProviderArgs, output: ProviderRefreshed },
  refresh_all_provider_models: { input: EmptyOperationArgs, output: ProvidersRefreshed },
  provider_detail: { input: ProviderArgs, output: ProviderStatus },
  provider_presets: { input: EmptyOperationArgs, output: ProviderPresetListing },
  add_provider: { input: AddProviderArgs, output: ProviderChanged },
  update_provider: { input: UpdateProviderArgs, output: ProviderChanged },
  remove_provider: { input: ProviderArgs, output: ProviderRemoved },
  add_credential: { input: AddCredentialArgs, output: ProviderChanged },
  update_credential: { input: UpdateCredentialArgs, output: ProviderChanged },
  remove_credential: { input: CredentialArgs, output: ProviderChanged },
  test_credential: { input: CredentialArgs, output: CredentialTested },
  order_credentials: { input: OrderCredentialsArgs, output: ProviderChanged },
  select_credential: { input: SelectCredentialArgs, output: ProviderChanged },
  set_credential_limit: { input: SetCredentialLimitArgs, output: ProviderChanged },
  start_sign_in: { input: StartSignInArgs, output: SignInStarted },
  finish_sign_in: { input: FinishSignInArgs, output: ProviderChanged },
  cancel_sign_in: { input: CredentialArgs, output: SignInCancelled },
  log: { input: ConversationLogArgs, output: ConversationPage },
  history_page: { input: HistoryPageArgs, output: ConversationPage },
  get: { input: GetMessageArgs, output: Message },
  edit: { input: EditMessageArgs, output: MessageEdited },
  delete: { input: DeleteMessagesArgs, output: MessagesDeleted },
  delete_wake: { input: DeleteWakeArgs, output: WakeDeleted },
  purge: { input: PurgeArgs, output: Purged },
  list_alternatives: { input: ListAlternativesArgs, output: AlternativeListing },
  alt: { input: SelectAlternativeArgs, output: AlternativeSelected },
  mark: { input: MarkArgs, output: MarkChanged },
  unmark: { input: UnmarkArgs, output: MarkChanged },
  marks: { input: ListMarksArgs, output: MarkListing },
  mark_report: { input: MarkReportArgs, output: MarkReport },
  inject_system: { input: InjectSystemArgs, output: SystemInjected },
  list_characters: { input: EmptyOperationArgs, output: CharacterListing },
  create_character: { input: NamedOperationArgs, output: CharacterCreated },
  switch_character: { input: SwitchCharacterArgs, output: CharacterSelection },
  character_info: { input: CharacterInfoArgs, output: CharacterDetails },
  list_threads: { input: EmptyOperationArgs, output: ThreadListing },
  all_threads: { input: EmptyOperationArgs, output: AllThreads },
  workspace_files: { input: EmptyOperationArgs, output: WorkspaceFileListing },
  switch_thread: { input: SwitchThreadArgs, output: ThreadSelection },
  create_thread: { input: CreateThreadArgs, output: ThreadListing },
  archive_thread: { input: NamedOperationArgs, output: ThreadListing },
  unarchive_thread: { input: NamedOperationArgs, output: ThreadListing },
  fork_thread: { input: ForkThreadArgs, output: ThreadForkResult },
  thread_home: { input: NamedOperationArgs, output: ThreadListing },
  thread_label: { input: ThreadLabelArgs, output: ThreadListing },
  thread_purpose: { input: ThreadPurposeArgs, output: ThreadListing },
  thread_pins: { input: ThreadPinsArgs, output: ThreadListing },
  thread_prompt: { input: NamedOperationArgs, output: ThreadPromptView },
  context_use: { input: EmptyOperationArgs, output: ThreadContextUse },
  thread_prompt_refresh: { input: NamedOperationArgs, output: ThreadPromptView },
  thread_lock: { input: ThreadLockArgs, output: ThreadListing },
  thread_hold: { input: ThreadHoldArgs, output: ThreadListing },
  thread_compaction: { input: ThreadCompactionArgs, output: ThreadListing },
  thread_tags: { input: ThreadTagsArgs, output: ThreadListing },
  thread_favorite: { input: ThreadFavoriteArgs, output: ThreadListing },
  thread_tag_rename: { input: ThreadTagRenameArgs, output: ThreadListing },
  thread_tag_delete: { input: NamedOperationArgs, output: ThreadListing },
  thread_model: { input: ThreadModelArgs, output: ThreadListing },
  thread_effort: { input: ThreadEffortArgs, output: ThreadListing },
  mark_thread_read: { input: MarkThreadReadArgs, output: ThreadUnread },
};

export const OperationResponse = Responses(operationContracts);
export type OperationResponse = Static<typeof OperationResponse>;
export type OperationRequest = Requests<typeof operationContracts>;
