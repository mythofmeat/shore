export interface Failure { title: string; detail: string; retryable?: boolean; redirect?: string }

const UNREACHABLE: Failure = { title: "Server unreachable", detail: "Check your network connection, VPN, or Tailscale.", retryable: true };
const NOT_SHORE: Failure = {
  title: "Not a Shore server",
  detail: "Check the address, port (default 7340), and whether this server uses http:// or https://.",
  retryable: true,
};

export function describeLoadFailure(error: string): Failure {
  switch (error) {
    case "ERR_CONNECTION_REFUSED":
      return { title: "Connection refused", detail: "Make sure Shore is running and accepting connections at this address and port.", retryable: true };
    case "ERR_NAME_NOT_RESOLVED":
    case "ERR_NAME_RESOLUTION_FAILED":
      return { title: "Server not found", detail: "Check the hostname spelling. If you use Tailscale or a VPN, make sure it is connected.", retryable: true };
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
      return { title: "Port blocked", detail: "This port is blocked for web traffic. Run Shore on another port, such as 7340.", retryable: false };
  }
  if (error.startsWith("ERR_CERT_") || error.startsWith("ERR_SSL_")) {
    return { title: "Secure connection failed", detail: "Check the server’s HTTPS certificate, or use http:// if HTTPS is not enabled.", retryable: false };
  }
  return { title: "Couldn’t connect to Shore", detail: error, retryable: true };
}

export function describeHttpFailure(status: number): Failure {
  if (status === 503) return { title: "Shore is starting up", detail: "Waiting for the server to finish starting. Shore will open automatically.", retryable: true };
  if (status >= 500) return { title: `Server error (HTTP ${String(status)})`, detail: "The Shore server returned an error. Try again in a moment.", retryable: true };
  return { title: `Server returned HTTP ${String(status)}`, detail: "Check that this address points to your Shore server.", retryable: false };
}

const RETRY_SECONDS = [5, 10, 20, 30];

export function retryDelay(attempt: number): number {
  return RETRY_SECONDS[Math.min(Math.max(attempt, 1), RETRY_SECONDS.length) - 1] ?? 30;
}
