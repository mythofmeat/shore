import { Type, type Static } from "typebox";
import { Nullable, Omittable, Ref, Usize } from "../schema.ts";
import { ConfigSchemaEntry } from "./catalogue.ts";

export const ConfigSources = Type.Object({
  chat_models: Type.Array(Type.String()),
  tools: Type.Array(Type.String()),
  subagents: Type.Array(Type.String()),
  characters: Type.Array(Type.String()),
  providers: Type.Array(Type.String()),
});
export type ConfigSources = Static<typeof ConfigSources>;

export const ConfigSchemaResult = Type.Object({ schema: Type.Array(Ref(ConfigSchemaEntry)), sources: Ref(ConfigSources) });
export type ConfigSchemaResult = Static<typeof ConfigSchemaResult>;

export const ConfigArgs = Type.Object({
  key: Type.Optional(Nullable(Type.String())),
  value: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ConfigArgs = Static<typeof ConfigArgs>;

export const ConfigReloadArgs = Type.Object({
  apply: Type.Optional(Nullable(Type.Boolean())),
  refresh_prompts: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ConfigReloadArgs = Static<typeof ConfigReloadArgs>;

export const ConfigView = Type.Object({ key: Omittable(Type.String()), config: Type.Unknown(), defaults: Type.Unknown() });
export type ConfigView = Static<typeof ConfigView>;

export const ConfigInvalidated = Type.Object({
  merged_character_configs: Omittable(Type.Boolean()),
  character_discovery: Omittable(Type.Boolean()),
  removed_character_engines: Omittable(Usize()),
});
export type ConfigInvalidated = Static<typeof ConfigInvalidated>;

export const ConfigSetResult = Type.Object({
  set: Type.String(),
  value: Type.Unknown(),
  previous: Type.Unknown(),
  file: Type.String(),
  action: Type.String(),
  restart_required: Type.Array(Type.String()),
  masked_by_preference: Nullable(Type.String()),
  invalidated: Omittable(Ref(ConfigInvalidated)),
});
export type ConfigSetResult = Static<typeof ConfigSetResult>;

export const ConfigResult = Type.Union([Ref(ConfigSetResult), Ref(ConfigView)]);
export type ConfigResult = Static<typeof ConfigResult>;

export const ConfigCheckResult = Type.Object({
  valid: Type.Boolean(),
  warnings: Type.Array(Type.String()),
  info: Type.Array(Type.String()),
  config_dir: Type.String(),
  data_dir: Type.String(),
  cache_dir: Type.String(),
  chat_models: Usize(),
  providers: Usize(),
});
export type ConfigCheckResult = Static<typeof ConfigCheckResult>;

export const ConfigReloadResult = Type.Object({
  applied: Type.Boolean(),
  config_path: Type.String(),
  character: Nullable(Type.String()),
  changed_prompt_files: Type.Array(Type.String()),
  prompts_refreshed: Omittable(Type.Boolean()),
  restart_required: Omittable(Type.Array(Type.String())),
  invalidated: Omittable(Ref(ConfigInvalidated)),
});
export type ConfigReloadResult = Static<typeof ConfigReloadResult>;
