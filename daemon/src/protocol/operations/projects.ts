import { Type, type Static } from "typebox";
import { Enum, Nullable, Omittable, Ref, U64 } from "../schema.ts";

export const ProjectAuthor = Enum(["user", "character"]);
export type ProjectAuthor = Static<typeof ProjectAuthor>;

export const ProjectInstructionsChange = Enum(["set", "changed", "cleared"]);
export type ProjectInstructionsChange = Static<typeof ProjectInstructionsChange>;

export const ProjectChangeView = Type.Object({
  at: Type.String(),
  by: Ref(ProjectAuthor),
  made: Omittable(Type.Boolean()),
  renamed: Omittable(Type.String()),
  instructions: Omittable(Ref(ProjectInstructionsChange)),
  added: Omittable(Type.Array(Type.String())),
  removed: Omittable(Type.Array(Type.String())),
  archived: Omittable(Type.Boolean()),
  folder: Omittable(Type.String()),
  model: Omittable(Type.String()),
});
export type ProjectChangeView = Static<typeof ProjectChangeView>;

export const ProjectView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  folder: Omittable(Type.String()),
  instructions: Omittable(Type.String()),
  files: Type.Array(Type.String()),
  chat_model: Omittable(Type.String()),
  created_at: Type.String(),
  created_by: Ref(ProjectAuthor),
  archived: Omittable(Type.String()),
  history: Type.Array(Ref(ProjectChangeView)),
});
export type ProjectView = Static<typeof ProjectView>;

export const ProjectListing = Type.Object({ character: Type.String(), projects: Type.Array(Ref(ProjectView)) });
export type ProjectListing = Static<typeof ProjectListing>;

export const CreateProjectArgs = Type.Object({
  name: Type.String(),
  folder: Type.Optional(Nullable(Type.String())),
  instructions: Type.Optional(Nullable(Type.String())),
  files: Type.Optional(Nullable(Type.Array(Type.String()))),
  model: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type CreateProjectArgs = Static<typeof CreateProjectArgs>;

export const EditProjectArgs = Type.Object({
  id: Type.String(),
  name: Type.Optional(Nullable(Type.String())),
  folder: Type.Optional(Nullable(Type.String())),
  instructions: Type.Optional(Nullable(Type.String())),
  files: Type.Optional(Nullable(Type.Array(Type.String()))),
  model: Type.Optional(Nullable(Type.String())),
  archived: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type EditProjectArgs = Static<typeof EditProjectArgs>;

export const RenameProjectFolderArgs = Type.Object({
  from: Type.String(),
  to: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type RenameProjectFolderArgs = Static<typeof RenameProjectFolderArgs>;

export const AlarmFailure = Type.Object({ at: Type.String(), text: Type.String() });
export type AlarmFailure = Static<typeof AlarmFailure>;

export const AlarmWakeFailure = Type.Object({ at: Type.String(), text: Type.String(), thread: Type.String() });
export type AlarmWakeFailure = Static<typeof AlarmWakeFailure>;

export const AlarmView = Type.Object({
  id: U64(),
  at: Type.String(),
  every: Omittable(Type.String()),
  project: Omittable(Type.String()),
  note: Type.String(),
  check: Omittable(Type.String()),
  cwd: Omittable(Type.String()),
  created_at: Type.String(),
  created_by: Ref(ProjectAuthor),
  created_in: Omittable(Type.String()),
  failed: Omittable(Ref(AlarmFailure)),
  wake_failed: Omittable(Ref(AlarmWakeFailure)),
});
export type AlarmView = Static<typeof AlarmView>;

export const AlarmListing = Type.Object({ character: Type.String(), alarms: Type.Array(Ref(AlarmView)) });
export type AlarmListing = Static<typeof AlarmListing>;

export const CancelAlarmArgs = Type.Object({ id: U64() }, { additionalProperties: false });
export type CancelAlarmArgs = Static<typeof CancelAlarmArgs>;
