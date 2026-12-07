import { expect, test } from "bun:test";

import { agyRetryNotice } from "../src/llm/providers/agy_log.ts";

const NO_CAPACITY = "transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-hydrogen-high on the server: UNAVAILABLE (code 503): No capacity available for model gemini-4-hydrogen-high on the server";

test("a line in agy's log about a model call it will try again becomes a notice with agy's reason and the wait, without fractions of a second", () => {
  expect(agyRetryNotice(`I1207 17:06:00.840503     417 run.go:308] Run: attempt 1 failed (${NO_CAPACITY}), retrying in 1m0.194887327s`))
    .toBe(`agy's model call failed (${NO_CAPACITY}); agy is trying again in 1m0s`);
  expect(agyRetryNotice(`I1207 16:09:57.135611     374 run.go:308] Run: attempt 12 failed (${NO_CAPACITY}), retrying in 4s`))
    .toBe(`agy's model call failed (${NO_CAPACITY}); agy is trying again in 4s`);
  expect(agyRetryNotice("I1208 01:02:03.000000      9 run.go:308] Run: attempt 2 failed (deadline exceeded), retrying in 2.5s")).toBe("agy's model call failed (deadline exceeded); agy is trying again in 2s");
  expect(agyRetryNotice("I1208 01:02:03.000000      9 run.go:308] Run: attempt 2 failed (deadline exceeded), retrying in 750ms")).toBe("agy's model call failed (deadline exceeded); agy is trying again in 750ms");
});

test("any other line in agy's log is no notice", () => {
  for (const line of [
    "",
    "I1207 17:46:39.387672      69 server.go:1211] Creating new cascade trajectory (agentScript=true)",
    "I1207 16:27:49.503273     518 server.go:230] ACP Request received: session/prompt",
    "Run: attempt 1 failed (no capacity), retrying in 4s",
    "I1207 17:06:00.840503     417 run.go:308] Run: attempt 1 failed (no capacity), retrying in 4s and then some",
    "I1207 17:06:00.840503     417 run.go:308] Run: attempt one failed (no capacity), retrying in 4s",
    "I1207 17:06:00.840503     417 run.go:308] Run: attempt 3 failed (no capacity), giving up",
  ]) expect(agyRetryNotice(line)).toBeUndefined();
});
