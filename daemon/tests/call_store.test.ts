import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { join } from "node:path";
import { constants as zlibConstants, zstdCompressSync } from "node:zlib";

import { CallStore, ZERO_USAGE, type CallRecord, type HttpExchangeRecord, type PayloadDiff } from "../src/call_store.ts";
import { required } from "../src/util/required.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const MIB_32 = 33_554_432;
const at = (second: number): Date => new Date(Date.UTC(2026, 10, 17, 12, 0, second));
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | null): string | null => bytes === null ? null : new TextDecoder().decode(bytes);

function zstd(data: Uint8Array): Uint8Array {
  return zstdCompressSync(data, { params: { [zlibConstants.ZSTD_c_compressionLevel]: 3, [zlibConstants.ZSTD_c_contentSizeFlag]: 0 } });
}

function recorded(store: CallStore, overrides: Partial<CallRecord> = {}): number {
  return store.recordCall({ call_id: "call-1", ts: at(0), character: "ada", call_type: "message", usage: ZERO_USAGE, request_body: "{}", ...overrides });
}

function exchange(overrides: Partial<HttpExchangeRecord> = {}): HttpExchangeRecord {
  return {
    call_id: "call-1", seq: 0, ts: at(0), character: "ada", method: "POST", url: "https://api.example/v1/messages", status: 200,
    request_headers: [], request_body: encode("{}"), response_headers: [], response_body: null, ...overrides,
  };
}

function limits(remaining: string): [string, string][] {
  return [["anthropic-ratelimit-requests-remaining", remaining]];
}

function request(messages: readonly string[]): string {
  return JSON.stringify({ model: "m", messages });
}

function stored(store: CallStore): { hash: string; compressed: number; data: Uint8Array }[] {
  return store.database.query("SELECT hash, compressed, data FROM capture_blobs ORDER BY rowid").all() as { hash: string; compressed: number; data: Uint8Array }[];
}

