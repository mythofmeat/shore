import type { WebRequestList } from "../protocol/web.ts";
import { validWebRequestList } from "./validators.generated.js";

export async function requestHistory(path: string): Promise<Response> {
  const response = await fetch(`/api/requests${path}`, { method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Could not load request history. Try again after reconnecting.");
  return response;
}

export async function listRequests(): Promise<WebRequestList> {
  const value: unknown = await (await requestHistory("/list")).json();
  if (!validWebRequestList(value)) throw new Error("Unexpected request history response from daemon. Reload the page.");
  return value;
}
