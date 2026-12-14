export interface Failure { title: string; detail: string }

const UNREACHABLE: Failure = { title: "Daemon host unreachable", detail: "Check your network connection, VPN, or Tailscale." };
const NOT_SHORE: Failure = {
  title: "Not a Shore web server",
  detail: "Check the port and protocol. Shore listens on [daemon.web] bind_addr (default port 7340) and uses https:// only when tls_cert is configured.",
};

export function describeLoadFailure(error: string): Failure {
  switch (error) {
    case "ERR_CONNECTION_REFUSED":
      return { title: "Connection refused", detail: "Check that the daemon is running and that [daemon.web] is enabled for this host and port." };
    case "ERR_NAME_NOT_RESOLVED":
    case "ERR_NAME_RESOLUTION_FAILED":
      return { title: "Host not found", detail: "Check the hostname spelling. If using a Tailscale hostname, ensure Tailscale is connected." };
    case "ERR_CONNECTION_TIMED_OUT":
    case "ERR_TIMED_OUT":
    case "ERR_ADDRESS_UNREACHABLE":
    case "ERR_INTERNET_DISCONNECTED":
    case "ERR_NETWORK_CHANGED":
    case "ERR_CONNECTION_FAILED":
      return UNREACHABLE;
    case "ERR_EMPTY_RESPONSE":
    case "ERR_INVALID_HTTP_RESPONSE":
    case "ERR_INVALID_RESPONSE":
    case "ERR_CONNECTION_CLOSED":
    case "ERR_CONNECTION_RESET":
      return NOT_SHORE;
    case "ERR_UNSAFE_PORT":
      return { title: "Port blocked", detail: "Chromium blocks connections to this port. Change [daemon.web] bind_addr to another port, such as 7340." };
  }
  if (error.startsWith("ERR_CERT_") || error.startsWith("ERR_SSL_")) {
    return { title: "HTTPS connection failed", detail: "Check daemon.web.tls_cert, or use http:// if TLS is not enabled." };
  }
  return { title: "Failed to load Shore", detail: error };
}

export function describeHttpFailure(status: number): Failure {
  if (status === 503) return { title: "Daemon is still starting", detail: "The daemon is starting up. Shore will load automatically once it is ready." };
  return { title: `Server returned HTTP ${String(status)}`, detail: "Check that this address points to the Shore daemon's web listener." };
}

const RETRY_SECONDS = [2, 5, 10, 30];

export function retryDelay(attempt: number): number {
  return RETRY_SECONDS[Math.min(Math.max(attempt, 1), RETRY_SECONDS.length) - 1] ?? 30;
}