function count(store: CallStore, table: string): number {
  return (store.database.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function noise(bytes: number): Buffer {
  const blocks = Array.from({ length: Math.ceil(bytes / 32) }, (_unused, i) => createHash("sha256").update(String(i)).digest());
  return Buffer.concat(blocks).subarray(0, bytes);
}

function changes(diff: PayloadDiff | null): string[] | null {
  return diff === null ? null : diff.entries.map((entry) => entry.op === "equal" ? `=${String(entry.bytes)}` : `${entry.op === "added" ? "+" : "-"}${entry.text ?? ""}`);
}

describe("opening a call store", () => {
  test("a store on disk is readable only by its owner, keeps a write-ahead log and gives freed pages back a step at a time", () => {
    const path = join(mkdtempSync(testTmp("shore-call-store-")), "shore.db");
    const store = CallStore.open(path);
    try {
      expect([store.database.query("PRAGMA journal_mode").get(), store.database.query("PRAGMA auto_vacuum").get()]).toEqual([{ journal_mode: "wal" }, { auto_vacuum: 2 }]);
      expect([path, `${path}-wal`, `${path}-shm`].map((file) => statSync(file).mode & 0o777)).toEqual([0o600, 0o600, 0o600]);
    } finally {
      store.close();
    }
  });

  test("one from before payloads stopped recording their stored size still reads its payloads back, and takes new ones", () => {
    const path = join(mkdtempSync(testTmp("shore-call-store-")), "shore.db");
    const text = request(["kept"]);
    const bytes = encode(text);
    const hash = createHash("sha256").update(bytes).digest().subarray(0, 16);
    const old = new Database(path);
    old.run(`CREATE TABLE capture_blobs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, compressed INTEGER NOT NULL, data BLOB NOT NULL);
             CREATE TABLE capture_payloads (id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL, size INTEGER NOT NULL, stored INTEGER NOT NULL, chunks INTEGER NOT NULL, manifest BLOB NOT NULL);`);
    old.run("INSERT INTO capture_blobs (hash, size, compressed, data) VALUES (?1, ?2, 0, ?3)", [hash.toString("hex"), bytes.byteLength, bytes]);
    old.run("INSERT INTO capture_payloads (sha256, size, stored, chunks, manifest) VALUES ('', ?1, 99, 1, ?2)", [bytes.byteLength, zstd(hash)]);
    old.close();
    const store = CallStore.open(path);
    try {
      const fresh = store.storePayload(request(["new"]));
      expect([decode(store.loadPayload(1)), decode(store.loadPayload(fresh))]).toEqual([text, request(["new"])]);
    } finally {
      store.close();
    }
  });

  test("one source's transcripts are found through an index rather than by reading them all", () => {
    const store = CallStore.openInMemory();
    const plan = store.database.query(
      "EXPLAIN QUERY PLAN SELECT id FROM capture_transcripts WHERE source = ?1 AND (?2 IS NULL OR character = ?2) ORDER BY ts_unix DESC, id DESC LIMIT ?3",
    ).all("wake", "ada", 20) as { detail: string }[];
    expect(plan[0]?.detail).toStartWith("SEARCH capture_transcripts USING");
  });
});

describe("recording", () => {
  test("each record gives back the id it is listed under", () => {
    const store = CallStore.openInMemory();
    const call = recorded(store);
    const transcript = store.recordTranscript({ ts: at(1), source: "wake", character: "ada", iteration: 0, usage: ZERO_USAGE, entry_json: "{}" });
    const wire = [store.recordHttpCall(exchange()), store.recordHttpCall(exchange({ seq: 1 }))];
    expect([store.getCall(call)?.id, store.queryTranscripts("wake", "ada", 0).map((row) => row.id), store.httpCallsFor("call-1").map((row) => row.id)]).toEqual([call, [transcript], wire]);
    expect(wire[1]).toBe((wire[0] ?? 0) + 1);
  });

  test("a call keeps its time to the millisecond and its whole second for ordering", () => {
    const store = CallStore.openInMemory();
    recorded(store, { ts: new Date("2026-11-17T12:00:05.999Z") });
    recorded(store, { ts: new Date("2026-11-17T12:00:06Z") });
    expect(store.database.query("SELECT ts, ts_unix FROM capture_calls ORDER BY id").all()).toEqual([
      { ts: "2026-11-17T12:00:05.999+00:00", ts_unix: Date.UTC(2026, 10, 17, 12, 0, 5) / 1000 },
      { ts: "2026-11-17T12:00:06+00:00", ts_unix: Date.UTC(2026, 10, 17, 12, 0, 6) / 1000 },
    ]);
  });

  test("counts that are negative or endless read back as 0, and a duration that is endless as none", () => {
    const store = CallStore.openInMemory();
    const odd = recorded(store, { usage: { input_tokens: -3, output_tokens: Infinity, cache_read_tokens: 0, cache_write_tokens: 5 }, duration_ms: Infinity });
    const quick = recorded(store, { duration_ms: 0 });
    const late = recorded(store, { duration_ms: -4 });
    expect([store.getCall(odd)?.usage, store.getCall(odd)?.duration_ms, store.getCall(quick)?.duration_ms, store.getCall(late)?.duration_ms]).toEqual([
      { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 5 }, null, 0, 0,
    ]);
  });

  test("a transcript entry reads back parsed with its usage, or as its text when it isn't JSON", () => {
    const store = CallStore.openInMemory();
    const usage = { input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4 };
    store.recordTranscript({ ts: at(1), source: "wake", character: "ada", iteration: 0, usage, entry_json: '{"said":"hi"}' });
    store.recordTranscript({ ts: at(2), source: "wake", character: "ada", iteration: 1, usage: ZERO_USAGE, entry_json: "not json" });
    expect(store.queryTranscripts("wake", "ada", 0).map((row) => [row.entry, row.usage])).toEqual([["not json", ZERO_USAGE], [{ said: "hi" }, usage]]);
  });

  test("an exchange that got no reply lists no reply headers or body", () => {
    const store = CallStore.openInMemory();
    store.recordHttpCall(exchange({ status: null, error: "refused", response_headers: null, response_body: null }));
    expect(store.httpCallsFor("call-1").map((row) => [row.status, row.error, row.response_headers, row.response_body, row.response_bytes])).toEqual([[null, "refused", [], null, 0]]);
  });
});

describe("storing a payload", () => {
  test("a JSON request is kept in chunks, one for each message, each stored once, and reads back exactly", () => {
    const store = CallStore.openInMemory();
    const text = request(["same", "same", "other"]);
    const id = store.storePayload(text);
    expect(store.payloadChunks(id)?.map((chunk) => chunk.text)).toEqual(['{"model":"m","messages":[', '"same"', ",", '"same"', ",", '"other"', "]}"]);
    expect(decode(store.loadPayload(id))).toBe(text);
    const blobs = stored(store);
    const payload = store.database.query("SELECT size, chunks FROM capture_payloads WHERE id = ?1").get(id) as { size: number; chunks: number };
    expect([blobs.length, payload.size, payload.chunks]).toEqual([5, text.length, 7]);
  });

  test("chunks under 256 bytes are kept as they are, and longer ones are zstd-compressed at level 3, with no size in the frame, when that makes them smaller", () => {
    const store = CallStore.openInMemory();
    const prose = encode(Array.from({ length: 60 }, (_unused, i) => `line ${String(i % 37)} of the prompt ${String((i * 7) % 13)}\n`).join(""));
    const even = required(Array.from({ length: 64 }, (_unused, zeros) => Buffer.concat([noise(320), Buffer.alloc(zeros)])).find((chunk) => zstd(chunk).byteLength === chunk.byteLength));
    const chunks = [encode("a".repeat(255)), encode("a".repeat(256)), prose, noise(320), new Uint8Array(even)];
    const ids = chunks.map((chunk) => store.storePayload(chunk));
    expect(stored(store).map((blob) => [blob.compressed, blob.data.byteLength])).toEqual([
      [0, 255], [1, zstd(encode("a".repeat(256))).byteLength], [1, zstd(prose).byteLength], [0, 320], [0, even.byteLength],
    ]);
    expect(stored(store).filter((blob) => blob.compressed === 1).map((blob) => blob.data)).toEqual([zstd(encode("a".repeat(256))), zstd(prose)]);
    expect(ids.map((id) => store.loadPayload(id))).toEqual(chunks);
  });

  test("a request that starts with a byte order mark is kept whole, mark and all", () => {
    const store = CallStore.openInMemory();
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(request(["hello", "again"]))]);
    const id = store.storePayload(bytes);
    expect([store.payloadChunks(id)?.length, Buffer.from(store.loadPayload(id) ?? []).equals(bytes)]).toEqual([1, true]);
  });

  test("bytes that aren't UTF-8 are kept whole and read back exactly, even inside a JSON request", () => {
    const store = CallStore.openInMemory();
    const broken = Buffer.concat([Buffer.from('{"messages":["a'), Buffer.from([0xf0, 0x9f, 0x98]), Buffer.from('","b"]}')]);
    const ids = [store.storePayload(broken), store.storePayload(noise(100))];
    expect(ids.map((id) => store.payloadChunks(id)?.length)).toEqual([1, 1]);
    expect(ids.map((id) => store.loadPayload(id))).toEqual([new Uint8Array(broken), new Uint8Array(noise(100))]);
  });

  test("an inline image is kept as a reference, whether the payload came as text or as bytes", () => {
    const store = CallStore.openInMemory();
    const image = transparentPng(4, 4).toString("base64");
    const text = JSON.stringify({ messages: [{ type: "image", data: image }] });
    const loaded = [store.storePayload(text), store.storePayload(encode(text))].map((id) => decode(store.loadPayload(id)) ?? "");
    expect(loaded.map((payload) => [payload.includes(image), payload.includes("shore-image:sha256=")])).toEqual([[false, true], [false, true]]);
  });

  test("a payload over 32 MiB is cut to 32 MiB with a note of how much was kept, and one of exactly 32 MiB is kept whole", () => {
    const store = CallStore.openInMemory();
    const big = Buffer.alloc(MIB_32 + 1);
    for (let offset = 0; offset + 4 <= big.byteLength; offset += 4096) big.writeUInt32LE(offset, offset);
    const whole = store.loadPayload(store.storePayload(big.subarray(0, MIB_32)));
    const cut = store.loadPayload(store.storePayload(big)) ?? new Uint8Array();
    const note = `\n\n[shore: payload truncated, kept ${String(MIB_32)} of ${String(MIB_32 + 1)} bytes]`;
    expect([whole?.byteLength, cut.byteLength, decode(cut.subarray(MIB_32))]).toEqual([MIB_32, MIB_32 + note.length, note]);
    expect([big.subarray(0, MIB_32).equals(whole ?? new Uint8Array()), big.subarray(0, MIB_32).equals(cut.subarray(0, MIB_32))]).toEqual([true, true]);
  });
});

