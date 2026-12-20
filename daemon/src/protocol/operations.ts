import { type Static } from "typebox";
import { type Requests, Responses } from "./schema.ts";
import { Message } from "./types.ts";
import { OperationCatalogue } from "./operations/catalogue.ts";
import { ExportCharacterArgs, ImportCharacterArgs, DeleteCharacterArgs, ExportCharacterResult, ExportBackupArgs, BackupExported, ImportArchiveArgs, ArchiveImported, ImportCharacterResult, DeleteCharacterResult } from "./operations/archives.ts";
import { UsageArgs, UsageResult } from "./operations/usage.ts";
import { RunToolArgs, RunToolResult } from "./operations/tools.ts";
import { CompactArgs, SegmentsArgs, SegmentsResult, CompactionReport } from "./operations/segments.ts";
import { DiagnosticCountArgs, CallLogArgs, ErrorLogResult, RunningWorkList, StatusReport } from "./operations/status.ts";
import { CallLogResult } from "./operations/calls.ts";
import { HaltArgs, HaltState, KeepalivePingResult, SessionActivated } from "./operations/control.ts";
import { ProjectListing, ProjectEdited, CreateProjectArgs, EditProjectArgs, RenameProjectFolderArgs, ReminderListing, AddReminderArgs, CancelReminderArgs, EditReminderArgs } from "./operations/projects.ts";
import { ListModelsArgs, FavoriteModelArgs, ModelInfoArgs, SwitchModelArgs, ResetModelArgs, ModelSettingsArgs, SetModelSettingArgs, ModelListing, ModelFavorite, ModelInfoResult, ModelSwitchResult, ModelResetResult, ModelSettingChanged, ModelSettingsResult } from "./operations/models.ts";
import { ConfigSchemaResult, ConfigArgs, ConfigReloadArgs, ConfigResult, ConfigCheckResult, ConfigReloadResult } from "./operations/config.ts";
import { ToolAccessResult } from "./operations/tool_access.ts";
import { TextListing } from "./operations/texts.ts";
import { ProviderArgs, ProviderModelsArgs, ProviderStatus, ProviderListing, ProviderPresetListing, AddProviderArgs, UpdateProviderArgs, ProviderChanged, ProviderRemoved, AddCredentialArgs, UpdateCredentialArgs, CredentialArgs, OrderCredentialsArgs, SelectCredentialArgs, SetCredentialLimitArgs, StartSignInArgs, SignInStarted, FinishSignInArgs, SignInCancelled, CredentialTested, ProviderModelListing, ProviderRefreshed, ProvidersRefreshed } from "./operations/providers.ts";
import { ConversationLogArgs, HistoryPageArgs, RecentMessagesArgs, RecentMessages, GetMessageArgs, EditMessageArgs, DeleteMessagesArgs, PurgeArgs, Purged, ListAlternativesArgs, SelectAlternativeArgs, InjectSystemArgs, ConversationPage, MessageEdited, MessagesDeleted, AlternativeListing, AlternativeSelected, MarkArgs, UnmarkArgs, ListMarksArgs, MarkListing, MarkChanged, MarkReportArgs, MarkReport, SystemInjected } from "./operations/messages.ts";
import { EmptyOperationArgs, NamedOperationArgs, ArchiveThreadArgs, CreateCharacterArgs, CharacterInfoArgs, CharacterPromptArgs, CharacterPromptView, CreateThreadArgs, SwitchCharacterArgs, SwitchThreadArgs, ThreadLabelArgs, WorkspaceFileListing, ThreadPromptView, AllThreads, ThreadContextUse, ThreadHideArgs, ThreadPinArgs, ThreadProjectArgs, ThreadModelArgs, ThreadEffortArgs, MarkThreadReadArgs, ForkThreadArgs, CharacterListing, CharacterCreated, CharacterDetails, CharacterSelection, ThreadSelection, ThreadUnread, ThreadListing, ThreadForkResult } from "./operations/threads.ts";

