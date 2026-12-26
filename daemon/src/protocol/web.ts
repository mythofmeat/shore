import { Type, type Static } from "typebox";
import { Dict, Enum, Nullable, Omittable, OneOf, Ref, U32, U64 } from "./schema.ts";
import { ExportCharacterResult, ImportCharacterResult, OperationResponse } from "./operations.ts";
import { Error } from "./server.ts";
import { CharacterInfo } from "./types.ts";

export const WebPasswordLogin = Type.Object({ password: Type.String() }, { additionalProperties: false });
export type WebPasswordLogin = Static<typeof WebPasswordLogin>;

export const WebCodeLogin = Type.Object({ code: Type.String() }, { additionalProperties: false });
export type WebCodeLogin = Static<typeof WebCodeLogin>;

export const WebLogin = Type.Union([Ref(WebPasswordLogin), Ref(WebCodeLogin)]);
export type WebLogin = Static<typeof WebLogin>;

export const WebSessionInfo = Type.Object({
  contract: Type.String(),
  protocol: U32(),
  expires_at: U64(),
  max_message_bytes: U32(),
  max_pending_requests: U32(),
});
export type WebSessionInfo = Static<typeof WebSessionInfo>;

export const WebLoginCode = Type.Object({ code: Type.String(), expires_at: U64() });
export type WebLoginCode = Static<typeof WebLoginCode>;

export const WebProblemCode = Enum(["unauthorized", "forbidden", "invalid_request", "too_many_requests", "reload_required", "unavailable", "not_found"]);
export type WebProblemCode = Static<typeof WebProblemCode>;

export const WebProblem = Type.Object({ code: Ref(WebProblemCode), message: Type.String() });
export type WebProblem = Static<typeof WebProblem>;

export const WebArchiveExport = Type.Object({ character: Type.String() }, { additionalProperties: false });
export type WebArchiveExport = Static<typeof WebArchiveExport>;

export const WebArchivePhase = Enum(["uploading", "ready", "exporting", "importing", "imported", "failed", "uncertain"]);
export type WebArchivePhase = Static<typeof WebArchivePhase>;

export const WebArchiveResult = OneOf([
  Type.Object({ name: Type.Literal("export_character"), data: Ref(ExportCharacterResult) }),
  Type.Object({ name: Type.Literal("import_character"), data: Ref(ImportCharacterResult) }),
]);
export type WebArchiveResult = Static<typeof WebArchiveResult>;

export const WebArchiveInfo = Type.Object({
  id: Type.String(),
  filename: Type.String(),
  bytes: U64(),
  expires_at: U64(),
  phase: Ref(WebArchivePhase),
  downloadable: Type.Boolean(),
  result: Omittable(Ref(WebArchiveResult)),
  error: Omittable(Type.String()),
});
export type WebArchiveInfo = Static<typeof WebArchiveInfo>;

export const WebArchiveList = Type.Object({ archives: Type.Array(Ref(WebArchiveInfo)), max_upload_bytes: U64(), max_expanded_bytes: U64() });
export type WebArchiveList = Static<typeof WebArchiveList>;

export const WebRequestPhase = Enum(["running", "uncertain", "completed", "failed", "cancelled", "superseded"]);
export type WebRequestPhase = Static<typeof WebRequestPhase>;

export const WebRequestInfo = Type.Object({
  id: Type.String(),
  rid: Type.String(),
  operation: Type.String(),
  label: Type.String(),
  character: Nullable(Type.String()),
  thread: Nullable(Type.String()),
  started_at: U64(),
  expires_at: U64(),
  phase: Ref(WebRequestPhase),
  accepted: Type.Optional(Type.Boolean()),
  result: Omittable(Ref(OperationResponse)),
  result_omitted: Type.Boolean(),
  error: Omittable(Ref(Error)),
});
export type WebRequestInfo = Static<typeof WebRequestInfo>;

export const WebRequestList = Type.Object({ requests: Type.Array(Ref(WebRequestInfo)), max_records: U32(), max_result_bytes: U32() });
export type WebRequestList = Static<typeof WebRequestList>;

export const WebPreferences = Type.Object({ values: Dict(Type.String()) }, { additionalProperties: false });
export type WebPreferences = Static<typeof WebPreferences>;

export const WebPushKeys = Type.Object({ p256dh: Type.String({ maxLength: 128 }), auth: Type.String({ maxLength: 64 }) }, { additionalProperties: false });
export type WebPushKeys = Static<typeof WebPushKeys>;

