import type { ShoreRuntime } from "../../src/runtime.ts";
import { ZERO_USAGE } from "../../src/call_store.ts";
import { redactHeaders } from "../../src/llm/redact.ts";

export function seedDiagnosticFixture(runtime: ShoreRuntime, character: string): void {
  const store = runtime.callStore;
  if (store === undefined) throw new Error("Diagnostic fixture requires call capture");
  const ts = new Date("2026-09-01T12:00:00Z");
  for (const [index, text] of ["First captured request", "<img src=x onerror=alert('unsafe')>"].entries()) {
    const callId = `diagnostic-call-${String(index)}`;
    const body = JSON.stringify({ model: "fixture", input: text, api_key: "[redacted]", future_field: { inspectable: true } });
    store.recordCall({ call_id: callId, ts, character, call_type: "diagnostic_fixture", model: "fixture", provider: "fixture", usage: { ...ZERO_USAGE, input_tokens: 10 + index, output_tokens: 2 }, duration_ms: index + 1, finish_reason: "end_turn", request_body: body, response_body: JSON.stringify({ text: `Captured response ${String(index)}` }) });
    store.recordHttpCall({ call_id: callId, seq: 0, ts, character, call_type: "diagnostic_fixture", rid: `capture-${String(index)}`, method: "POST", url: "https://fixture.invalid/v1/messages", status: 200, status_text: "OK", duration_ms: 1, request_headers: redactHeaders([["Authorization", "private-fixture-key"], ["x-request-id", callId]]), request_body: new TextEncoder().encode(body), response_headers: redactHeaders([["Set-Cookie", "private-session-cookie"], ["content-type", "application/json"]]), response_body: new TextEncoder().encode('{"text":"Wire response"}') });
  }
}