export * from "./operations/catalogue.ts";
export * from "./operations/archives.ts";
export * from "./operations/usage.ts";
export * from "./operations/tools.ts";
export * from "./operations/segments.ts";
export * from "./operations/status.ts";
export * from "./operations/calls.ts";
export * from "./operations/control.ts";
export * from "./operations/models.ts";
export * from "./operations/config.ts";
export * from "./operations/tool_access.ts";
export * from "./operations/texts.ts";
export * from "./operations/providers.ts";
export * from "./operations/messages.ts";
export * from "./operations/threads.ts";
export * from "./operations/projects.ts";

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
  running: { input: EmptyOperationArgs, output: RunningWorkList },
  error_log: { input: DiagnosticCountArgs, output: ErrorLogResult },
  call_log: { input: CallLogArgs, output: CallLogResult },
  list_reminders: { input: EmptyOperationArgs, output: ReminderListing },
  add_reminder: { input: AddReminderArgs, output: ReminderListing },
  cancel_reminder: { input: CancelReminderArgs, output: ReminderListing },
  edit_reminder: { input: EditReminderArgs, output: ReminderListing },
  halt: { input: HaltArgs, output: HaltState },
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
  recent_messages: { input: RecentMessagesArgs, output: RecentMessages },
  get: { input: GetMessageArgs, output: Message },
  edit: { input: EditMessageArgs, output: MessageEdited },
  delete: { input: DeleteMessagesArgs, output: MessagesDeleted },
  purge: { input: PurgeArgs, output: Purged },
  list_alternatives: { input: ListAlternativesArgs, output: AlternativeListing },
  alt: { input: SelectAlternativeArgs, output: AlternativeSelected },
  mark: { input: MarkArgs, output: MarkChanged },
  unmark: { input: UnmarkArgs, output: MarkChanged },
  marks: { input: ListMarksArgs, output: MarkListing },
  mark_report: { input: MarkReportArgs, output: MarkReport },
  inject_system: { input: InjectSystemArgs, output: SystemInjected },
  list_characters: { input: EmptyOperationArgs, output: CharacterListing },
  create_character: { input: CreateCharacterArgs, output: CharacterCreated },
  switch_character: { input: SwitchCharacterArgs, output: CharacterSelection },
  character_info: { input: CharacterInfoArgs, output: CharacterDetails },
  character_prompt: { input: CharacterPromptArgs, output: CharacterPromptView },
  list_threads: { input: EmptyOperationArgs, output: ThreadListing },
  all_threads: { input: EmptyOperationArgs, output: AllThreads },
  workspace_files: { input: EmptyOperationArgs, output: WorkspaceFileListing },
  switch_thread: { input: SwitchThreadArgs, output: ThreadSelection },
  create_thread: { input: CreateThreadArgs, output: ThreadListing },
  archive_thread: { input: ArchiveThreadArgs, output: ThreadListing },
  unarchive_thread: { input: NamedOperationArgs, output: ThreadListing },
  fork_thread: { input: ForkThreadArgs, output: ThreadForkResult },
  thread_label: { input: ThreadLabelArgs, output: ThreadListing },
  thread_prompt: { input: NamedOperationArgs, output: ThreadPromptView },
  context_use: { input: EmptyOperationArgs, output: ThreadContextUse },
  thread_prompt_refresh: { input: NamedOperationArgs, output: ThreadPromptView },
  thread_pin: { input: ThreadPinArgs, output: ThreadListing },
  thread_hide: { input: ThreadHideArgs, output: ThreadListing },
  thread_project: { input: ThreadProjectArgs, output: ThreadListing },
  list_projects: { input: EmptyOperationArgs, output: ProjectListing },
  create_project: { input: CreateProjectArgs, output: ProjectListing },
  edit_project: { input: EditProjectArgs, output: ProjectEdited },
  rename_project_folder: { input: RenameProjectFolderArgs, output: ProjectListing },
  thread_model: { input: ThreadModelArgs, output: ThreadListing },
  thread_effort: { input: ThreadEffortArgs, output: ThreadListing },
  mark_thread_read: { input: MarkThreadReadArgs, output: ThreadUnread },
  mark_thread_later: { input: NamedOperationArgs, output: ThreadUnread },
};

export const OperationResponse = Responses(operationContracts);
export type OperationResponse = Static<typeof OperationResponse>;
export type OperationRequest = Requests<typeof operationContracts>;
