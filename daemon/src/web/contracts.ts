import type { ValidateFunction } from "ajv/dist/2020.js";
import { contractValidator } from "../operations/validation.ts";
import type { WebArchiveExport, WebArchiveInfo, WebArchiveList, WebAttention, WebAutomationKey, WebDeviceChoice, WebDeviceList, WebLogin, WebLoginCode, WebNewDevice, WebPassword, WebPreferences, WebProblem, WebPushEndpoint, WebPushTarget, WebRequestInfo, WebRequestList, WebSessionInfo, WebSignInGranted, WebSignInStart, WebSignInState } from "../protocol/web.ts";
import schemas from "./schemas.generated.json" with { type: "json" };

let validator: ReturnType<typeof contractValidator> | undefined;

function onFirstUse<T>(schema: object): (value: unknown) => value is T {
  let valid: ValidateFunction<T> | undefined;
  return (value: unknown): value is T => (valid ??= (validator ??= contractValidator()).compile<T>(schema))(value);
}

export const validWebLogin = onFirstUse<WebLogin>(schemas.login);
export const validWebSession = onFirstUse<WebSessionInfo>(schemas.session);
export const validWebLoginCode = onFirstUse<WebLoginCode>(schemas.login_code);
export const validWebProblem = onFirstUse<WebProblem>(schemas.problem);
export const validWebArchiveExport = onFirstUse<WebArchiveExport>(schemas.archive_export);
export const validWebArchiveInfo = onFirstUse<WebArchiveInfo>(schemas.archive_info);
export const validWebArchiveList = onFirstUse<WebArchiveList>(schemas.archive_list);
export const validWebRequestInfo = onFirstUse<WebRequestInfo>(schemas.request_info);
export const validWebRequestList = onFirstUse<WebRequestList>(schemas.request_list);
export const validWebPreferences = onFirstUse<WebPreferences>(schemas.preferences);
export const validWebPushTarget = onFirstUse<WebPushTarget>(schemas.push_target);
export const validWebPushEndpoint = onFirstUse<WebPushEndpoint>(schemas.push_endpoint);
export const validWebAttention = onFirstUse<WebAttention>(schemas.attention);
export const validWebDeviceList = onFirstUse<WebDeviceList>(schemas.device_list);
export const validWebAutomationKey = onFirstUse<WebAutomationKey>(schemas.automation_key);
export const validWebNewDevice = onFirstUse<WebNewDevice>(schemas.new_device);
export const validWebDeviceChoice = onFirstUse<WebDeviceChoice>(schemas.device_choice);
export const validWebSignInStart = onFirstUse<WebSignInStart>(schemas.sign_in_start);
export const validWebSignInState = onFirstUse<WebSignInState>(schemas.sign_in_state);
export const validWebPassword = onFirstUse<WebPassword>(schemas.password);
export const validWebSignInGranted = onFirstUse<WebSignInGranted>(schemas.sign_in_granted);
