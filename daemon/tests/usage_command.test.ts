import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { CallStore } from "../src/call_store.ts";
import { CommandError } from "../src/commands/errors.ts";
import { usage } from "../src/commands/usage.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { freshLedger, type LedgerFixture } from "./support/ledger_fixture.ts";
import { rejectionOf } from "./support/outcome.ts";

const fixtures: LedgerFixture[] = [];

afterEach(() => {
  closeLedgers();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

function ledger(): string {
  const fixture = freshLedger();
  fixtures.push(fixture);
  return fixture.path;
}

function limited(): CallStore {
  const store = CallStore.openInMemory();
  store.recordHttpCall({
    call_id: "limits", seq: 0, ts: new Date("2026-12-01T12:00:00Z"), character: "ada", call_type: "message", rid: "limits", method: "POST",
    url: "https://api.anthropic.com/v1/messages", status: 200, status_text: "OK", duration_ms: 1, request_headers: [], request_body: new Uint8Array(),
    response_headers: [["anthropic-ratelimit-requests-limit", "1000"], ["anthropic-ratelimit-requests-remaining", "12"], ["anthropic-ratelimit-requests-reset", "2099-01-01T00:00:00Z"]],
    response_body: new Uint8Array(),
  });
  return store;
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  const error = await rejectionOf(promise);
  return error instanceof CommandError ? [error.code, error.message] : error;
}

test("the usage report shows the rate limits the providers' last replies carried, and none without a call store", async () => {
  const path = ledger();
  const report = await usage({ ledger: path, usage: {}, callStore: limited() }, {});
  expect("rate_limits" in report && report.rate_limits.map((reading) => reading.host)).toEqual(["api.anthropic.com"]);
  const bare = await usage({ ledger: path, usage: {} }, {});
  expect("rate_limits" in bare && bare.rate_limits).toEqual([]);
});

test("a grouping the report doesn't know is the caller's mistake, and a ledger it can't open is the daemon's, each saying why", async () => {
  expect(await refusal(usage({ ledger: ledger(), usage: {} }, { group_by: "colour" })))
    .toEqual(["invalid_request", "unknown usage dimension 'colour' (expected one of model, provider, call_type, kind, api_key, cost_source, schedule)"]);
  const folder = join(ledger(), "..", "a-folder");
  mkdirSync(folder);
  expect(await refusal(usage({ ledger: folder, usage: {} }, {}))).toEqual(["internal_error", `cannot open ledger at ${folder}`]);
});
