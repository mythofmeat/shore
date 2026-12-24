import { AsyncLocalStorage } from "node:async_hooks";

import { redactHeaders } from "./redact.ts";

export interface WireScope {
  call_id: string;
  character: string | null;
  call_type: string | null;
  rid: string | null;
  seq: number;
}

export interface WireExchange {
  call_id: string;
  character: string | null;
  call_type: string | null;
  rid: string | null;
  seq: number;
  ts: Date;
  method: string;
  url: string;
  request_headers: [string, string][];
  request_body: Uint8Array | null;
  status: number | null;
  status_text: string | null;
  response_headers: [string, string][] | null;
  response_body: Uint8Array | null;
  duration_ms: number;
  error: string | null;
}

export type WireSink = (exchange: WireExchange) => void;

const scopes = new AsyncLocalStorage<WireScope>();
const MAX_CAPTURED_BODY_BYTES = 33_554_432;
const INSTALLED = Symbol.for("shore.wireCapture.installed");
let installedSink: WireSink | undefined;

export function newWireScope(
  call_id: string,
  fields: {
    character?: string | null | undefined;
    call_type?: string | null | undefined;
    rid?: string | null | undefined;
  },
): WireScope {
  return {
    call_id,
    character: fields.character ?? null,
    call_type: fields.call_type ?? null,
    rid: fields.rid ?? null,
    seq: 0,
  };
}

export function currentWireScope(): WireScope | undefined {
  return scopes.getStore();
}

export function outsideWireScope<T>(fn: () => T): T {
  return scopes.exit(fn);
}

export function withWireScope<T>(scope: WireScope, fn: () => T): T {
  return scopes.run(scope, fn);
}

export async function* wireScopedIteration<T>(
  scope: WireScope,
  start: () => AsyncIterable<T>,
): AsyncIterable<T> {
  const iterator = withWireScope(scope, () => start()[Symbol.asyncIterator]());
  try {
    for (;;) {
      const step = await withWireScope(scope, () => iterator.next());
      if (step.done === true) return;
      yield step.value;
    }
  } finally {
    await iterator.return?.(undefined);
  }
}

export function installWireCapture(sink: WireSink, now: () => number = Date.now): () => void {
  const target = globalThis as typeof globalThis & { [INSTALLED]?: true };
  if (target[INSTALLED] === true) return () => {};
  const upstream = globalThis.fetch;
  target[INSTALLED] = true;
  installedSink = sink;

  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const scope = scopes.getStore();
    if (scope === undefined) return await upstream(input, init);

    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const ts = new Date();
    const startedAt = now();
    const seq = scope.seq++;
    const cloned = request.body === null ? undefined : cloneRequest(request);
    const pendingRequestBody = cloned === undefined ? undefined : readRequestBody(cloned);

    const base = {
      call_id: scope.call_id,
      character: scope.character,
      call_type: scope.call_type,
      rid: scope.rid,
      seq,
      ts,
      method: request.method,
      url: request.url,
      request_headers: headerPairs(request.headers),
    };

    let response: Response;
    try {
      response = await upstream(request);
    } catch (e) {
      emit(sink, {
        ...base,
        request_body: pendingRequestBody === undefined ? null : await pendingRequestBody,
        status: null,
        status_text: null,
        response_headers: null,
        response_body: null,
        duration_ms: now() - startedAt,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }

    const responseHeaders = headerPairs(response.headers);
    const finish = (requestBody: Uint8Array | null, body: Uint8Array | null, error: string | null): void => {
      emit(sink, {
        ...base,
        request_body: requestBody,
        status: response.status,
        status_text: response.statusText,
        response_headers: responseHeaders,
        response_body: body,
        duration_ms: now() - startedAt,
        error,
      });
    };

    if (response.body === null || !bodyAllowed(response.status)) {
      finish(pendingRequestBody === undefined ? null : await pendingRequestBody, null, null);
      return response;
    }

    const [downstream, recorded] = response.body.tee();
    void drain(recorded).then(
      async (body) => finish(pendingRequestBody === undefined ? null : await pendingRequestBody, body, null),
      async (e: unknown) => finish(
        pendingRequestBody === undefined ? null : await pendingRequestBody,
        null,
        e instanceof Error ? e.message : String(e),
      ),
    );

    return new Response(downstream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = upstream;
    delete target[INSTALLED];
    installedSink = undefined;
  };
}

export function recordWireNote(note: { method: string; url: string; summary: string; body: unknown }): boolean {
  const scope = scopes.getStore();
  if (scope === undefined || installedSink === undefined) return false;
  emit(installedSink, {
    call_id: scope.call_id,
    character: scope.character,
    call_type: scope.call_type,
    rid: scope.rid,
    seq: scope.seq++,
    ts: new Date(),
    method: note.method,
    url: note.url,
    request_headers: [],
    request_body: new TextEncoder().encode(JSON.stringify(note.body)),
    status: null,
    status_text: note.summary,
    response_headers: null,
    response_body: null,
    duration_ms: 0,
    error: null,
  });
  return true;
}

function emit(sink: WireSink, exchange: WireExchange): void {
  try {
    sink(exchange);
  } catch {
  }
}

function bodyAllowed(status: number): boolean {
  return status !== 204 && status !== 205 && status !== 304;
}

function headerPairs(headers: Headers): [string, string][] {
  return redactHeaders([...headers.entries()].map(([name, value]) => [name, value]));
}

function cloneRequest(request: Request): { arrayBuffer(): Promise<ArrayBuffer> } | undefined {
  try {
    return request.clone();
  } catch {
    return undefined;
  }
}

async function readRequestBody(request: { arrayBuffer(): Promise<ArrayBuffer> }): Promise<Uint8Array | null> {
  try {
    const buffer = await request.arrayBuffer();
    return buffer.byteLength === 0 ? null : new Uint8Array(buffer);
  } catch {
    return null;
  }
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let step = await reader.read(); !step.done; step = await reader.read()) {
    if (total < MAX_CAPTURED_BODY_BYTES) {
      chunks.push(step.value);
      total += step.value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