describe("comparing payloads", () => {
  test("two requests line up the chunks they share, and the comparison counts the chunks and bytes added, removed and kept", () => {
    const store = CallStore.openInMemory();
    const before = store.storePayload(request(["hello", "old"]));
    const after = store.storePayload(request(["hello", "new", "more"]));
    const diff = store.diffPayloads(before, after);
    expect(changes(diff)).toEqual(["=25", '=7', "=1", '-"old"', '+"new"', "+,", '+"more"', "=2"]);
    expect([diff?.from_payload, diff?.to_payload, diff?.chunks, diff?.bytes]).toEqual([
      before, after, { equal: 4, added: 3, removed: 1 }, { equal: 35, added: 12, removed: 5 },
    ]);
  });

  test("messages put in front of a request show as added, and the ones after them still line up", () => {
    const store = CallStore.openInMemory();
    const diff = store.diffPayloads(store.storePayload(request(["a", "b"])), store.storePayload(request(["new", "a", "b"])));
    expect(changes(diff)).toEqual(["=25", '+"new"', "+,", "=3", "=1", "=3", "=2"]);
  });

  test("messages dropped from the end show as removed, and added ones at the end as added", () => {
    const store = CallStore.openInMemory();
    const three = store.storePayload(request(["a", "b", "c"]));
    const one = store.storePayload(request(["a"]));
    expect(changes(store.diffPayloads(three, one))).toEqual(["=25", "=3", "-,", '-"b"', "-,", '-"c"', "=2"]);
    expect(changes(store.diffPayloads(one, three))).toEqual(["=25", "=3", "+,", '+"b"', "+,", '+"c"', "=2"]);
  });

  test("requests that start differently show the old start removed before the new one is added", () => {
    const store = CallStore.openInMemory();
    const diff = store.diffPayloads(store.storePayload(JSON.stringify({ model: "m", messages: ["a"] })), store.storePayload(JSON.stringify({ model: "n", messages: ["a"] })));
    expect(changes(diff)).toEqual(['-{"model":"m","messages":[', '+{"model":"n","messages":[', "=3", "=2"]);
  });

  test("a payload kept whole lines up with the same text sent as one message of a JSON request, either way round", () => {
    const store = CallStore.openInMemory();
    const whole = store.storePayload('"hello"');
    const json = store.storePayload(JSON.stringify({ messages: ["hello"] }));
    expect(changes(store.diffPayloads(whole, json))).toEqual(['+{"messages":[', "=7", "+]}"]);
    expect(changes(store.diffPayloads(json, whole))).toEqual(['-{"messages":[', "=7", "-]}"]);
  });

  test("a request cut short after its start shows everything after it removed", () => {
    const store = CallStore.openInMemory();
    const full = store.storePayload(request(["a", "b"]));
    const start = store.storePayload('{"model":"m","messages":[');
    expect(changes(store.diffPayloads(full, start))).toEqual(["=25", '-"a"', "-,", '-"b"', "-]}"]);
    expect(changes(store.diffPayloads(start, full))).toEqual(["=25", '+"a"', "+,", '+"b"', "+]}"]);
  });

  test("a payload compared with itself is all kept", () => {
    const store = CallStore.openInMemory();
    const id = store.storePayload(request(["a", "b"]));
    expect(changes(store.diffPayloads(id, id))).toEqual(["=25", "=3", "=1", "=3", "=2"]);
  });

  test("calls are compared by what they put on the wire when both were captured there, and not at all when only one was", () => {
    const store = CallStore.openInMemory();
    const first = recorded(store, { call_id: "call-1", request_body: request(["internal"]) });
    const second = recorded(store, { call_id: "call-2", ts: at(1), request_body: request(["internal"]) });
    const third = recorded(store, { call_id: "call-3", ts: at(2), request_body: request(["internal"]) });
    store.recordHttpCall(exchange({ call_id: "call-1", request_body: encode(request(["wire"])) }));
    store.recordHttpCall(exchange({ call_id: "call-2", request_body: encode(request(["wire", "more"])) }));
    const diff = store.diffCalls(first, second);
    expect([diff?.source, diff?.from_call, diff?.to_call, diff?.chunks]).toEqual(["wire", first, second, { equal: 3, added: 2, removed: 0 }]);
    expect([store.diffCalls(second, third), store.diffCalls(third, second)]).toEqual([null, null]);
  });
});

