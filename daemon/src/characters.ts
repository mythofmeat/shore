import { shoreLog } from "./log.ts";

import {
  characterConfigDir,
  characterDataDir,
  threadDataDir,
  discoverCharacters,
} from "./config/dirs.ts";
import { toolEnabled } from "./config/app.ts";
import { ConfigError, loadCharacterConfig, type LoadedConfig } from "./config/loader.ts";
import { ConversationEngine, type HistoryListener } from "./engine/conversation.ts";
import {
  ForkBusy,
  forkThread,
  recoverForks,
  type ForkResult,
  type ForkThreadOptions,
} from "./engine/fork.ts";
import { interruptedReplyNote, replyWasInterrupted } from "./engine/interrupted_reply.ts";
import { tryBeginCompaction } from "./memory/compaction/manager.ts";
import { KeyedMutex } from "./util/keyed_mutex.ts";
import {
  archiveThread,
  createThread,
  ensureThreads,
  latestThread,
  noticeThread,
  requireArchivable,
  setAutoLabel,
  setModelLabel,
  setThreadLabel,
  setThreadModel,
  setThreadEffort,
  setThreadHidden,
  setThreadPinned,
  setThreadProject,
  unarchiveThread,
  threadRecord,
  threadRefusal,
  threadsTheCharacterSees,
  writeThreadsIndex,
  type ArchiveThreadOptions,
  type NewThread,
  type ThreadRecord,
  type ThreadsIndex,
} from "./engine/threads.ts";
import { readProjects, refuseCommandFiles, resolveProjectFiles, type ProjectRecord } from "./engine/projects.ts";
import {
  resetActivePromptSnapshotIfEmpty,
} from "./memory/deferred_edits.ts";
import { characterWorkspace } from "./tools/character_workspace.ts";
import { Texts } from "./texts/texts.ts";

export interface RuntimeReloadSummary {
  availableBefore: number;
  availableAfter: number;
  characterDiscoveryChanged: boolean;
  droppedEngines: number;
}

export type CharacterErrorKind = "not_found" | "none_available" | "ambiguous";

export class CharacterError extends Error {
  constructor(
    readonly kind: CharacterErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "CharacterError";
  }

  static #list(available: readonly string[]): string {
    return `[${available.map((n) => JSON.stringify(n)).join(", ")}]`;
  }

  static notFound(name: string, available: readonly string[]): CharacterError {
    return new CharacterError(
      "not_found",
      `character ${JSON.stringify(name)} not found (available: ${CharacterError.#list(available)})`,
    );
  }

  static noneAvailable(configDir: string): CharacterError {
    return new CharacterError(
      "none_available",
      `no characters available — create a folder for one at ${characterConfigDir(configDir, "<name>")}, ` +
        "or run: shore character new <name>",
    );
  }

  static ambiguous(available: readonly string[]): CharacterError {
    return new CharacterError(
      "ambiguous",
      `multiple characters available (${CharacterError.#list(available)}) — ` +
        "specify one with --character or SHORE_CHARACTER",
    );
  }
}

export class EngineCharacterNotFound extends Error {
  constructor(readonly character: string) {
    super(`character not found: ${character}`);
    this.name = "EngineCharacterNotFound";
  }
}

export class CharacterConfigError extends Error {
  readonly code = "invalid_request" as const;

  constructor(readonly character: string, cause: unknown) {
    const detail =
      cause instanceof ConfigError
        ? cause.display
        : cause instanceof Error
          ? cause.message
          : String(cause);
    super(`invalid config for character ${JSON.stringify(character)}: ${detail}`);
    this.name = "CharacterConfigError";
  }
}

const threadIndexMutex = new KeyedMutex();

export class CharacterRegistry {
  readonly #configDir: string;
  readonly #dataDir: string;
  readonly #onHistory: HistoryListener | undefined;
  readonly #engines = new Map<string, Promise<ConversationEngine>>();
  readonly #charConfigs = new Map<string, LoadedConfig | undefined>();
  readonly #threads = new Map<string, ThreadsIndex>();
  #available: string[] = [];
  #selected: string | undefined;
  #globalConfig: LoadedConfig;

  private constructor(
    configDir: string,
    dataDir: string,
    globalConfig: LoadedConfig,
    onHistory: HistoryListener | undefined,
  ) {
    this.#configDir = configDir;
    this.#dataDir = dataDir;
    this.#globalConfig = globalConfig;
    this.#onHistory = onHistory;
  }

  static async create(
    configDir: string,
    dataDir: string,
    globalConfig: LoadedConfig,
    onHistory?: HistoryListener,
  ): Promise<CharacterRegistry> {
    const registry = new CharacterRegistry(configDir, dataDir, globalConfig, onHistory);
    registry.#available = await registry.#scan();
    return registry;
  }

