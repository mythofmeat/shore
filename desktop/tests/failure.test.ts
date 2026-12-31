import { expect, test } from "bun:test";
import { describeHttpFailure, describeLoadFailure, retryDelay } from "../src/failure.ts";

test("the user is told why Shore doesn't open, and only what waiting can't help isn't tried again", () => {
  const failures = [
    ...["ERR_CONNECTION_REFUSED", "ERR_NAME_NOT_RESOLVED", "ERR_INVALID_HTTP_RESPONSE", "ERR_CERT_AUTHORITY_INVALID", "ERR_SSL_PROTOCOL_ERROR"].map(describeLoadFailure),
    describeHttpFailure(503),
  ];
  expect(failures.map(({ title, retryable }) => [title, retryable])).toEqual([
    ["Connection refused", true],
    ["Server not found", true],
    ["Not a Shore server", true],
    ["Secure connection failed", false],
    ["Secure connection failed", false],
    ["Shore is starting up", true],
  ]);
});

test("the app tries again after 5, 10 and 20 seconds, then every 30", () => {
  expect([1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([5, 10, 20, 30, 30, 30]);
});
