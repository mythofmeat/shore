import { Type, type Static } from "typebox";
import { Nullable, Omittable, Usize } from "../schema.ts";

export const ExportCharacterArgs = Type.Object({
  character: Type.String(),
  output: Type.Optional(Type.String()),
}, { additionalProperties: false });
export type ExportCharacterArgs = Static<typeof ExportCharacterArgs>;

export const ImportCharacterArgs = Type.Object({ archive: Type.String() }, { additionalProperties: false });
export type ImportCharacterArgs = Static<typeof ImportCharacterArgs>;

export const DeleteCharacterArgs = Type.Object({
  character: Type.String(),
  confirm: Type.String(),
  archive: Type.Optional(Type.String()),
}, { additionalProperties: false });
export type DeleteCharacterArgs = Static<typeof DeleteCharacterArgs>;

export const ExportCharacterResult = Type.Object({
  character: Type.String(),
  archive: Type.String(),
  bytes: Usize(),
  live: Type.Boolean(),
  call_diagnostics: Type.String(),
  external_memory: Type.String(),
  transfer: Omittable(Type.String()),
});
export type ExportCharacterResult = Static<typeof ExportCharacterResult>;

export const ExportBackupArgs = Type.Object({
  base: Type.Optional(Type.String()),
  include_secrets: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type ExportBackupArgs = Static<typeof ExportBackupArgs>;

export const BackupExported = Type.Object({
  characters: Type.Array(Type.String()),
  archive: Type.String(),
  bytes: Usize(),
  transfer: Type.String(),
  files: Usize({ default: 0 }),
  files_sent: Usize({ default: 0 }),
  blocks: Usize({ default: 0 }),
  blocks_sent: Usize({ default: 0 }),
  secrets_left_out: Omittable(Type.Boolean()),
});
export type BackupExported = Static<typeof BackupExported>;

export const ImportArchiveArgs = Type.Object({ transfer: Type.String() }, { additionalProperties: false });
export type ImportArchiveArgs = Static<typeof ImportArchiveArgs>;

export const ArchiveImported = Type.Object({
  characters: Type.Array(Type.String()),
  skipped: Type.Array(Type.String()),
  restored: Type.Array(Type.String()),
  kept: Type.Array(Type.String()),
  secrets_left_out: Omittable(Type.Boolean()),
});
export type ArchiveImported = Static<typeof ArchiveImported>;

export const ImportCharacterResult = Type.Object({
  character: Type.String(),
  archive: Type.String(),
  imported: Type.Boolean(),
  external_memory: Type.String(),
});
export type ImportCharacterResult = Static<typeof ImportCharacterResult>;

export const DeleteCharacterResult = Type.Object({
  character: Type.String(),
  deleted: Type.Boolean(),
  removed: Type.Array(Type.String()),
  archive: Nullable(Type.String()),
});
export type DeleteCharacterResult = Static<typeof DeleteCharacterResult>;
