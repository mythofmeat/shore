import { expect, test } from "bun:test";
import { defaultWebConfig, type WebConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { webBinding } from "../src/web/policy.ts";

function binding(changes: Partial<WebConfig>): ReturnType<typeof webBinding> | string {
  try {
    return webBinding({ ...defaultWebConfig(), ...changes });
  } catch (error) {
    return (error as Error).message;
  }
}

const secure = (changes: Partial<WebConfig>) => { const bound = binding(changes); return typeof bound === "string" ? bound : bound.secure; };

test("a listening address is a host and a port up to 65535, with an IPv6 host in brackets, and nothing else", () => {
  expect([binding({ bind_addr: "[::1]:0" }), binding({ bind_addr: "shore.example:65535" }), binding({ bind_addr: "10.0.0.2:0080" })]).toEqual([
    { hostname: "::1", port: 0, secure: false }, { hostname: "shore.example", port: 65535, secure: false }, { hostname: "10.0.0.2", port: 80, secure: false },
  ]);
  expect(["shore.example:65536", "shore.example:99999999999999999999", "nowhere", "shore.example:", ":80", "shore.example:-1"].map((bind_addr) => binding({ bind_addr }))).toEqual([
    "Invalid daemon.web port", "Invalid daemon.web port", "daemon.web.bind_addr must be host:port", "daemon.web.bind_addr must be host:port", "daemon.web.bind_addr must be host:port", "daemon.web.bind_addr must be host:port",
  ]);
});

test("TLS takes a certificate and a key together, and either one alone is refused", () => {
  const both = "Set both daemon.web.tls_cert and daemon.web.tls_key";
  expect([secure({ tls_cert: "cert.pem", tls_key: "key.pem" }), secure({}), secure({ tls_cert: "cert.pem" }), secure({ tls_key: "key.pem" })]).toEqual([true, false, both, both]);
});

test("a listener takes from 1 to 256 connections, whole numbers only", () => {
  const refused = "daemon.web.max_connections must be between 1 and 256";
  expect([0, 1, 256, 257, 1.5, -3].map((max_connections) => secure({ max_connections }))).toEqual([refused, false, false, refused, refused, refused]);
});

test("a listener queues from 1 KiB to 128 MiB for each connection, whole bytes only", () => {
  const refused = "daemon.web.max_queued_bytes must be between 1024 and 134217728";
  expect([1023, 1024, 128 * 1024 * 1024, 128 * 1024 * 1024 + 1, 2048.5].map((max_queued_bytes) => secure({ max_queued_bytes }))).toEqual([refused, false, false, refused, refused]);
});

test("a browser stays signed in from one minute to a year, to the millisecond", () => {
  const refused = "daemon.web.session_lifetime must be between 1m and 365d";
  const year = 365 * 86_400_000;
  expect([59_999, 60_000, year, year + 1].map((millis) => secure({ session_lifetime: ConfigDuration.fromMillis(millis) }))).toEqual([refused, false, false, refused]);
});

test("a public origin is an exact HTTP or HTTPS origin, and an HTTPS one makes the listener secure", () => {
  const refused = "daemon.web.public_origin must be an exact HTTP(S) origin without a path";
  expect(["https://shore.example", "http://shore.example", "https://shore.example/shore", "ws://shore.example", "https://shore.example:443"].map((public_origin) => secure({ public_origin }))).toEqual([
    true, false, refused, refused, refused,
  ]);
  expect(secure({ public_origin: "http://shore.example", tls_cert: "cert.pem", tls_key: "key.pem" })).toBe(true);
});