export const WebPushTarget = Type.Object({ endpoint: Type.String({ maxLength: 2048 }), keys: Ref(WebPushKeys) }, { additionalProperties: false });
export type WebPushTarget = Static<typeof WebPushTarget>;

export const WebPushEndpoint = Type.Object({ endpoint: Type.String({ maxLength: 2048 }) }, { additionalProperties: false });
export type WebPushEndpoint = Static<typeof WebPushEndpoint>;

export const WebPushKey = Type.Object({ public_key: Type.String() }, { additionalProperties: false });
export type WebPushKey = Static<typeof WebPushKey>;

export const WebAttentionCheck = Type.Object({ type: Type.Literal("attention_check"), id: U64(), character: Type.String(), thread: Type.String() }, { additionalProperties: false });
export type WebAttentionCheck = Static<typeof WebAttentionCheck>;

export const WebAttention = Type.Object({ type: Type.Literal("attention"), id: U64(), looking: Type.Boolean() }, { additionalProperties: false });
export type WebAttention = Static<typeof WebAttention>;

export const WebNotification = Type.Object({
  type: Type.Literal("notification"),
  title: Type.String(),
  body: Type.String(),
  path: Type.String(),
  tag: Type.String(),
  picture: Type.Optional(Type.String()),
}, { additionalProperties: false });
export type WebNotification = Static<typeof WebNotification>;

export const WebDeviceKind = Enum(["browser", "cli", "automation"]);
export type WebDeviceKind = Static<typeof WebDeviceKind>;

export const WebDevice = Type.Object({
  id: Type.String(),
  kind: Ref(WebDeviceKind),
  name: Type.String(),
  created_at: U64(),
  last_used_at: Omittable(U64()),
  expires_at: Omittable(U64()),
  operations: Omittable(Type.Array(Type.String())),
  current: Type.Boolean(),
});
export type WebDevice = Static<typeof WebDevice>;

export const WebDeviceList = Type.Object({ devices: Type.Array(Ref(WebDevice)) });
export type WebDeviceList = Static<typeof WebDeviceList>;

export const WebAutomationKey = Type.Object({ name: Type.String(), operations: Type.Array(Type.String()) }, { additionalProperties: false });
export type WebAutomationKey = Static<typeof WebAutomationKey>;

export const WebNewDevice = Type.Object({ device: Ref(WebDevice), token: Type.String() });
export type WebNewDevice = Static<typeof WebNewDevice>;

export const WebDeviceChoice = Type.Object({ id: Type.String() }, { additionalProperties: false });
export type WebDeviceChoice = Static<typeof WebDeviceChoice>;

export const WebSignInStart = Type.Object({ name: Type.String(), password: Type.String() }, { additionalProperties: false });
export type WebSignInStart = Static<typeof WebSignInStart>;

export const WebSignInState = Type.Object({ password_set: Type.Boolean() });
export type WebSignInState = Static<typeof WebSignInState>;

export const WebPassword = Type.Object({ password: Type.String(), current: Omittable(Type.String()) }, { additionalProperties: false });
export type WebPassword = Static<typeof WebPassword>;

export const WebSignInGranted = Type.Object({ token: Type.String() });
export type WebSignInGranted = Static<typeof WebSignInGranted>;

export const WebHello = Type.Object({
  server_name: Type.String(),
  server_version: Type.String(),
  characters: Type.Array(Ref(CharacterInfo)),
  selected_character: Omittable(Type.String()),
  selected_thread: Omittable(Type.String()),
});
export type WebHello = Static<typeof WebHello>;

export const WebTransfer = Type.Object({ transfer: Type.String(), bytes: U64() });
export type WebTransfer = Static<typeof WebTransfer>;

export const webContracts = {
  login: WebLogin,
  session: WebSessionInfo,
  login_code: WebLoginCode,
  problem: WebProblem,
  archive_export: WebArchiveExport,
  archive_info: WebArchiveInfo,
  archive_list: WebArchiveList,
  request_info: WebRequestInfo,
  request_list: WebRequestList,
  preferences: WebPreferences,
  push_target: WebPushTarget,
  push_endpoint: WebPushEndpoint,
  push_key: WebPushKey,
  attention_check: WebAttentionCheck,
  attention: WebAttention,
  notification: WebNotification,
  device_list: WebDeviceList,
  automation_key: WebAutomationKey,
  new_device: WebNewDevice,
  device_choice: WebDeviceChoice,
  sign_in_start: WebSignInStart,
  sign_in_state: WebSignInState,
  password: WebPassword,
  sign_in_granted: WebSignInGranted,
  hello: WebHello,
  transfer: WebTransfer,
};
