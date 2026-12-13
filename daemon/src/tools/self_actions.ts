import type { AlarmRecord } from "../engine/alarms.ts";
import type { ProjectRecord } from "../engine/projects.ts";
import type { ThreadRecord } from "../engine/threads.ts";

export interface NewThreadRequest {
  text: string;
  project?: string | undefined;
  label?: string | undefined;
}

export interface NewAlarmRequest {
  when: string;
  note: string;
  every?: string | undefined;
  project?: string | undefined;
  check?: string | undefined;
  cwd?: string | undefined;
}

export interface NewProjectRequest {
  name: string;
  folder?: string | undefined;
  instructions?: string | undefined;
  files: readonly string[];
}

export interface ProjectEditRequest {
  name?: string | undefined;
  folder?: string | null | undefined;
  instructions?: string | null | undefined;
  files?: readonly string[] | undefined;
  add: readonly string[];
  remove: readonly string[];
}

export interface ListedProject {
  project: ProjectRecord;
  threads: number;
}

export interface SelfActions {
  newThread(request: NewThreadRequest): Promise<{ thread: ThreadRecord; project?: string | undefined }>;
  addAlarm(request: NewAlarmRequest): Promise<{ alarm: AlarmRecord; project?: string | undefined }>;
  alarms(): { alarm: AlarmRecord; project?: string | undefined }[];
  cancelAlarm(id: number): Promise<AlarmRecord>;
  newProject(request: NewProjectRequest): Promise<ProjectRecord>;
  editProject(ref: string, edit: ProjectEditRequest): Promise<{ project: ProjectRecord; changed: boolean }>;
  projects(): ListedProject[];
}
