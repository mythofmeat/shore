import type { ConversationEngine } from "../engine/conversation.ts";
import { isArchivedProject, threadActivities } from "../engine/threads.ts";
import { changeProjects, readProjects, withProjectEdit } from "../engine/projects.ts";
import { internalError } from "./errors.ts";
import type { CommandDeps, CommandSession } from "./dispatch.ts";
import type { ThreadContext } from "./threads.ts";
import type { ArchiveContext } from "./archive.ts";

type SnapshotRunner = <T>(run: () => Promise<T>) => Promise<T>;

function guardedSnapshot(
  withSnapshot: SnapshotRunner,
  signal: AbortSignal | undefined,
): SnapshotRunner {
  if (signal === undefined) return withSnapshot;
  return async <T>(run: () => Promise<T>): Promise<T> =>
    await withSnapshot(async () => {
      signal.throwIfAborted();
      return await run();
    });
}

export function threadContext(
  deps: CommandDeps,
  engine: ConversationEngine,
  signal?: AbortSignal,
): ThreadContext {
  const registry = deps.threads;
  if (registry === undefined) {
    throw internalError("Thread commands require a character registry");
  }
  return {
    registry,
    ...(deps.titles === undefined ? {} : { titles: deps.titles }),
    character: engine.characterName,
    current: engine.thread,
    ...(signal === undefined ? {} : { signal }),
  };
}

async function unarchiveProject(deps: CommandDeps, data: string, character: string, project: string): Promise<void> {
  if (!isArchivedProject(data, character, project)) return;
  const now = new Date((deps.now ?? Date.now)()).toISOString();
  await changeProjects(data, character, (index) => ({ index: withProjectEdit(index, project, { archived: false }, "user", now).index, value: undefined }));
  deps.characterChanged?.(character, "projects");
}

export async function threadListingContext(
  deps: CommandDeps,
  engine: ConversationEngine,
  session: CommandSession,
): Promise<ThreadContext> {
  const base = {
    ...threadContext(deps, engine, session.signal),
    projects: (character: string) => readProjects(session.dataDir, character).projects.filter((project) => project.archived === undefined).map((project) => project.id),
    unarchiveProject: async (project: string) => { await unarchiveProject(deps, session.dataDir, engine.characterName, project); },
  };
  const warm = deps.keepalive?.keepalive.warmThread(base.character);
  const archive = deps.archive;
  return {
    ...base,
    ...(archive === undefined
      ? {}
      : {
          withSnapshot: guardedSnapshot(
            async <T>(run: () => Promise<T>) => await archive.withSnapshot(run),
            session.signal,
          ),
        }),
    activity: await threadActivities(
      session.dataDir,
      base.character,
      base.registry.listThreads(base.character).map((t) => t.id),
    ),
    ...(warm === undefined ? {} : { warm }),
  };
}

export function archiveWithSignal(
  archive: ArchiveContext,
  signal: AbortSignal | undefined,
): ArchiveContext {
  return {
    ...archive,
    withSnapshot: guardedSnapshot(
      async <T>(run: () => Promise<T>) => await archive.withSnapshot(run),
      signal,
    ),
  };
}

