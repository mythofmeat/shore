import type { CharacterRegistry } from "../characters.ts";
import { threadDataDir } from "../config/dirs.ts";
import { changeReminders, readReminders, requireEdit, requireEvery, requireWhen, upcoming, withNewReminder, withoutReminder, withReminderEdit } from "../engine/reminders.ts";
import { withConversation } from "../engine/lifecycle.ts";
import { changeProjects, readProjects, requireLiveProject, requireProject, withNewProject, withProjectEdit, type ProjectRecord } from "../engine/projects.ts";
import type { Message } from "../engine/types.ts";
import { hostZone } from "../ledger/zoned.ts";
import type { ServerMessage } from "../protocol/server.ts";
import { sentPicturesDir } from "../storage/sent_pictures.ts";
import { Texts } from "../texts/texts.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { ToolIoError } from "../tools/errors.ts";
import type { SelfActions } from "../tools/self_actions.ts";
import { required } from "../util/required.ts";
import { threadIdFromText } from "../util/thread_names.ts";
import { emitNewMessageEvent } from "./persistence.ts";
import { pictureProblems, sendPictures, type PictureSender } from "./pictures.ts";

export interface SelfActionDeps {
  registry: CharacterRegistry;
  dataDir: string;
  emitEvent?: ((message: ServerMessage) => void) | undefined;
  nameThread?: ((character: string, thread: string, messages: readonly Message[]) => void) | undefined;
  now?: () => number;
  zone?: () => string;
}

function liveProject(data: string, character: string, ref: string | undefined): ProjectRecord | undefined {
  if (ref === undefined || ref.trim() === "") return undefined;
  return requireLiveProject(readProjects(data, character), ref);
}

function projectName(data: string, character: string, id: string | undefined): string | undefined {
  return id === undefined ? undefined : readProjects(data, character).projects.find((project) => project.id === id)?.name ?? id;
}

export function selfActions(deps: SelfActionDeps, character: string, from: string): SelfActions {
  const { registry, dataDir: data } = deps;
  const now = deps.now ?? Date.now;
  const zone = deps.zone ?? hostZone;
  const projectsChanged = (): void => { deps.emitEvent?.({ type: "projects_changed", character }); };
  const remindersChanged = (): void => { deps.emitEvent?.({ type: "reminders_changed", character }); };

  return {
    async newThread(request) {
      const project = liveProject(data, character, request.project);
      const config = registry.effectiveConfig(character);
      const pictures: PictureSender = { workspace: characterWorkspace(config, character), dir: sentPicturesDir(data, character) };
      const problems = await pictureProblems([request.text], pictures.workspace);
      if (problems.length > 0) throw new ToolIoError(Texts.of(config).always("start_refused", { pictures: problems.map((problem) => `- ${problem}`).join("\n") }));
      const label = request.label?.trim() === "" ? undefined : request.label?.trim();
      const id = threadIdFromText(label ?? request.text, registry.listThreads(character).map((record) => record.id));
      const created = await registry.createThread(character, id, {
        ...(label === undefined ? { auto_label: true as const } : { label }),
        created_by: "character",
        ...(project === undefined ? {} : { project: project.id }),
      });
      const engine = await registry.getOrCreate(character, id);
      const message: Message = {
        msg_id: `m_${crypto.randomUUID()}`,
        role: "assistant",
        content: request.text,
        images: await sendPictures([request.text], pictures),
        content_blocks: [{ type: "text", text: request.text }],
        alternatives: [],
        timestamp: new Date(now()).toISOString(),
      };
      await withConversation(threadDataDir(data, character, id), "update", async () => {
        await engine.appendMessage(message);
      });
      if (deps.emitEvent !== undefined) emitNewMessageEvent(deps.emitEvent, character, "assistant_reply", engine.currentRevision(), message, id);
      if (label === undefined) deps.nameThread?.(character, id, [message]);
      deps.emitEvent?.({ type: "threads_changed", character, thread: id });
      return { thread: required(created.threads.find((record) => record.id === id)), project: project?.name };
    },

    async addReminder(request) {
      const at = now();
      const when = requireWhen(request.when, at, zone());
      const every = request.every === undefined || request.every.trim() === "" ? undefined : requireEvery(request.every);
      const project = liveProject(data, character, request.project);
      const reminder = await changeReminders(data, character, (index) => {
        const made = withNewReminder(index, {
          at: when,
          every,
          project: project?.id,
          note: request.note,
          check: request.check,
          cwd: request.cwd,
          by: "character",
          createdIn: from,
        }, at);
        return { index: made.index, value: made.reminder };
      });
      remindersChanged();
      return { reminder, project: project?.name };
    },

    reminders() {
      return upcoming(readReminders(data, character)).map((reminder) => ({ reminder, project: projectName(data, character, reminder.project) }));
    },

    async editReminder(id, change) {
      const at = now();
      const edit = requireEdit(change, at, zone());
      const made = await changeReminders(data, character, (index) => {
        const next = withReminderEdit(index, id, edit, "character", at);
        return { index: next.index, value: next };
      });
      if (made.changed) remindersChanged();
      return { reminder: made.reminder, project: projectName(data, character, made.reminder.project), changed: made.changed };
    },

    async cancelReminder(id) {
      const reminder = await changeReminders(data, character, (index) => {
        const cut = withoutReminder(index, id);
        return { index: cut.index, value: cut.reminder };
      });
      remindersChanged();
      return reminder;
    },

    async newProject(request) {
      const files = await registry.resolveProjectFiles(character, request.files, true);
      const project = await changeProjects(data, character, (index) => {
        const made = withNewProject(index, { name: request.name, folder: request.folder, instructions: request.instructions, files, by: "character" }, new Date(now()).toISOString());
        return { index: made.index, value: made.project };
      });
      projectsChanged();
      return project;
    },

    async editProject(ref, edit) {
      const before = requireProject(readProjects(data, character), ref);
      const listed = edit.files ?? [...(before.files ?? []).filter((file) => !edit.remove.includes(file)), ...edit.add];
      const changesFiles = edit.files !== undefined || edit.add.length > 0 || edit.remove.length > 0;
      const files = changesFiles ? await registry.resolveProjectFiles(character, listed, true, before.files ?? []) : undefined;
      const result = await changeProjects(data, character, (index) => {
        const made = withProjectEdit(index, before.id, { name: edit.name, folder: edit.folder, instructions: edit.instructions, files }, "character", new Date(now()).toISOString());
        return { index: made.index, value: { project: made.project, changed: made.changes.length > 0 } };
      });
      if (result.changed) projectsChanged();
      return result;
    },

    projects() {
      const threads = registry.listThreads(character).filter((record) => record.archived === undefined);
      return readProjects(data, character).projects.map((project) => ({ project, threads: threads.filter((record) => record.project === project.id).length }));
    },
  };
}