describe("damaged storage", () => {
  test("a payload that isn't there, or whose manifest isn't binary, reads as missing and can't be compared", () => {
    const store = CallStore.openInMemory();
    const call = recorded(store, { request_body: request(["a"]) });
    const other = recorded(store, { call_id: "call-2", ts: at(1), request_body: request(["b"]) });
    const payload = (store.database.query("SELECT request_payload_id AS id FROM capture_calls WHERE id = ?1").get(call) as { id: number }).id;
    expect([store.loadPayload(payload + 100), store.payloadChunks(payload + 100), store.diffPayloads(payload, payload + 100), store.diffPayloads(payload + 100, payload)]).toEqual([null, null, null, null]);
    store.database.run("UPDATE capture_payloads SET manifest = 'gone' WHERE id = ?1", [payload]);
    expect([store.loadPayload(payload), store.payloadChunks(payload), store.diffCalls(call, other), store.getCall(call)?.request]).toEqual([null, null, null, null]);
  });

  test("a payload with a missing or damaged chunk reads as missing, and lists that chunk as empty", () => {
    const store = CallStore.openInMemory();
    const id = store.storePayload(request(["missing", "damaged"]));
    const [, missing, , damaged] = store.payloadChunks(id) ?? [];
    store.database.run("DELETE FROM capture_blobs WHERE hash = ?1", [missing?.hash ?? ""]);
    expect(store.loadPayload(id)).toBeNull();
    store.database.run("INSERT INTO capture_blobs (hash, size, compressed, data) VALUES (?1, 9, 0, 'not bytes')", [missing?.hash ?? ""]);
    store.database.run("UPDATE capture_blobs SET data = 'not bytes' WHERE hash = ?1", [damaged?.hash ?? ""]);
    expect(store.loadPayload(id)).toBeNull();
    store.database.run("DELETE FROM capture_blobs WHERE hash = ?1", [missing?.hash ?? ""]);
    expect(store.payloadChunks(id)?.map((chunk) => [chunk.bytes, chunk.text])).toEqual([[25, '{"model":"m","messages":['], [0, null], [1, ","], [0, null], [2, "]}"]]);
  });

  test("exchange headers that aren't a list of pairs read as none", () => {
    const store = CallStore.openInMemory();
    const id = store.recordHttpCall(exchange({ request_headers: [["accept", "*/*"]], response_headers: [["server", "x"]] }));
    store.database.run("UPDATE capture_http_calls SET request_headers_zstd = ?1, response_headers_zstd = ?2 WHERE id = ?3", [zstd(encode("not json")), zstd(encode('{"server":"x"}')), id]);
    expect(store.httpCallsFor("call-1").map((row) => [row.request_headers, row.response_headers])).toEqual([[[], []]]);
  });
});

