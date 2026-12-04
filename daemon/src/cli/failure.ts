export type FailureKind = "connect" | "disconnected" | "protocol" | "refused" | "unauthorized" | "provider" | "timeout" | "discovery";

const PREFIXES: Readonly<Record<FailureKind, string>> = {
  connect: "connection failed: ",
  disconnected: "",
  protocol: "protocol error: ",
  refused: "",
  unauthorized: "",
  provider: "provider error: ",
  timeout: "request timed out: ",
  discovery: "discovery error: ",
};

export class DaemonError extends Error {
  constructor(readonly kind: FailureKind, readonly detail: string, readonly retryAfterMs?: number) {
    super(`${PREFIXES[kind]}${detail}`);
  }
}
