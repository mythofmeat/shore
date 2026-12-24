import { toolLoopEvents } from "./tool_loop.ts";
import { ZERO_USAGE, type CallRecord, type CallStore, type Usage as StoreUsage } from "../call_store.ts";
import { redactRequest } from "./redact.ts";
import { turnOf } from "../storage/footprints.ts";
import { newWireScope, withWireScope, wireScopedIteration } from "./wire_capture.ts";
import { providerEventIteration, withProviderEvents, type ProviderEvent } from "./provider_events.ts";
import type {
  GenerateResponse,
  SidecarProvider,
  SidecarRequest,
  StreamEvent,
  Usage,
} from "./types.ts";

export type CallRecorder = Pick<CallStore, "recordCall">;

let seq = 0;
function nextCallId(ts: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp =
    `${ts.getUTCFullYear()}${p(ts.getUTCMonth() + 1)}${p(ts.getUTCDate())}T` +
    `${p(ts.getUTCHours())}${p(ts.getUTCMinutes())}${p(ts.getUTCSeconds())}${p(ts.getUTCMilliseconds(), 3)}`;
  seq = (seq + 1) % 10000;
  return `${stamp}-${p(seq, 4)}`;
}

function requestSnapshot(req: SidecarRequest): Record<string, unknown> {
  const { context: _context, texts: _texts, ...rest } = redactRequest(req);
  return {
    ...rest,
    ...(Array.isArray(rest.messages) ? {
      messages: rest.messages.map((message) => ({
        ...message,
        ...(Array.isArray(message.content) ? { content: [...message.content] } : {}),
      })),
    } : {}),
    ...(Array.isArray(rest.system) ? { system: [...rest.system] } : {}),
    ...(Array.isArray(rest.tools) ? { tools: [...rest.tools] } : {}),
  };
}

function serializeRequest(snapshot: Record<string, unknown>, req: Pick<SidecarRequest, "sdk" | "model">): string {
  try {
    return JSON.stringify(snapshot);
  } catch {
    return JSON.stringify({ error: "request not serializable", sdk: req.sdk, model: req.model });
  }
}

function requestBody(req: SidecarRequest): string {
  return serializeRequest(requestSnapshot(req), req);
}

function storeUsage(usage: Usage | undefined): StoreUsage {
  if (usage === undefined) return ZERO_USAGE;
  return {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_read_tokens: usage.cache_read_tokens,
    cache_write_tokens: usage.cache_creation_tokens,
  };
}

function baseMetadata(req: SidecarRequest, ts: Date): Omit<CallRecord, "usage" | "request_body"> {
  const ctx = req.context;
  return {
    call_id: nextCallId(ts),
    ts,
    call_type: ctx?.call_type ?? null,
    character: ctx?.character ?? null,
    model: req.model,
    provider: req.provider_key ?? req.sdk,
    sdk: req.sdk,
    rid: ctx?.rid ?? null,
    thread: ctx?.thread ?? null,
    turn: turnOf(ctx) ?? null,
  };
}

function baseRecord(req: SidecarRequest, ts: Date): Omit<CallRecord, "usage"> {
  return {
    ...baseMetadata(req, ts),
    request_body: requestBody(req),
  };
}

export function capturedEvents(
  store: CallRecorder | undefined,
  req: SidecarRequest,
  start: () => AsyncIterable<StreamEvent>,
  now: () => number = Date.now,
): AsyncIterable<StreamEvent> {
  return store === undefined ? start() : recordEvents(store, req, start, now);
}

async function* recordEvents(
  store: CallRecorder,
  req: SidecarRequest,
  start: () => AsyncIterable<StreamEvent>,
  now: () => number,
): AsyncIterable<StreamEvent> {
  const ts = new Date();
  const startedAt = now();
  const base = baseMetadata(req, ts);
  const snapshot = requestSnapshot(req);
  const lines: string[] = [];
  let usage: Usage | undefined;
  let finishReason: string | undefined;
  let failure: string | undefined;

  const scope = newWireScope(base.call_id, {
    character: base.character,
    call_type: base.call_type,
    rid: base.rid,
  });

  try {
    const source = providerEventIteration(
      (event) => lines.push(JSON.stringify(event)),
      () => wireScopedIteration(scope, start),
    );
    for await (const event of source) {
      try {
        lines.push(JSON.stringify(event));
      } catch {
        lines.push(JSON.stringify({ type: event.type, error: "event not serializable" }));
      }
      if (event.type === "done" || event.type === "call_complete" || event.type === "error") {
        usage = event.usage ?? usage;
        if ("finish_reason" in event) finishReason = event.finish_reason;
      }
      if (event.type === "error") failure = event.message;
      yield event;
    }
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    try {
      store.recordCall({
        ...base,
        request_body: serializeRequest(snapshot, req),
        finish_reason: finishReason ?? null,
        usage: storeUsage(usage),
        duration_ms: now() - startedAt,
        error: failure ?? null,
        response_body: lines.length > 0 ? lines.join("\n") : null,
      });
    } catch {
    }
  }
}

const capturedProviders = new WeakMap<SidecarProvider, CallRecorder>();

export function withCallCapture(
  provider: SidecarProvider,
  store: CallRecorder | undefined,
  now: () => number = Date.now,
): SidecarProvider {
  if (store === undefined || capturedProviders.get(provider) === store) return provider;

  const write = (record: CallRecord): void => {
    try {
      store.recordCall(record);
    } catch {
    }
  };

  const wrapped: SidecarProvider = {
    streamWithTools(req, tools, signal, options) {
      return capturedEvents(store, req, () => toolLoopEvents(provider, req, tools, signal, options?.retry, options), now);
    },

    stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      return capturedEvents(store, req, () => provider.stream(req, signal), now);
    },

    async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
      const ts = new Date();
      const startedAt = now();
      const base = baseRecord(req, ts);
      const scope = newWireScope(base.call_id, {
        character: base.character,
        call_type: base.call_type,
        rid: base.rid,
      });
      const providerEvents: ProviderEvent[] = [];
      try {
        const response = await withProviderEvents(
          (event) => providerEvents.push(event),
          () => withWireScope(scope, () => provider.generate(req, signal)),
        );
        write({
          ...base,
          finish_reason: response.finish_reason,
          usage: storeUsage(response.usage),
          duration_ms: now() - startedAt,
          error: null,
          response_body: JSON.stringify({
            ...response,
            ...(providerEvents.length === 0 ? {} : { provider_events: providerEvents }),
          }),
        });
        return response;
      } catch (e) {
        write({
          ...base,
          finish_reason: null,
          usage: ZERO_USAGE,
          duration_ms: now() - startedAt,
          error: e instanceof Error ? e.message : String(e),
          response_body: providerEvents.length === 0 ? null : JSON.stringify({ provider_events: providerEvents }),
        });
        throw e;
      }
    },
  };
  capturedProviders.set(wrapped, store);
  return wrapped;
}

export function captureProviders<K extends string>(
  providers: Partial<Record<K, SidecarProvider>>,
  store: CallRecorder | undefined,
  now: () => number = Date.now,
): Partial<Record<K, SidecarProvider>> {
  if (store === undefined) return providers;
  const wrapped = new Map<SidecarProvider, SidecarProvider>();
  const out: Partial<Record<K, SidecarProvider>> = {};
  for (const [key, provider] of Object.entries(providers) as [K, SidecarProvider][]) {
    let w = wrapped.get(provider);
    if (w === undefined) {
      w = withCallCapture(provider, store, now);
      wrapped.set(provider, w);
    }
    out[key] = w;
  }
  return out;
}