describe("rate limits", () => {
  test("each host's newest reply that carried limits gives its reading, past replies without them and addresses that aren't URLs", () => {
    const store = CallStore.openInMemory();
    store.recordHttpCall(exchange({ ts: at(0), url: "https://a.example/v1", response_headers: limits("1") }));
    store.recordHttpCall(exchange({ ts: at(1), url: "https://a.example/v1", response_headers: limits("2") }));
    store.recordHttpCall(exchange({ ts: at(2), url: "https://a.example/v1", response_headers: [["server", "x"]] }));
    store.recordHttpCall(exchange({ ts: at(3), url: "not a url", response_headers: limits("9") }));
    store.recordHttpCall(exchange({ ts: at(4), url: "https://b.example/v1", response_headers: [["server", "x"]] }));
    expect(store.latestRateLimits()).toEqual([{ host: "a.example", observed_at: "2026-11-17T12:00:01+00:00", requests_remaining: 2 }]);
  });

  test("only the newest forty replies are read for limits", () => {
    const store = CallStore.openInMemory();
    store.recordHttpCall(exchange({ url: "https://old.example/v1", response_headers: limits("1") }));
    for (let i = 0; i < 40; i += 1) store.recordHttpCall(exchange({ seq: i + 1, ts: at(1), url: "https://new.example/v1", response_headers: limits("5") }));
    expect(store.latestRateLimits().map((reading) => reading.host)).toEqual(["new.example"]);
  });
});