  async #scan(): Promise<string[]> {
    const found = discoverCharacters(this.#configDir);
    for (const name of found) {
      try {
        await recoverForks(this.#dataDir, name);
        await this.#withThreadIndex(name, async () =>
          this.#remember(name, await ensureThreads(this.#dataDir, name, new Date().toISOString(), true)),
        );
        await this.#archiveLeftThreads(name);
        for (const { id } of threadsTheCharacterSees(this.listThreads(name))) {
          await resetActivePromptSnapshotIfEmpty(
            characterDataDir(this.#dataDir, name),
            threadDataDir(this.#dataDir, name, id),
            id,
          );
        }
      } catch (e) {
        shoreLog.warn(
          `shore: failed to prepare character ${name}: ${String(e)}`,
        );
      }
    }
    return found;
  }

  async #archiveLeftThreads(name: string): Promise<void> {
    try {
      await this.archiveProjectThreads(name, readProjects(this.#dataDir, name).projects);
    } catch (e) {
      shoreLog.warn(`shore: failed to archive the threads left in ${name}'s archived projects: ${String(e)}`);
    }
  }

  availableCharacters(): readonly string[] {
    return this.#available;
  }

  hasCharacter(name: string): boolean {
    return this.#available.includes(name);
  }

  configProblem(name: string): CharacterConfigError | undefined {
    const config = this.#ownConfig(name);
    return config instanceof CharacterConfigError ? config : undefined;
  }

  configuredCharacters(): string[] {
    return this.#available.filter((name) => this.configProblem(name) === undefined);
  }

  threads(name: string): ThreadsIndex | undefined {
    return this.#threads.get(name);
  }

  latestThread(name: string): string {
    return latestThread(this.#dataDir, name, this.#threads.get(name));
  }

  listThreads(name: string): readonly ThreadRecord[] {
    return this.#threads.get(name)?.threads ?? [];
  }

  async getOrCreate(name: string, thread?: string): Promise<ConversationEngine> {
    if (!this.hasCharacter(name)) throw new EngineCharacterNotFound(name);

    const id = thread ?? this.latestThread(name);
    const index = this.#threads.get(name);
    if (thread !== undefined && index !== undefined && threadRecord(index, thread) === undefined) {
      throw threadRefusal("not_found", "threads_not_found", { thread: JSON.stringify(thread), character: name });
    }
    const key = engineKey(name, id);
    const existing = this.#engines.get(key);
    if (existing !== undefined) return await existing;

    const loading = this.#load(name, id);
    this.#engines.set(key, loading);
    try {
      return await loading;
    } catch (e) {
      if (this.#engines.get(key) === loading) this.#engines.delete(key);
      throw e;
    }
  }

  release(name: string): void {
    for (const key of Array.from(this.#engines.keys())) {
      if (engineCharacter(key) === name) this.#drop(key);
    }
  }

  #drop(key: string): void {
    const loading = this.#engines.get(key);
    this.#engines.delete(key);
    void loading?.then(async (engine) => { await engine.closeWhenIdle(); }, () => {});
  }

  async close(): Promise<void> {
    for (const loaded of await Promise.allSettled(this.#engines.values())) {
      if (loaded.status === "fulfilled") loaded.value.close();
    }
  }

  async #load(name: string, thread: string): Promise<ConversationEngine> {
    const engine = await ConversationEngine.load(name, this.#dataDir, this.#onHistory, thread);
    const recovered = await engine.recoverInterruptedToolLoop("Tool execution was interrupted by a Shore daemon restart before it returned a result.");
    if (replyWasInterrupted(this.#dataDir, name, thread)) await engine.appendMessage(interruptedReplyNote(new Date().toISOString()));
    if (recovered > 0) {
      shoreLog.warn(
        `shore: recovered ${String(recovered)} interrupted tool call(s) for ${name}/${thread}`,
      );
    }
    return engine;
  }

  async createThread(
    name: string,
    id: string,
    options: NewThread = {},
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () => this.#remember(name, await createThread(this.#dataDir, name, id, new Date().toISOString(), options)),
      signal,
    );
  }

  #runsCommands(name: string): boolean {
    return toolEnabled(this.effectiveConfig(name).app.tools, "bash");
  }

  async resolveProjectFiles(name: string, files: readonly string[], forCharacter: boolean, kept: readonly string[] = [], signal?: AbortSignal): Promise<string[]> {
    const workspace = characterWorkspace(this.#globalConfig, name);
    const texts = forCharacter ? workspace.texts : new Texts();
    const resolved = await resolveProjectFiles(texts, files, async (requested) =>
      await workspace.call("locateFiles", { workspaceDir: workspace.dir, files: requested, texts: texts.overrides() }, signal), workspace.promptFiles);
    if (forCharacter && !this.#runsCommands(name)) refuseCommandFiles(resolved, kept);
    return resolved;
  }

  async archiveThread(
    name: string,
    id: string,
    options: ArchiveThreadOptions = {},
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(name, async () => {
      const index = await archiveThread(this.#dataDir, name, id, options);
      this.#drop(engineKey(name, id));
      return this.#remember(name, index);
    }, signal);
  }

  async archiveThreads(name: string, ids: readonly string[], options: ArchiveThreadOptions = {}, signal?: AbortSignal): Promise<void> {
    await this.#withThreadIndex(name, async () => { requireArchivable(await ensureThreads(this.#dataDir, name, new Date().toISOString()), name, ids); }, signal);
    const at = new Date().toISOString();
    for (const id of ids) await this.archiveThread(name, id, { now: () => at, ...options });
  }

  async unarchiveThread(name: string, id: string, signal?: AbortSignal): Promise<ThreadsIndex> {
    return await this.#unarchive(name, id, false, signal);
  }

  async #unarchive(name: string, id: string, withProject: boolean, signal?: AbortSignal): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(name, async () => this.#remember(name, await unarchiveThread(this.#dataDir, name, id, new Date().toISOString(), withProject)), signal);
  }

  async archiveProjectThreads(name: string, projects: readonly ProjectRecord[]): Promise<string[]> {
    const dates = new Map(projects.map((project) => [project.id, project.archived]));
    const { threads } = await this.#withThreadIndex(name, async () => await ensureThreads(this.#dataDir, name, new Date().toISOString(), true));
    const archived: string[] = [];
    for (const { id, project } of threadsTheCharacterSees(threads)) {
      const at = dates.get(project ?? "");
      if (at === undefined) continue;
      await this.archiveThread(name, id, { now: () => at, withProject: true });
      shoreLog.info(`shore: archived ${name}/${id} with its project`);
      archived.push(id);
    }
    return archived;
  }

  async unarchiveProjectThreads(name: string, project: string, archived: string): Promise<string[]> {
    const back: string[] = [];
    for (;;) {
      const thread = this.listThreads(name).find((each) => each.project === project && each.archived === archived);
      if (thread === undefined) return back;
      const live = new Set(threadsTheCharacterSees(this.listThreads(name)).map((each) => each.id));
      const { threads } = await this.#unarchive(name, thread.id, true);
      back.push(...threadsTheCharacterSees(threads).flatMap((each) => each.project === project && !live.has(each.id) ? [each.id] : []));
    }
  }

  async forkThread(
    name: string,
    source: string,
    child: string,
    options: ForkThreadOptions = {},
    signal?: AbortSignal,
  ): Promise<ForkResult> {
    const guard = tryBeginCompaction(this.#dataDir, name);
    if (guard === undefined) {
      throw new ForkBusy(name, source, "a compaction pass holds this character");
    }
    try {
      const live = await this.getOrCreate(name, source);
      return await this.#withThreadIndex(
        name,
        async () => {
          await ensureThreads(this.#dataDir, name, new Date().toISOString());
          const result = await forkThread(this.#dataDir, name, source, child, {
            ...options,
            source: options.source ?? live,
          });
          this.#remember(name, result.index);
          return result;
        },
        signal,
      );
    } finally {
      guard.release();
    }
  }

  async setThreadLabel(
    name: string,
    id: string,
    label: string | undefined,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () =>
        this.#remember(
          name,
          await setThreadLabel(this.#dataDir, name, id, label, new Date().toISOString()),
        ),
      signal,
    );
  }

  async setModelLabel(
    name: string,
    id: string,
    label: string,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () => this.#remember(name, await setModelLabel(this.#dataDir, name, id, label, new Date().toISOString())),
      signal,
    );
  }

  async setAutoLabel(
    name: string,
    id: string,
    label: string,
  ): Promise<ThreadsIndex | undefined> {
    return await this.#withThreadIndex(name, async () => {
      const next = await setAutoLabel(this.#dataDir, name, id, label, new Date().toISOString());
      return next === undefined ? undefined : this.#remember(name, next);
    });
  }

  async setThreadModel(
    name: string,
    id: string,
    model: string | undefined,
    signal?: AbortSignal,
    effort?: string | null,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () =>
        this.#remember(
          name,
          await setThreadModel(this.#dataDir, name, id, model, new Date().toISOString(), effort),
        ),
      signal,
    );
  }

  async setThreadEffort(
    name: string,
    id: string,
    effort: string | undefined,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () =>
        this.#remember(
          name,
          await setThreadEffort(this.#dataDir, name, id, effort, new Date().toISOString()),
        ),
      signal,
    );
  }

  async setThreadPinned(name: string, id: string, pinned: boolean, signal?: AbortSignal): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(name, async () => this.#remember(name, await setThreadPinned(this.#dataDir, name, id, pinned, new Date().toISOString())), signal);
  }

  async setThreadHidden(name: string, id: string, hidden: boolean, signal?: AbortSignal): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(name, async () => this.#remember(name, await setThreadHidden(this.#dataDir, name, id, hidden, new Date().toISOString())), signal);
  }

  async setThreadProject(name: string, id: string, project: string | undefined, signal?: AbortSignal): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(name, async () => this.#remember(name, await setThreadProject(this.#dataDir, name, id, project, new Date().toISOString())), signal);
  }

  async noticeThread(name: string, id: string): Promise<void> {
    await this.#withThreadIndex(name, async () => {
      const next = await noticeThread(this.#dataDir, name, id, new Date().toISOString());
      if (next !== undefined) this.#remember(name, next);
    });
  }

  async changeThreads(
    name: string,
    change: (index: ThreadsIndex) => ThreadsIndex,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex> {
    return await this.#withThreadIndex(
      name,
      async () => {
        const next = change(await ensureThreads(this.#dataDir, name, new Date().toISOString()));
        await writeThreadsIndex(this.#dataDir, name, next);
        return this.#remember(name, next);
      },
      signal,
    );
  }

  async #withThreadIndex<T>(
    name: string,
    run: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return await threadIndexMutex.withKey(`${this.#dataDir}\u0000${name}`, async () => {
      signal?.throwIfAborted();
      return await run();
    });
  }

  #remember(name: string, index: ThreadsIndex): ThreadsIndex {
    this.#threads.set(name, index);
    return index;
  }

  effectiveConfig(name: string): LoadedConfig {
    const config = this.#ownConfig(name);
    if (config instanceof CharacterConfigError) throw config;
    return config;
  }

  #ownConfig(name: string): LoadedConfig | CharacterConfigError {
    const loaded = this.#charConfigs.get(name);
    if (loaded !== undefined) return loaded;
    try {
      const config = loadCharacterConfig(this.#globalConfig, name) ?? this.#globalConfig;
      this.#charConfigs.set(name, config);
      return config;
    } catch (error) {
      return new CharacterConfigError(name, error);
    }
  }

  setRuntimeEffectiveConfig(name: string, config: LoadedConfig): void {
    this.#charConfigs.set(name, config);
  }

  setGlobalConfig(config: LoadedConfig): void {
    this.#globalConfig = config;
    this.#charConfigs.clear();
  }

  globalConfig(): LoadedConfig {
    return this.#globalConfig;
  }

  async reloadRuntimeState(config: LoadedConfig): Promise<RuntimeReloadSummary> {
    const before = this.#available;
    const after = await this.#scan();
    const afterSet = new Set(after);

    let droppedEngines = 0;
    for (const key of Array.from(this.#engines.keys())) {
      if (!afterSet.has(engineCharacter(key))) {
        this.#drop(key);
        droppedEngines += 1;
      }
    }
    for (const name of Array.from(this.#threads.keys())) {
      if (!afterSet.has(name)) this.#threads.delete(name);
    }

    this.#globalConfig = config;
    this.#charConfigs.clear();
    this.#available = after;

    return {
      availableBefore: before.length,
      availableAfter: after.length,
      characterDiscoveryChanged: !sameList(before, after),
      droppedEngines,
    };
  }

  selectedCharacter(): string | undefined {
    return this.#selected !== undefined && this.hasCharacter(this.#selected)
      ? this.#selected
      : undefined;
  }

  resolveCharacter(requested: string | undefined): string {
    if (requested !== undefined) {
      if (!this.hasCharacter(requested)) {
        throw CharacterError.notFound(requested, this.#available);
      }
      this.#selected = requested;
    }
    if (this.#available.length === 0) {
      throw CharacterError.noneAvailable(this.#configDir);
    }
    const held = this.selectedCharacter();
    if (held !== undefined) return held;
    const only = this.#available.length === 1 ? this.#available[0] : undefined;
    if (only !== undefined) {
      this.#selected = only;
      return only;
    }
    throw CharacterError.ambiguous(this.#available);
  }
}

const ENGINE_KEY_SEPARATOR = "\u0000";

function engineKey(name: string, thread: string): string {
  return `${name}${ENGINE_KEY_SEPARATOR}${thread}`;
}

function engineCharacter(key: string): string {
  return key.split(ENGINE_KEY_SEPARATOR)[0] ?? key;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
