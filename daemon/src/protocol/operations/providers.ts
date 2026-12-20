import { Type, type Static } from "typebox";
import { Defaulted, Enum, F64, Nullable, Omittable, Ref, U64, Usize } from "../schema.ts";
import { ProviderRefreshSucceeded, ProviderRefreshFailed } from "./catalogue.ts";
import { UsageBudgetPeriod } from "./usage.ts";

export const ProviderArgs = Type.Object({ provider: Type.String() }, { additionalProperties: false });
export type ProviderArgs = Static<typeof ProviderArgs>;

export const ProviderModelsArgs = Type.Object({
  provider: Type.String(),
  include_hidden: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type ProviderModelsArgs = Static<typeof ProviderModelsArgs>;

export const ProviderKeyStatus = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  warn_on_fallback: Type.Boolean(),
  env_set: Type.Boolean(),
});
export type ProviderKeyStatus = Static<typeof ProviderKeyStatus>;

export const CredentialKind = Enum(["api_key", "env", "login", "none"]);
export type CredentialKind = Static<typeof CredentialKind>;

export const CredentialStanding = Enum(["works", "invalid", "over_quota", "signed_out", "missing", "not_checked"]);
export type CredentialStanding = Static<typeof CredentialStanding>;

export const CredentialSelection = Enum(["order", "room"]);
export type CredentialSelection = Static<typeof CredentialSelection>;

export const CredentialLimit = Type.Object({
  cost_usd: F64(),
  period: Ref(UsageBudgetPeriod),
  spent_usd: F64(),
  at_limit: Type.Boolean(),
  resets_at: Type.String(),
});
export type CredentialLimit = Static<typeof CredentialLimit>;

export const CredentialUsage = Type.Object({ cost_usd: F64(), calls: Usize(), since: Type.String() });
export type CredentialUsage = Static<typeof CredentialUsage>;

export const CredentialWindow = Type.Object({
  window: Type.String(),
  label: Type.String(),
  percent_used: F64(),
  resets_at: Nullable(Type.String()),
  limit: F64(),
  limit_set: Type.Boolean(),
  at_limit: Type.Boolean(),
});
export type CredentialWindow = Static<typeof CredentialWindow>;

export const CredentialStatus = Type.Object({
  name: Type.String(),
  kind: Ref(CredentialKind),
  enabled: Type.Boolean(),
  standing: Ref(CredentialStanding),
  detail: Nullable(Type.String()),
  hint: Nullable(Type.String()),
  env: Nullable(Type.String()),
  checked_at: Nullable(Type.String()),
  pinned: Type.Boolean(),
  in_use: Type.Boolean(),
  next: Omittable(Type.Boolean()),
  checking: Omittable(Type.Boolean()),
  warn_on_fallback: Type.Boolean(),
  limit: Nullable(Ref(CredentialLimit)),
  usage: Nullable(Ref(CredentialUsage)),
  login_command: Omittable(Type.String()),
  windows: Type.Array(Ref(CredentialWindow), { default: [] }),
  plan: Omittable(Type.String()),
});
export type CredentialStatus = Static<typeof CredentialStatus>;

export const ProviderCacheStatus = Type.Object({
  present: Type.Boolean(),
  models: Usize(),
  visible: Usize(),
  hidden: Usize(),
  fetched_at: Nullable(Type.String()),
});
export type ProviderCacheStatus = Static<typeof ProviderCacheStatus>;

export const ProviderStatus = Type.Object({
  name: Type.String(),
  enabled: Type.Boolean(),
  sdk: Type.String(),
  base_url: Nullable(Type.String()),
  discovery_enabled: Type.Boolean(),
  keys: Type.Array(Ref(ProviderKeyStatus)),
  ignore_models: Type.Array(Type.String()),
  subscription: Type.Boolean(),
  no_auth: Type.Boolean(),
  selection: Ref(CredentialSelection),
  pinned: Nullable(Type.String()),
  credential_kind: Omittable(Ref(CredentialKind)),
  selection_detail: Omittable(Type.String()),
  credentials: Type.Array(Ref(CredentialStatus)),
  cache: Ref(ProviderCacheStatus),
});
export type ProviderStatus = Static<typeof ProviderStatus>;

