import { Type, type Static } from "typebox";
import { Const, Dict, Enum, F64, Omittable, OneOf, Ref } from "../schema.ts";

export const PayloadVersion1 = Const(1);
export type PayloadVersion1 = Static<typeof PayloadVersion1>;

export const ProviderRefreshSucceeded = Type.Literal(true);
export type ProviderRefreshSucceeded = Static<typeof ProviderRefreshSucceeded>;

export const ProviderRefreshFailed = Type.Literal(false);
export type ProviderRefreshFailed = Static<typeof ProviderRefreshFailed>;

export const OperationCategory = Enum(["Application", "Characters", "Threads", "Conversation", "Providers", "Configuration", "Models", "Diagnostics", "Memory", "Tools", "Usage", "Reminders"]);
export type OperationCategory = Static<typeof OperationCategory>;

export const OperationScope = Enum(["global", "selection", "character", "optional_character"]);
export type OperationScope = Static<typeof OperationScope>;

export const OperationPrerequisite = Enum(["threads", "keepalive", "session_activation", "compaction", "tool_execution", "ledger", "archive"]);
export type OperationPrerequisite = Static<typeof OperationPrerequisite>;

export const OperationEffect = Enum(["read", "workspace_write", "history_write", "selection", "model_selection", "provider_discovery", "config_write", "runtime_write", "provider_call"]);
export type OperationEffect = Static<typeof OperationEffect>;

export const OperationConfirmation = Enum(["none", "archive", "delete", "execute"]);
export type OperationConfirmation = Static<typeof OperationConfirmation>;

export const OperationChoices = Enum(["characters", "threads", "models", "providers", "config_keys", "model_settings", "tools"]);
export type OperationChoices = Static<typeof OperationChoices>;

export const OperationField = Type.Object({
  label: Type.String(),
  hint: Omittable(Type.String()),
  choices: Omittable(Ref(OperationChoices)),
  multiline: Omittable(Type.Boolean()),
  secret: Omittable(Type.Boolean()),
});
export type OperationField = Static<typeof OperationField>;

export const OperationScalar = Type.Union([Type.Boolean(), Type.String(), F64(), Type.Null()]);
export type OperationScalar = Static<typeof OperationScalar>;

export const OperationCondition = OneOf([
  Type.Object({ kind: Type.Literal("equals"), field: Type.String(), value: Ref(OperationScalar) }),
  Type.Object({ kind: Type.Literal("absent"), field: Type.String() }),
]);
export type OperationCondition = Static<typeof OperationCondition>;

export const OperationPolicy = Type.Object({
  condition: Ref(OperationCondition),
  effects: Type.Array(Ref(OperationEffect)),
  confirmation: Ref(OperationConfirmation),
});
export type OperationPolicy = Static<typeof OperationPolicy>;

export const OperationDescriptor = Type.Object({
  name: Type.String(),
  label: Type.String(),
  category: Ref(OperationCategory),
  scope: Ref(OperationScope),
  prerequisites: Type.Array(Ref(OperationPrerequisite)),
  effects: Type.Array(Ref(OperationEffect)),
  confirmation: Ref(OperationConfirmation),
  policies: Omittable(Type.Array(Ref(OperationPolicy))),
  fields: Dict(Ref(OperationField)),
  input: Type.Unknown(),
  output: Type.Unknown(),
  available: Omittable(Type.Boolean()),
});
export type OperationDescriptor = Static<typeof OperationDescriptor>;

export const OperationCatalogue = Type.Object({
  operations: Type.Array(Ref(OperationDescriptor)),
  requests: Type.Array(Ref(OperationDescriptor), { default: [] }),
});
export type OperationCatalogue = Static<typeof OperationCatalogue>;

export const ConfigKind = Enum(["boolean", "string", "integer", "float", "duration", "enum", "list", "map", "table", "unknown"]);
export type ConfigKind = Static<typeof ConfigKind>;

export const ConfigSource = Enum(["chat_models", "tools", "characters", "providers"]);
export type ConfigSource = Static<typeof ConfigSource>;

export const ConfigWidth = Enum(["usize", "u32", "u64"]);
export type ConfigWidth = Static<typeof ConfigWidth>;

export const ConfigSchemaEntry = Type.Object({
  key: Type.String(),
  kind: Ref(ConfigKind),
  item_kind: Omittable(Ref(ConfigKind)),
  width: Omittable(Ref(ConfigWidth)),
  type: Type.String(),
  settable: Type.Boolean(),
  optional: Type.Boolean(),
  restart_required: Type.Boolean(),
  secret: Type.Boolean(),
  values: Type.Array(Type.String()),
  source: Omittable(Ref(ConfigSource)),
  key_source: Omittable(Ref(ConfigSource)),
  description: Omittable(Type.String()),
  units: Omittable(Type.String()),
});
export type ConfigSchemaEntry = Static<typeof ConfigSchemaEntry>;