describe("forgetting a character", () => {
  test("removes its calls, transcripts and exchanges, says how many, and clears the payloads and chunks only they used", () => {
    const store = CallStore.openInMemory();
    recorded(store, { request_body: request(["ada's own"]) });
    store.recordTranscript({ ts: at(1), source: "wake", character: "ada", iteration: 0, usage: ZERO_USAGE, entry_json: "{}" });
    store.recordHttpCall(exchange({ request_body: encode("ada's wire") }));
    recorded(store, { call_id: "call-2", character: "bo", request_body: request(["bo's"]) });
    expect(store.forgetCharacter("ada")).toBe(3);
    expect([count(store, "capture_calls"), count(store, "capture_transcripts"), count(store, "capture_http_calls"), count(store, "capture_payloads")]).toEqual([1, 0, 0, 1]);
    expect(new Set(stored(store).map((blob) => decode(blob.data)))).toEqual(new Set(['{"model":"m","messages":[', '"bo\'s"', "]}"]));
    expect(count(store, "capture_blobs")).toBe(3);
  });
});

describe("moving inline images out of old captures", () => {
  function oldPayload(store: CallStore, text: string): number {
    const bytes = encode(text);
    const hash = createHash("sha256").update(bytes).digest().subarray(0, 16);
    store.database.run("INSERT OR IGNORE INTO capture_blobs (hash, size, compressed, data) VALUES (?1, ?2, 0, ?3)", [hash.toString("hex"), bytes.byteLength, bytes]);
    store.database.run("INSERT INTO capture_payloads (sha256, size, chunks, manifest) VALUES ('', ?1, 1, ?2)", [bytes.byteLength, zstd(hash)]);
    return (store.database.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
  }

  function oldCall(store: CallStore, text: string): number {
    const call = recorded(store);
    store.database.run("UPDATE capture_calls SET request_payload_id = ?1 WHERE id = ?2", [oldPayload(store, text), call]);
    return call;
  }

  const image = transparentPng(4, 4).toString("base64");
  const withImage = JSON.stringify({ data: image });

  test("each capture with an inline image points at a copy with a reference instead, and what only the old one used goes", () => {
    const store = CallStore.openInMemory();
    const call = oldCall(store, withImage);
    const plain = oldCall(store, JSON.stringify({ data: "none" }));
    const plainRequest = store.database.query("SELECT request_payload_id AS id FROM capture_calls WHERE id = ?1").get(plain);
    expect(store.referenceInlineImages()).toBe(1);
    const moved = store.getCall(call)?.request ?? "";
    expect([moved.includes(image), moved.includes("shore-image:sha256="), store.getCall(plain)?.request]).toEqual([false, true, JSON.stringify({ data: "none" })]);
    expect(store.database.query("SELECT request_payload_id AS id FROM capture_calls WHERE id = ?1").get(plain)).toEqual(plainRequest);
    expect([count(store, "capture_payloads"), stored(store).some((blob) => (decode(blob.data) ?? "").includes(image))]).toEqual([2, false]);
  });

  test("with nothing to move nothing changes, not even payloads nothing points at", () => {
    const store = CallStore.openInMemory();
    oldCall(store, JSON.stringify({ data: "none" }));
    store.storePayload("left over");
    expect(store.referenceInlineImages()).toBe(0);
    expect([count(store, "capture_payloads"), count(store, "capture_blobs")]).toEqual([3, 3]);
  });

  test("a capture that can't be read is passed over", () => {
    const store = CallStore.openInMemory();
    const call = oldCall(store, withImage);
    store.database.run("UPDATE capture_payloads SET manifest = ?1 WHERE id = (SELECT request_payload_id FROM capture_calls WHERE id = ?2)", [encode("not zstd"), call]);
    expect(store.referenceInlineImages()).toBe(0);
  });

  test("a capture whose old payload can't be removed is left as it was", () => {
    const store = CallStore.openInMemory();
    const call = oldCall(store, withImage);
    store.database.run("CREATE TRIGGER keep_payloads BEFORE DELETE ON capture_payloads BEGIN SELECT RAISE(ABORT, 'write failed'); END");
    expect(() => store.referenceInlineImages()).toThrow("write failed");
    expect(store.getCall(call)?.request).toBe(withImage);
  });
});