export const ProviderListing = Type.Object({ providers: Type.Array(Ref(ProviderStatus)) });
export type ProviderListing = Static<typeof ProviderListing>;

export const ProviderPreset = Type.Object({
  name: Type.String(),
  sdk: Type.String(),
  base_url: Nullable(Type.String()),
  credential_kind: Ref(CredentialKind),
  api_key_env: Nullable(Type.String()),
  discover: Type.Boolean(),
  configured: Type.Boolean(),
});
export type ProviderPreset = Static<typeof ProviderPreset>;

export const ProviderPresetListing = Type.Object({ presets: Type.Array(Ref(ProviderPreset)), sdks: Type.Array(Type.String()) });
export type ProviderPresetListing = Static<typeof ProviderPresetListing>;

export const AddProviderArgs = Type.Object({
  name: Type.String(),
  sdk: Omittable(Type.String()),
  base_url: Omittable(Type.String()),
  no_auth: Omittable(Type.Boolean()),
  discover: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type AddProviderArgs = Static<typeof AddProviderArgs>;

export const UpdateProviderArgs = Type.Object({
  provider: Type.String(),
  enabled: Omittable(Type.Boolean()),
  sdk: Type.Optional(Nullable(Type.String())),
  base_url: Type.Optional(Nullable(Type.String())),
  discover: Omittable(Type.Boolean()),
  ignore_models: Omittable(Type.Array(Type.String())),
  subscription: Omittable(Type.Boolean()),
  no_auth: Omittable(Type.Boolean()),
  setting: Omittable(Type.String()),
  value: Type.Optional(Nullable(Type.String())),
}, { additionalProperties: false });
export type UpdateProviderArgs = Static<typeof UpdateProviderArgs>;

export const ProviderChanged = Type.Object({ provider: Ref(ProviderStatus), message: Type.String(), file: Type.String() });
export type ProviderChanged = Static<typeof ProviderChanged>;

export const ProviderRemoved = Type.Object({ provider: Type.String(), keys_removed: Usize(), limits_removed: Usize(), file: Type.String() });
export type ProviderRemoved = Static<typeof ProviderRemoved>;

export const AddCredentialArgs = Type.Object({
  provider: Type.String(),
  name: Omittable(Type.String()),
  secret: Omittable(Type.String()),
  env: Omittable(Type.String()),
  no_check: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type AddCredentialArgs = Static<typeof AddCredentialArgs>;

export const UpdateCredentialArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  enabled: Omittable(Type.Boolean()),
  rename: Omittable(Type.String()),
  secret: Omittable(Type.String()),
  warn_on_fallback: Omittable(Type.Boolean()),
  no_check: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type UpdateCredentialArgs = Static<typeof UpdateCredentialArgs>;

export const CredentialArgs = Type.Object({ provider: Type.String(), credential: Type.String() }, { additionalProperties: false });
export type CredentialArgs = Static<typeof CredentialArgs>;

export const OrderCredentialsArgs = Type.Object({ provider: Type.String(), order: Type.Array(Type.String()) }, { additionalProperties: false });
export type OrderCredentialsArgs = Static<typeof OrderCredentialsArgs>;

export const SelectCredentialArgs = Type.Object({
  provider: Type.String(),
  credential: Defaulted(Nullable(Type.String())),
}, { additionalProperties: false });
export type SelectCredentialArgs = Static<typeof SelectCredentialArgs>;

export const CredentialWindowLimit = Type.Object({ window: Type.String(), limit: Defaulted(Nullable(F64())) }, { additionalProperties: false });
export type CredentialWindowLimit = Static<typeof CredentialWindowLimit>;

export const SetCredentialLimitArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  cost_usd: Type.Optional(Nullable(F64())),
  period: Omittable(Ref(UsageBudgetPeriod)),
  windows: Omittable(Type.Array(Ref(CredentialWindowLimit))),
}, { additionalProperties: false });
export type SetCredentialLimitArgs = Static<typeof SetCredentialLimitArgs>;

export const StartSignInArgs = Type.Object({
  provider: Type.String(),
  credential: Omittable(Type.String()),
  add: Omittable(Type.Boolean()),
}, { additionalProperties: false });
export type StartSignInArgs = Static<typeof StartSignInArgs>;

export const SignInStarted = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  url: Type.String(),
  expires_at: Type.String(),
  message: Type.String(),
});
export type SignInStarted = Static<typeof SignInStarted>;

