import { isAbortError, isTimeoutError } from "./abort.ts";
import { retryAfterMsFromError } from "./retry_after.ts";
import type { Timing, Usage } from "./types.ts";

export type LlmError =
  | { kind: "transport"; message: string }
  | { kind: "http_status"; status: number; body: string; retry_after_ms?: number }
  | { kind: "serialize"; message: string }
  | { kind: "deserialize"; message: string }
  | { kind: "incomplete_stream" }
  | {
      kind: "stream_errored";
      cause?: unknown;
      message: string;
      usage: Usage;
      timing: Timing;
      retry_after_ms?: number;
      timeout?: boolean;
    }
  | { kind: "missing_api_key"; var: string }
  | { kind: "launch_failed"; message: string }
  | { kind: "provider"; message: string }
  | { kind: "budget_blocked"; message: string; scope?: string; credential?: string }
  | { kind: "aborted"; message: string };

const LLM_ERROR_KINDS: ReadonlySet<string> = new Set([
  "transport",
  "http_status",
  "serialize",
  "deserialize",
  "incomplete_stream",
  "stream_errored",
  "missing_api_key",
  "launch_failed",
  "provider",
  "budget_blocked",
  "aborted",
]);

export function isLlmError(value: unknown): value is LlmError {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && LLM_ERROR_KINDS.has(kind);
}

export function noEnabledKeys(providerKey: string): string {
  return `Provider '${providerKey}' has no enabled keys`;
}

export function missingKeyText(source: string): string {
  if (source.startsWith("Provider ")) return `${source}. Enable or add one in Settings › Providers.`;
  return source.startsWith("stored key ")
    ? `The ${source} has no value saved. Add an API key in Settings › Providers.`
    : `API key environment variable ${source} is not set. Add a key in Settings › Providers or set ${source}.`;
}

const WEB_PAGE = /^<(?:!doctype\s+)?html\b/i;

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function wordsIn(answer: unknown): string | undefined {
  if (typeof answer === "string") {
    const text = answer.trim();
    if (WEB_PAGE.test(text)) return "";
    const parsed = parsedJson(text);
    return typeof parsed === "string" || (typeof parsed === "object" && parsed !== null) ? wordsIn(parsed) : text;
  }
  if (typeof answer !== "object" || answer === null) return undefined;
  const { error, message, detail, metadata } = answer as Record<string, unknown>;
  const { raw, provider_name: upstream } = (metadata ?? {}) as Record<string, unknown>;
  const said = [raw, typeof error === "object" ? error : undefined, message, detail, error].map(wordsIn).filter((words) => words !== undefined);
  const words = said.find((each) => each !== "") ?? said[0];
  return words !== undefined && words !== "" && typeof upstream === "string" ? `[${upstream}] ${words}` : words;
}

function statusLabel(status: number): string | undefined {
  if (status < 500) return undefined;
  return status === 502 ? "Bad gateway" : status === 503 ? "Service unavailable" : status === 504 ? "Gateway timeout" : status === 529 ? "Provider overloaded" : "Upstream server error";
}

function describeHttp(status: number, body: string): string {
  const words = wordsIn(body) ?? body;
  const said = words === "" ? statusLabel(status) : words.trim().replace(/\s+/g, " ");
  return `HTTP ${String(status)}${said === undefined ? "" : `: ${said}`}`;
}

export function describeError(e: unknown): string {
  if (e instanceof Error) {
    if (statusOf(e) !== undefined) return describeLlmError(toLlmError(e));
    const said = wordsIn((e as { error?: unknown }).error);
    return said === undefined || said === "" ? e.message : said;
  }
  if (isLlmError(e)) return describeLlmError(e);
  return String(e);
}

export function describeLlmError(error: LlmError): string {
  switch (error.kind) {
    case "transport":
      return `Request failed: ${error.message}`;
    case "http_status":
      return describeHttp(error.status, error.body);
    case "serialize":
      return `Failed to encode request: ${error.message}`;
    case "deserialize":
      return `Failed to read provider response: ${error.message}`;
    case "incomplete_stream":
      return "The model stream ended unexpectedly before finishing.";
    case "stream_errored":
      return `Stream interrupted: ${error.message}`;
    case "missing_api_key":
      return missingKeyText(error.var);
    case "launch_failed":
      return error.message;
    case "provider":
      return `Provider error: ${error.message}`;
    case "budget_blocked":
      return error.message;
    case "aborted":
      return `Request cancelled: ${error.message}`;
  }
}

function errorChain(e: unknown): Error[] {
  const out: Error[] = [];
  let current = e;
  while (current instanceof Error) {
    out.push(current);
    current = current.cause;
  }
  return out;
}

export interface BudgetStop {
  message: string;
  summary: string | undefined;
  resetAt: string | undefined;
}

export function budgetStopIn(e: unknown): BudgetStop | undefined {
  const chain = errorChain(e);
  const blocked = chain.find((part) => part.name === "BudgetBlocked");
  if (blocked === undefined) return undefined;

  const summary = (blocked as Error & { summary?: unknown }).summary;
  return {
    message: blocked.message,
    summary: typeof summary === "string" ? summary : undefined,
    resetAt: resetAtIn(e),
  };
}

export function resetAtIn(e: unknown): string | undefined {
  for (const part of errorChain(e)) {
    const value = (part as Error & { resetAt?: unknown }).resetAt;
    if (typeof value === "string") return value;
  }
  return undefined;
}

function messageOf(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string") return message;
    try {
      return JSON.stringify(err) ?? "unknown error";
    } catch {
      return "unknown error";
    }
  }
  return String(err);
}

function statusOf(err: object): number | undefined {
  for (const field of ["statusCode", "status"] as const) {
    const raw = (err as Record<string, unknown>)[field];
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= 100 && raw <= 599) return raw;
  }
  return undefined;
}

function answerIn(message: string, status: number): string {
  const said = message.replace(/ \((?:request_id: \S+, )?path: \S+\)$/, "").replace(/^got status: \w+\. (?=\{)/, "");
  const answer = said.startsWith(`${String(status)} `) ? said.slice(4) : said;
  return answer === "status code (no body)" ? "" : answer;
}

function bodyOf(err: object, status: number): string {
  for (const field of ["responseBody", "body"] as const) {
    const raw = (err as Record<string, unknown>)[field];
    if (typeof raw === "string") {
      if (raw.trim() !== "") return raw;
    } else if (raw !== undefined && raw !== null) {
      try {
        return JSON.stringify(raw) ?? "";
      } catch {
        break;
      }
    }
  }
  const err2 = (err as { error?: unknown }).error;
  if (err2 !== undefined && err2 !== null) {
    try {
      return JSON.stringify(err2) ?? "";
    } catch {
    }
  }
  return answerIn(messageOf(err), status);
}

export function toLlmError(err: unknown): LlmError {
  if (isLlmError(err)) return err;
  if (isAbortError(err)) {
    return { kind: "aborted", message: messageOf(err) };
  }
  if (typeof err !== "object" || err === null) {
    return { kind: "transport", message: messageOf(err) };
  }

  const status = statusOf(err);
  if (status !== undefined) {
    const retryAfter = retryAfterMsFromError(err);
    return {
      kind: "http_status",
      status,
      body: bodyOf(err, status),
      ...(retryAfter === undefined ? {} : { retry_after_ms: retryAfter }),
    };
  }

  const message = messageOf(err);
  if (isTimeoutError(err)) {
    return { kind: "transport", message: `the request timed out: ${message}` };
  }
  return { kind: "transport", message };
}
