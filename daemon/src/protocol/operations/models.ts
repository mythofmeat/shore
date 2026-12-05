import { Type, type Static } from "typebox";
import { Dict, Enum, F64, Nullable, Omittable, OneOf, Ref, Tagged, Usize } from "../schema.ts";

export const BackgroundModelTarget = Enum(["all", "wake"]);
export type BackgroundModelTarget = Static<typeof BackgroundModelTarget>;

export const ModelPreferenceScope = Enum(["character", "global"]);
export type ModelPreferenceScope = Static<typeof ModelPreferenceScope>;

export const ListModelsArgs = Type.Object({
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
  favorites_only: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ListModelsArgs = Static<typeof ListModelsArgs>;

export const FavoriteModelArgs = Type.Object({
  name: Type.String(),
  favorite: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type FavoriteModelArgs = Static<typeof FavoriteModelArgs>;

export const ModelInfoArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ModelInfoArgs = Static<typeof ModelInfoArgs>;

export const SwitchModelArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type SwitchModelArgs = Static<typeof SwitchModelArgs>;

export const ResetModelArgs = Type.Object({
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type ResetModelArgs = Static<typeof ResetModelArgs>;

export const ModelSettingsArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  key: Type.Optional(Nullable(Type.String())),
  overview: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ModelSettingsArgs = Static<typeof ModelSettingsArgs>;

export const SetModelSettingArgs = Type.Object({
  name: Type.Optional(Nullable(Type.String())),
  background_task: Type.Optional(Nullable(Ref(BackgroundModelTarget))),
  subagent: Type.Optional(Nullable(Type.String())),
  key: Type.String(),
  scope: Type.Optional(Nullable(Ref(ModelPreferenceScope))),
  value: Type.Optional(Type.Unknown()),
}, { additionalProperties: false });
export type SetModelSettingArgs = Static<typeof SetModelSettingArgs>;

export const ModelSource = Enum(["static", "discovered", "favorite"]);
export type ModelSource = Static<typeof ModelSource>;

export const ModelSummary = Type.Object({
  name: Type.String(),
  qualified_name: Type.String(),
  sdk: Type.String(),
  model_id: Type.String(),
  source: Ref(ModelSource),
  hidden: Type.Boolean(),
  favorite: Type.Boolean(),
  subscription_included: Omittable(Type.Boolean()),
});
export type ModelSummary = Static<typeof ModelSummary>;

export const ModelRole = Type.Object({ role: Type.String(), model: Nullable(Type.String()), source: Nullable(Type.String()) });
export type ModelRole = Static<typeof ModelRole>;

export const ModelListing = Type.Object({
  models: Dict(Type.Array(Ref(ModelSummary))),
  active: Nullable(Type.String()),
  roles: Type.Array(Ref(ModelRole)),
  include_hidden: Type.Boolean(),
  favorites_only: Type.Boolean(),
  favorite_count: Usize(),
  hidden_count: Usize(),
});
export type ModelListing = Static<typeof ModelListing>;

export const ModelFavorite = Type.Object({
  qualified_name: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  favorite: Type.Boolean(),
  changed: Type.Boolean(),
  favorites: Type.Array(Type.String()),
});
export type ModelFavorite = Static<typeof ModelFavorite>;

export const ModelSettingKind = Enum(["number", "u32", "boolean", "string", "duration", "duration_or_off", "json_object"]);
export type ModelSettingKind = Static<typeof ModelSettingKind>;

export const ModelSettingApplicability = Enum(["always", "honored", "ignored", "rejected"]);
export type ModelSettingApplicability = Static<typeof ModelSettingApplicability>;

export const ModelSettingEditor = OneOf([Type.Object({ kind: Type.Literal("slider"), min: F64(), max: F64(), step: F64() })]);
export type ModelSettingEditor = Static<typeof ModelSettingEditor>;

export const ModelSettingSchemaEntry = Type.Object({
  key: Type.String(),
  kind: Ref(ModelSettingKind),
  applicability: Ref(ModelSettingApplicability),
  suggestions: Type.Array(Type.String()),
  allow_custom: Type.Boolean(),
  editor: Omittable(Ref(ModelSettingEditor)),
});
export type ModelSettingSchemaEntry = Static<typeof ModelSettingSchemaEntry>;

export const ModelInfoResult = Type.Object({
  name: Type.String(),
  qualified_name: Type.String(),
  category: Type.String(),
  provider_key: Type.String(),
  sdk: Type.String(),
  model_id: Type.String(),
  api_key_env: Nullable(Type.String()),
  base_url: Nullable(Type.String()),
  max_context_tokens: Nullable(F64()),
  max_output_tokens: Nullable(F64()),
  temperature: Nullable(F64()),
  top_p: Nullable(F64()),
  reasoning_budget_tokens: Nullable(F64()),
  gemini_thinking_mode: Nullable(Type.String()),
  max_tool_rounds: Nullable(F64()),
  reasoning_effort: Nullable(Type.String()),
  cache_ttl: Nullable(Type.String()),
  cache_keepalive: Nullable(Type.String()),
  cache_keepalive_pings: Nullable(F64()),
  reasoning_replay: Nullable(Type.String()),
  zai_clear_reasoning: Nullable(Type.Boolean()),
  supports_images: Nullable(Type.Boolean()),
  openrouter_routing: Type.Unknown(),
  effective_sampler: Omittable(Dict(Type.Unknown())),
  scopes: Omittable(Dict(Nullable(Type.String()))),
});
export type ModelInfoResult = Static<typeof ModelInfoResult>;

export const ModelInvalidated = Type.Object({ cached_request: Omittable(Type.Boolean()) });
export type ModelInvalidated = Static<typeof ModelInvalidated>;

export const ModelActive = Type.Object({ active: Nullable(Type.String()) });
export type ModelActive = Static<typeof ModelActive>;

export const ModelSelected = Type.Object({
  active: Type.String(),
  qualified_name: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  changed: Type.Boolean(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type ModelSelected = Static<typeof ModelSelected>;

export const CharacterModelSelected = Type.Object({ shadowed_by_thread: Type.Optional(Nullable(Type.String())), ...ModelSelected.properties });
export type CharacterModelSelected = Static<typeof CharacterModelSelected>;

export const RoleModelSelected = Type.Object({
  role: Type.String(),
  config_key: Type.String(),
  cleared: Type.Array(Type.String()),
  file: Type.String(),
  restart_required: Type.Array(Type.String()),
  ...ModelSelected.properties,
});
export type RoleModelSelected = Static<typeof RoleModelSelected>;

export const ModelSwitchResult = OneOf([
  Tagged("target", "current", ModelActive),
  Tagged("target", "thread", ModelSelected),
  Tagged("target", "character", CharacterModelSelected),
  Tagged("target", "role", RoleModelSelected),
]);
export type ModelSwitchResult = Static<typeof ModelSwitchResult>;

export const ThreadModelReset = Type.Object({
  active: Nullable(Type.String()),
  reset_to: Type.String(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type ThreadModelReset = Static<typeof ThreadModelReset>;

export const CharacterModelReset = Type.Object({
  active: Nullable(Type.String()),
  previous_provider: Nullable(Type.String()),
  previous_model_id: Nullable(Type.String()),
  reset_to: Type.String(),
  invalidated: Omittable(Ref(ModelInvalidated)),
});
export type CharacterModelReset = Static<typeof CharacterModelReset>;

export const RoleModelReset = Type.Object({
  active: Nullable(Type.String()),
  role: Type.String(),
  cleared: Type.Array(Type.String()),
  source: Nullable(Type.String()),
  file: Nullable(Type.String()),
  reset_to: Type.String(),
  roles: Type.Array(Ref(ModelRole)),
});
export type RoleModelReset = Static<typeof RoleModelReset>;

export const ModelResetResult = OneOf([
  Tagged("target", "thread", ThreadModelReset),
  Tagged("target", "character", CharacterModelReset),
  Tagged("target", "role", RoleModelReset),
]);
export type ModelResetResult = Static<typeof ModelResetResult>;

export const ModelSettingChanged = Type.Object({
  changed: Type.Boolean(),
  scope: Ref(ModelPreferenceScope),
  model: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  key: Type.String(),
  value: Type.Unknown(),
  subagent: Omittable(Type.String()),
  applies_to: Omittable(Type.String()),
  background_task: Omittable(Ref(BackgroundModelTarget)),
  invalidated: Omittable(Ref(ModelInvalidated)),
  warning: Omittable(Type.String()),
});
export type ModelSettingChanged = Static<typeof ModelSettingChanged>;

export const SavedModelSetting = Type.Object({ key: Type.String(), value: Type.Unknown(), scope: Ref(ModelPreferenceScope) });
export type SavedModelSetting = Static<typeof SavedModelSetting>;

export const ModelOverviewRole = Type.Object({
  role: Type.String(),
  flag: Type.String(),
  model: Nullable(Type.String()),
  source: Nullable(Type.String()),
  inherited: Type.Boolean(),
  settings: Type.Array(Ref(SavedModelSetting)),
  error: Nullable(Type.String()),
});
export type ModelOverviewRole = Static<typeof ModelOverviewRole>;

export const ModelSettingsOverview = Type.Object({
  overview: Type.Boolean(),
  character: Nullable(Type.String()),
  roles: Type.Array(Ref(ModelOverviewRole)),
  inherited_count: Usize(),
});
export type ModelSettingsOverview = Static<typeof ModelSettingsOverview>;

export const ModelSettingsDetail = Type.Object({
  model: Type.String(),
  provider: Type.String(),
  model_id: Type.String(),
  subagent: Omittable(Type.String()),
  applies_to: Omittable(Type.String()),
  key: Omittable(Type.String()),
  effective_sampler: Dict(Type.Unknown()),
  saved_global: Nullable(Dict(Type.Unknown())),
  saved_character: Nullable(Dict(Type.Unknown())),
  setting_schema: Type.Array(Ref(ModelSettingSchemaEntry)),
  scopes: Dict(Nullable(Type.String())),
});
export type ModelSettingsDetail = Static<typeof ModelSettingsDetail>;

export const ModelSettingsResult = Type.Union([Ref(ModelSettingsOverview), Ref(ModelSettingsDetail)]);
export type ModelSettingsResult = Static<typeof ModelSettingsResult>;