export const FinishSignInArgs = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  code: Type.String(),
}, { additionalProperties: false });
export type FinishSignInArgs = Static<typeof FinishSignInArgs>;

export const SignInCancelled = Type.Object({ provider: Type.String(), credential: Type.String(), message: Type.String() });
export type SignInCancelled = Static<typeof SignInCancelled>;

export const CredentialTested = Type.Object({
  provider: Type.String(),
  credential: Type.String(),
  ok: Type.Boolean(),
  standing: Ref(CredentialStanding),
  detail: Type.String(),
  model_count: Nullable(Usize()),
});
export type CredentialTested = Static<typeof CredentialTested>;

export const DiscoveredModelSource = Enum(["discovered"]);
export type DiscoveredModelSource = Static<typeof DiscoveredModelSource>;

export const StaticModelSource = Enum(["static"]);
export type StaticModelSource = Static<typeof StaticModelSource>;

export const ProviderDiscoveredModel = Type.Object({
  source: Ref(DiscoveredModelSource),
  model_id: Type.String(),
  display_name: Nullable(Type.String()),
  sdk: Type.String(),
  owned_by: Nullable(Type.String()),
  context_length: Nullable(U64()),
  max_output_tokens: Nullable(U64()),
  supports_tools: Nullable(Type.Boolean()),
  supports_images: Nullable(Type.Boolean()),
  supports_reasoning: Nullable(Type.Boolean()),
  supports_prompt_cache: Nullable(Type.Boolean()),
  subscription_included: Omittable(Type.Boolean()),
  subscription_input_multiplier: Omittable(F64()),
  discovered_at: Type.String(),
});
export type ProviderDiscoveredModel = Static<typeof ProviderDiscoveredModel>;

export const ProviderStaticModel = Type.Object({
  source: Ref(StaticModelSource),
  name: Type.String(),
  qualified_name: Type.String(),
  model_id: Type.String(),
  sdk: Type.String(),
  max_output_tokens: Nullable(U64()),
});
export type ProviderStaticModel = Static<typeof ProviderStaticModel>;

export const ProviderModelCache = Type.Object({ fetched_at: Nullable(Type.String()), model_count: Usize() });
export type ProviderModelCache = Static<typeof ProviderModelCache>;

export const ProviderModelListing = Type.Object({
  provider: Type.String(),
  discovered: Type.Array(Ref(ProviderDiscoveredModel)),
  hidden: Type.Array(Ref(ProviderDiscoveredModel)),
  static: Type.Array(Ref(ProviderStaticModel)),
  include_hidden: Type.Boolean(),
  cache: Ref(ProviderModelCache),
});
export type ProviderModelListing = Static<typeof ProviderModelListing>;

export const ProviderRefreshed = Type.Object({
  provider: Type.String(),
  model_count: Usize(),
  fetched_at: Type.String(),
  cache_path: Type.String(),
});
export type ProviderRefreshed = Static<typeof ProviderRefreshed>;

export const ProviderRefreshResult = Type.Union([
  Type.Object({ ok: Ref(ProviderRefreshSucceeded), ...ProviderRefreshed.properties }),
  Type.Object({ provider: Type.String(), ok: Ref(ProviderRefreshFailed), error: Type.String() }),
]);
export type ProviderRefreshResult = Static<typeof ProviderRefreshResult>;

export const ProviderSkipReason = Enum(["disabled", "discovery disabled"]);
export type ProviderSkipReason = Static<typeof ProviderSkipReason>;

export const ProviderSkipped = Type.Object({ provider: Type.String(), reason: Ref(ProviderSkipReason) });
export type ProviderSkipped = Static<typeof ProviderSkipped>;

export const ProvidersRefreshed = Type.Object({ results: Type.Array(Ref(ProviderRefreshResult)), skipped: Type.Array(Ref(ProviderSkipped)) });
export type ProvidersRefreshed = Static<typeof ProvidersRefreshed>;
