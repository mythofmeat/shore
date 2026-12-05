import { afterEach, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { getEventListeners } from "node:events";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseOperationInput } from "../src/operations/contracts.ts";
import { required } from "../src/util/required.ts";
import { Server } from "../src/swp/server.ts";
import { ArchiveTransferError, ArchiveTransfers } from "../src/web/archives.ts";
import { type WebSession } from "../src/web/auth.ts";
import { archiveFixture, exportOutput, owner, startWhenFree, upload } from "./support/archive_transfers.ts";
import { rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const realOpen = fsPromises.open;

async function refusal(work: Promise<unknown> | (() => unknown)): Promise<unknown> {
  try {
    await (typeof work === "function" ? work() : work);
  } catch (error) {
    return error instanceof ArchiveTransferError ? [error.status, error.message] : error instanceof Error ? error.message : error;
  }
  return "accepted";
}

function bytes(length: number, fill = 120): Uint8Array<ArrayBuffer> {
  return new Uint8Array(length).fill(fill);
}

function handFed() {
  const asking: ((piece: Uint8Array | undefined) => void)[] = [];
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => new Promise<void>((resolve) => {
      asking.push((piece) => { if (piece === undefined) controller.close(); else controller.enqueue(piece); resolve(); });
    }),
  }, { highWaterMark: 0 });
  const asked = () => settle(() => asking.length > 0);
  const send = async (piece?: Uint8Array): Promise<void> => {
    await asked();
    asking.shift()?.(piece);
    if (piece !== undefined) await asked();
  };
  return { body, send };
}

function downloading(signal?: AbortSignal): Request {
  return new Request("http://localhost/api/archives/download", { method: "POST", ...(signal === undefined ? {} : { signal }) });
}

async function exported(limits: Parameters<typeof archiveFixture>[1] = {}, contents?: Uint8Array) {
  const f = await archiveFixture(cleanups, limits); const a = owner();
  const info = f.transfers.export(a.session, "ada");
  const route = await f.next(); await f.finish(route, "completed", contents);
  await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  const whenFree = async (request = downloading()): Promise<Response> => {
    const deadline = performance.now() + 5_000;
    for (;;) {
      try {
        return await f.transfers.download(a.session, info.id, request);
      } catch (error) {
        if (!(error instanceof ArchiveTransferError && error.message === "The export is not ready to download") || performance.now() > deadline) throw error;
      }
      await Bun.sleep(5);
    }
  };
  return { f, a, info, path: exportOutput(route), whenFree };
}

function reader(response: Response) {
  if (response.body === null) throw new Error("The download has no body");
  return response.body.getReader();
}

async function chunks(response: Response, gapMs: number): Promise<number[]> {
  const read = reader(response);
  const sizes: number[] = [];
  for (let next = await read.read(); !next.done; next = await read.read()) {
    sizes.push((next.value as Uint8Array).byteLength);
    jest.advanceTimersByTime(gapMs);
  }
  return sizes;
}

async function settle(holds: () => boolean, turns = 1_000_000): Promise<void> {
  for (let turn = 0; turn < turns && !holds(); turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

function lasting(session: WebSession): WebSession {
  return { ...session, expiresAt: Date.now() + 60 * 60_000 };
}

const tooMany = [429, "Too many exports and imports are kept; remove a finished one first"];

test("transfer limits must each be a positive whole number, and one is enough", () => {
  const server = new Server();
  for (const limits of [{ artifacts: 0 }, { perSession: -1 }, { uploadBytes: 1.5 }, { requestMs: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(() => new ArchiveTransfers(server, () => true, limits)).toThrow("Transfer limits must be positive safe integers");
  }
  expect(() => new ArchiveTransfers(server, () => true, { artifacts: 1, perSession: 1, uploadBytes: 1, totalBytes: 1 })).not.toThrow();
});

test("an upload is refused with its reason, and nothing of it kept, when its type, size, name or bytes are wrong", async () => {
  const f = await archiveFixture(cleanups, { uploadBytes: 16 }); const a = owner();
  const named = (filename: string) => upload("x", { "x-shore-filename": filename });
  const refused: [Request, unknown][] = [
    [upload("x", { "content-type": "text/plain" }), [400, "Upload the file's bytes as application/octet-stream"]],
    [upload("x", { "content-length": "-1" }), [413, "The file is bigger than an upload can be"]],
    [upload("x", { "content-length": "17" }), [413, "The file is bigger than an upload can be"]],
    [upload(new ReadableStream({ start(controller) { controller.enqueue(bytes(10)); controller.enqueue(bytes(7)); controller.close(); } })), [413, "The file is bigger than an upload can be"]],
    [named("%ZZ"), [400, "Invalid file name"]],
    [named("folder/"), [400, "Invalid file name"]],
    [named("y".repeat(201)), [400, "Invalid file name"]],
    [named("a%1Fb"), [400, "Invalid file name"]],
    [named("a%7Fb"), [400, "Invalid file name"]],
    [new Request("http://localhost/api/archives", { method: "POST", headers: { "content-type": "application/octet-stream" } }), [400, "Choose a file to import"]],
    [upload(new ReadableStream({ start(controller) { controller.enqueue("text"); controller.close(); } })), [400, "Expected the file's bytes"]],
    [upload(""), [400, "The upload is empty or incomplete"]],
    [upload("short", { "content-length": "10" }), [400, "The upload is empty or incomplete"]],
  ];
  for (const [request, reason] of refused) expect(await refusal(f.transfers.upload(a.session, request))).toEqual(reason);
  expect(f.transfers.list(a.session).archives).toEqual([]);
});

test("an upload right at each limit is taken: a name one character or 200 long, a space in it, and exactly the most bytes, declared or not", async () => {
  const f = await archiveFixture(cleanups, { uploadBytes: 16 }); const a = owner();
  const taken: [string, number, string][] = [];
  for (const request of [
    upload("x", { "x-shore-filename": "a" }),
    upload("x", { "x-shore-filename": "y".repeat(200) }),
    upload("x", { "x-shore-filename": "my archive.tar.gz" }),
    upload(bytes(16), { "content-length": "16" }),
    upload(new ReadableStream({ start(controller) { controller.enqueue(bytes(10)); controller.enqueue(bytes(6)); controller.close(); } })),
  ]) {
    const info = await f.transfers.upload(a.session, request);
    taken.push([info.filename, info.bytes, info.phase]);
    await f.transfers.remove(a.session, info.id);
  }
  expect(taken).toEqual([["a", 1, "ready"], ["y".repeat(200), 1, "ready"], ["my archive.tar.gz", 1, "ready"], ["ada.tar.gz", 16, "ready"], ["ada.tar.gz", 16, "ready"]]);
});

test("the transfers kept are bounded overall, per sign-in and by the bytes they hold, each up to its limit exactly", async () => {
  const sent = async (f: Awaited<ReturnType<typeof archiveFixture>>, session: WebSession, length: number) => refusal(f.transfers.upload(session, upload(bytes(length))));

  const overall = await archiveFixture(cleanups, { artifacts: 2 });
  expect([await sent(overall, owner().session, 4), await sent(overall, owner().session, 4), await sent(overall, owner().session, 4)]).toEqual(["accepted", "accepted", tooMany]);

  const each = await archiveFixture(cleanups, { perSession: 2 }); const a = owner();
  expect([await sent(each, a.session, 4), await sent(each, a.session, 4), await sent(each, a.session, 4), await sent(each, owner().session, 4)]).toEqual(["accepted", "accepted", tooMany, "accepted"]);

  const held = await archiveFixture(cleanups, { uploadBytes: 10, totalBytes: 24 });
  expect([await sent(held, owner().session, 4), await sent(held, owner().session, 10), await sent(held, owner().session, 6), await sent(held, owner().session, 1)]).toEqual(["accepted", "accepted", "accepted", tooMany]);
});

test("a set of transfers that has closed, or a sign-in that has ended, can't start another", async () => {
  const f = await archiveFixture(cleanups); const a = owner(); const gone = owner();
  gone.controller.abort();
  const signedOut = [401, "Sign in again before exporting or importing"];
  expect(await refusal(f.transfers.upload(gone.session, upload()))).toEqual(signedOut);
  await f.transfers.close();
  expect(await refusal(() => f.transfers.export(a.session, "ada"))).toEqual(signedOut);
});

test("an upload that stops sending is cut off as stalled, and one whose request has already ended stops at once", async () => {
  const f = await archiveFixture(cleanups, { requestMs: 100 }); const a = owner();
  expect(await refusal(f.transfers.upload(a.session, upload(new ReadableStream({ start(controller) { controller.enqueue(bytes(5)); } }))))).toBe("The transfer stalled");
  const ended = AbortSignal.abort(new Error("the browser went away"));
  expect(await rejectionOf(f.transfers.upload(a.session, upload(new ReadableStream({}), {}, ended)))).toBe(ended.reason);
  expect(f.transfers.list(a.session).archives).toEqual([]);
});

test("an upload is not cut off while its bytes keep coming, one at a time, but empty pieces are no progress, from the first one on", async () => {
  const f = await archiveFixture(cleanups, { requestMs: 400 }); const a = owner();
  jest.useFakeTimers();
  try {
    const slow = handFed();
    const sent = f.transfers.upload(a.session, upload(slow.body));
    for (let piece = 0; piece < 12; piece += 1) { await slow.send(bytes(1)); jest.advanceTimersByTime(399); }
    await slow.send();
    const info = await sent;
    expect([info.bytes, info.phase]).toEqual([12, "ready"]);
    const empty = handFed();
    let outcome: unknown = "sending";
    void refusal(f.transfers.upload(a.session, upload(empty.body))).then((reason) => { outcome = reason; });
    await empty.send(bytes(0));
    for (const gap of [100, 100, 100, 99]) { jest.advanceTimersByTime(gap); await empty.send(bytes(0)); }
    const before = outcome;
    jest.advanceTimersByTime(1);
    await settle(() => outcome !== "sending");
    expect([before, outcome]).toEqual(["sending", "The transfer stalled"]);
  } finally { jest.useRealTimers(); }
});

test("an upload that fails part way tells its sender to stop and lets go of the request's body", async () => {
  const f = await archiveFixture(cleanups, { uploadBytes: 16 }); const a = owner();
  let stopped = false;
  const request = upload(new ReadableStream({ start(controller) { controller.enqueue(bytes(10)); controller.enqueue(bytes(7)); }, cancel() { stopped = true; } }));
  expect(await refusal(f.transfers.upload(a.session, request))).toEqual([413, "The file is bigger than an upload can be"]);
  expect([stopped, request.body?.locked]).toEqual([true, false]);
});

test("an upload is stored whole on a disk that takes one byte at a time, and refused by one that takes none", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  let take = 1;
  const stored: string[] = [];
  const opened = spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
    const file = await realOpen(path, flags, mode);
    stored.push(String(path));
    const write = async (buffer: Uint8Array, offset: number, length: number) => {
      if (offset + length > buffer.byteLength) throw new RangeError("The write runs past the end of the bytes");
      return file.write(buffer, offset, Math.min(length, take));
    };
    return { write, close: () => file.close() } as unknown as fsPromises.FileHandle;
  });
  try {
    const info = await f.transfers.upload(a.session, upload("archive bytes"));
    expect([info.bytes, await readFile(stored[0] ?? "", "utf8")]).toEqual([13, "archive bytes"]);
    take = 0;
    expect(await refusal(f.transfers.upload(a.session, upload("archive bytes")))).toBe("Could not store the file");
  } finally { opened.mockRestore(); }
  expect(f.transfers.list(a.session).archives).toHaveLength(1);
});

test("an upload whose sign-in ends as its file is being closed is not kept", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const opened = spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
    const file = await realOpen(path, flags, mode);
    return { write: file.write.bind(file), close: async () => { a.controller.abort(); await file.close(); } } as unknown as fsPromises.FileHandle;
  });
  try {
    expect(await rejectionOf(f.transfers.upload(a.session, upload()))).toMatchObject({ name: "AbortError" });
  } finally { opened.mockRestore(); }
});

test("a finished upload or download leaves no stall timer behind", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const { f: g, a: b, info } = await exported();
  jest.useFakeTimers();
  try {
    const uploaded = await f.transfers.upload(a.session, upload());
    await f.transfers.remove(a.session, uploaded.id);
    expect(jest.getTimerCount()).toBe(0);
    expect(await (await g.transfers.download(b.session, info.id, downloading())).text()).toBe("download archive");
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test("an export starts empty, downloads once and whole as a tar named for its character, and is then gone; an upload never downloads", async () => {
  const f = await archiveFixture(cleanups, { uploadBytes: 16 }); const a = owner();
  const info = f.transfers.export(a.session, "ada");
  expect(info).toEqual({ id: info.id, filename: "ada.shore.tar", bytes: 0, expires_at: info.expires_at, phase: "exporting", downloadable: false });
  await f.finish(await f.next());
  await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  const notReady = [409, "The export is not ready to download"];
  const uploaded = await f.transfers.upload(a.session, upload());
  expect(await refusal(f.transfers.download(a.session, uploaded.id, downloading()))).toEqual(notReady);
  const response = await f.transfers.download(a.session, info.id, downloading());
  expect(["content-type", "content-length", "content-disposition"].map((name) => response.headers.get(name))).toEqual(["application/x-tar", "16", "attachment; filename=\"character.shore.tar\"; filename*=UTF-8''ada.shore.tar"]);
  expect(await refusal(f.transfers.download(a.session, info.id, downloading()))).toEqual(notReady);
  expect(await refusal(f.transfers.remove(a.session, info.id))).toEqual([409, "Wait for the active transfer to finish before removing it"]);
  expect(await response.text()).toBe("download archive");
  await until(() => f.transfers.list(a.session).archives.every((archive) => archive.id !== info.id), "the downloaded export to go");
});

test("a download comes in 64 KiB pieces for as long as the browser keeps reading", async () => {
  const { f, a, info } = await exported({ requestMs: 400 }, bytes(6 * 64 * 1024 + 1000));
  jest.useFakeTimers();
  try {
    expect(await chunks(await f.transfers.download(a.session, info.id, downloading()), 399)).toEqual([...Array.from({ length: 6 }, () => 65536), 1000]);
  } finally { jest.useRealTimers(); }
});

test("a download cut off or already over keeps the export for another try", async () => {
  const contents = bytes(6 * 64 * 1024 + 1000);
  const { f, a, info, whenFree } = await exported({}, contents);
  const interrupted = new AbortController();
  const cut = reader(await whenFree(downloading(interrupted.signal)));
  await cut.read();
  interrupted.abort();
  expect(await refusal(cut.read())).toBe("The download was interrupted");
  expect(await refusal((await whenFree(downloading(AbortSignal.abort()))).text())).toBe("The download was interrupted");
  expect(f.transfers.get(a.session, info.id).phase).toBe("ready");
  expect(new Uint8Array(await (await whenFree()).arrayBuffer())).toEqual(contents);
});

test("a download the browser cancels keeps the export, one whose file comes up short stops with an error and keeps it too, and one whose file has gone says so", async () => {
  const contents = bytes(2 * 64 * 1024);
  const { f, a, info, path, whenFree } = await exported({}, contents);
  const cancelled = reader(await whenFree());
  await cancelled.read();
  await Bun.sleep(50);
  await cancelled.cancel();
  const response = await whenFree();
  await writeFile(path, "");
  expect(await refusal(response.text())).toBe("The download was incomplete");
  expect(f.transfers.get(a.session, info.id).phase).toBe("ready");
  expect(await refusal(whenFree())).toEqual([409, "The export changed; export the character again"]);
  await rm(path);
  expect(await rejectionOf(whenFree())).toMatchObject({ code: "ENOENT" });
  await writeFile(path, contents);
  expect(new Uint8Array(await (await whenFree()).arrayBuffer())).toEqual(contents);
});

test("a download whose sign-in ends while its file is being opened is refused", async () => {
  const { f, a, info } = await exported();
  const opened = spyOn(fsPromises, "open").mockImplementationOnce(async (path, flags) => { a.controller.abort(); return realOpen(path, flags); });
  try {
    expect(await rejectionOf(f.transfers.download(a.session, info.id, downloading()))).toMatchObject({ name: "AbortError" });
  } finally { opened.mockRestore(); }
});

test("closing the transfers waits for a download under way to let go of its file", async () => {
  const { f, a, info } = await exported({}, bytes(3 * 64 * 1024));
  let closed = false;
  const opened = spyOn(fsPromises, "open").mockImplementation(async (path, flags) => {
    const file = await realOpen(path, flags);
    return { stat: file.stat.bind(file), read: file.read.bind(file), close: async () => { await Bun.sleep(30); await file.close(); closed = true; } } as unknown as fsPromises.FileHandle;
  });
  try {
    await reader(await f.transfers.download(a.session, info.id, downloading())).read();
    await f.transfers.close();
    expect(closed).toBe(true);
  } finally { opened.mockRestore(); }
});

test("a download cut off in the middle of a read gives up its claim once, and the download after it keeps its own", async () => {
  const { f, a, info, whenFree } = await exported({}, bytes(3 * 64 * 1024));
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let held = true;
  const opened = spyOn(fsPromises, "open").mockImplementation(async (path, flags) => {
    const file = await realOpen(path, flags);
    const hold = held;
    const read = async (...args: Parameters<typeof file.read>) => {
      if (!hold) return file.read(...args);
      started.resolve();
      await resume.promise;
      try { return await file.read(...args); } finally { finished.resolve(); }
    };
    return { stat: file.stat.bind(file), read, close: file.close.bind(file) } as unknown as fsPromises.FileHandle;
  });
  try {
    const interrupted = new AbortController();
    const first = reader(await f.transfers.download(a.session, info.id, downloading(interrupted.signal)));
    const reading = first.read();
    await started.promise;
    interrupted.abort();
    expect(await refusal(reading)).toBe("The download was interrupted");
    held = false;
    const second = await whenFree();
    resume.resolve();
    await finished.promise;
    await Bun.sleep(50);
    expect(await refusal(f.transfers.download(a.session, info.id, downloading()))).toEqual([409, "The export is not ready to download"]);
    expect((await second.arrayBuffer()).byteLength).toBe(3 * 64 * 1024);
  } finally { opened.mockRestore(); }
});

test("unless told otherwise, a browser may upload 64 MiB that unpacks to 256 MiB in 20,000 entries, and an export's command is held to the same", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const { archives: _none, ...limits } = f.transfers.list(a.session);
  expect(limits).toEqual({ max_upload_bytes: 64 * 1024 * 1024, max_expanded_bytes: 256 * 1024 * 1024 });
  f.transfers.export(a.session, "ada");
  const { temporaryDirectory: _folder, ...held } = (await f.next()).meta.session.archiveLimits ?? {};
  expect(held).toEqual({ bytes: 256 * 1024 * 1024, entries: 20_000 });
});

test("unless told otherwise, the transfers kept are four for each sign-in and 32 in all", async () => {
  const f = await archiveFixture(cleanups);
  const sent = async (session: WebSession) => refusal(f.transfers.upload(session, upload("x")));
  const first = owner();
  const own: unknown[] = [];
  for (let count = 0; count < 5; count += 1) own.push(await sent(first.session));
  expect(own).toEqual(["accepted", "accepted", "accepted", "accepted", tooMany]);
  const others: unknown[] = [];
  for (let other = 0; other < 7; other += 1) { const next = owner(); for (let count = 0; count < 4; count += 1) others.push(await sent(next.session)); }
  expect([others.every((outcome) => outcome === "accepted"), await sent(owner().session)]).toEqual([true, tooMany]);
});

test("unless told otherwise, the transfers under way and kept hold 256 MiB between them", async () => {
  const f = await archiveFixture(cleanups);
  for (let count = 0; count < 3; count += 1) void f.transfers.upload(owner().session, upload(new ReadableStream({}))).catch(() => {});
  const sent = async () => refusal(f.transfers.upload(owner().session, upload("x")));
  expect([await sent(), await sent()]).toEqual(["accepted", tooMany]);
});

test("a transfer lasts fifteen minutes, or until its sign-in ends if that is sooner", async () => {
  const f = await archiveFixture(cleanups);
  const now = Date.now();
  setSystemTime(new Date(now));
  try {
    const long = lasting(owner().session);
    const short = owner().session;
    expect([(await f.transfers.upload(long, upload())).expires_at, (await f.transfers.upload(short, upload())).expires_at]).toEqual([now + 15 * 60_000, now + 60_000]);
  } finally { setSystemTime(); }
});

test("a transfer started just as its sign-in runs out is gone a millisecond later", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  jest.useFakeTimers();
  try {
    const ending = { ...a.session, expiresAt: Date.now() };
    void f.transfers.upload(ending, upload()).catch(() => {});
    const before = f.transfers.list(ending).archives.length;
    jest.advanceTimersByTime(1);
    expect([before, f.transfers.list(ending).archives.length]).toEqual([1, 0]);
  } finally { jest.useRealTimers(); }
});

test("unless told otherwise, an upload that stops sending is cut off a minute after its last byte, and not before", async () => {
  const f = await archiveFixture(cleanups); const a = lasting(owner().session);
  jest.useFakeTimers();
  try {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({ async pull(controller) { pulls += 1; if (pulls === 1) controller.enqueue(bytes(1)); else await new Promise<void>(() => {}); } }, { highWaterMark: 0 });
    let outcome: unknown = "sending";
    const ended = refusal(f.transfers.upload(a, upload(body))).then((reason) => { outcome = reason; return reason; });
    await settle(() => pulls > 1);
    expect(pulls).toBe(2);
    await settle(() => false, 50);
    jest.advanceTimersByTime(59_999);
    await settle(() => false, 50);
    const before = outcome;
    jest.advanceTimersByTime(1);
    expect([before, await ended]).toEqual(["sending", "The transfer stalled"]);
  } finally { jest.useRealTimers(); }
});

test("unless told otherwise, an export the daemon never finishes is given up after five minutes, and not before", async () => {
  const f = await archiveFixture(cleanups); const a = lasting(owner().session);
  jest.useFakeTimers();
  try {
    const info = f.transfers.export(a, "ada");
    const phase = () => f.transfers.get(a, info.id).phase;
    await settle(() => f.count() > 0);
    expect(f.count()).toBe(1);
    jest.advanceTimersByTime(5 * 60_000 - 1);
    await settle(() => false, 50);
    const before = phase();
    jest.advanceTimersByTime(1);
    await settle(() => phase() !== "exporting");
    const { phase: after, error } = f.transfers.get(a, info.id);
    expect([before, after, error]).toEqual(["exporting", "failed", "The operation timed out."]);
  } finally { jest.useRealTimers(); }
});

test("only one export or import runs at a time, however many have run before", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const busy = [429, "Another export or import is running; try again after it finishes"];
  const uploaded = await f.transfers.upload(a.session, upload());
  const refused: unknown[] = [];
  for (let round = 0; round < 2; round += 1) {
    const info = f.transfers.export(a.session, "ada");
    refused.push(await refusal(() => f.transfers.export(a.session, "bo")), await refusal(() => f.transfers.import(a.session, uploaded.id)));
    await f.finish(await f.next());
    await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  }
  expect(refused).toEqual([busy, busy, busy, busy]);
});

test("a finished transfer holds only its own bytes against what may be kept: an export its size, and an import or a failure nothing", async () => {
  const exporting = await archiveFixture(cleanups, { uploadBytes: 16, totalBytes: 20 }); const a = owner();
  const info = exporting.transfers.export(a.session, "ada");
  await exporting.finish(await exporting.next(), "completed", bytes(4));
  await until(() => exporting.transfers.get(a.session, info.id).downloadable, "the export to be ready");

  const imported = await archiveFixture(cleanups, { uploadBytes: 16, totalBytes: 32 }); const b = owner();
  const kept = await imported.transfers.upload(b.session, upload("x"));
  imported.transfers.import(b.session, kept.id);
  await imported.finish(await imported.next());
  await startWhenFree(() => imported.transfers.export(b.session, "ada"));

  const failed = await archiveFixture(cleanups, { uploadBytes: 16, totalBytes: 32 }); const c = owner();
  failed.transfers.export(c.session, "ada");
  await failed.finish(await failed.next(), "failed");
  await startWhenFree(() => failed.transfers.export(c.session, "ada"));

  expect([
    await refusal(exporting.transfers.upload(a.session, upload("x"))),
    await refusal(imported.transfers.upload(b.session, upload("x"))),
    await refusal(failed.transfers.upload(c.session, upload("x"))),
  ]).toEqual(["accepted", "accepted", "accepted"]);
});

test("an import clears its folder away once it is in, and still counts as imported if the folder has already gone", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const imported: unknown[] = [];
  for (const gone of [false, true]) {
    const kept = await f.transfers.upload(a.session, upload());
    await startWhenFree(() => f.transfers.import(a.session, kept.id));
    const route = await f.next();
    const folder = dirname(parseOperationInput("import_character", route.cmd.args).archive);
    if (gone) await rm(folder, { recursive: true });
    await f.finish(route);
    await startWhenFree(() => f.transfers.export(a.session, "ada"));
    await f.finish(await f.next());
    imported.push([f.transfers.get(a.session, kept.id).phase, await stat(folder).then(() => "kept", () => "cleared")]);
  }
  expect(imported).toEqual([["imported", "cleared"], ["imported", "cleared"]]);
});

test("an export bigger than a download may be fails with its folder cleared and no result, and a failure's reason is cut to 4096 characters", async () => {
  const f = await archiveFixture(cleanups, { uploadBytes: 16 }); const a = owner();
  const big = f.transfers.export(a.session, "ada");
  const route = await f.next();
  await f.finish(route, "completed", bytes(17));
  const long = await startWhenFree(() => f.transfers.export(a.session, "ada"));
  const { phase, error, result } = f.transfers.get(a.session, big.id);
  expect([phase, error, result, await stat(dirname(exportOutput(route))).then(() => "kept", () => "cleared")]).toEqual(["failed", "Export exceeds the browser download size limit", undefined, "cleared"]);
  const refused = await f.next();
  await f.server.sessionRouter.sendToSession(refused.meta.session.sessionId, { type: "request_finished", rid: required(refused.meta.rid), outcome: "failed", error: { code: "invalid_request", message: "x".repeat(5000) } });
  await until(() => f.transfers.get(a.session, long.id).phase !== "exporting", "the export to fail");
  expect(f.transfers.get(a.session, long.id).error).toBe("x".repeat(4096));
});

test("a finished export carries the daemon's result, under a file name made from its character's", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const name = `${"ä/".repeat(10)}${"n".repeat(150)}`;
  const info = f.transfers.export(a.session, name);
  const route = await f.next();
  await f.finish(route);
  await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  const ready = f.transfers.get(a.session, info.id);
  expect([ready.filename, ready.result]).toEqual([`${"__".repeat(10)}${"n".repeat(80)}.shore.tar`, {
    name: "export_character", data: { character: name, archive: exportOutput(route), bytes: 16, live: true, call_diagnostics: "included", external_memory: "rebuild_from_archived_segments" },
  }]);
});

test("an upload whose sign-in ends before its file is open is refused without reading anything of the request's body", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  let cancelled = false;
  const request = upload(new ReadableStream({ start(controller) { controller.enqueue(bytes(3)); }, cancel() { cancelled = true; } }));
  const uploading = f.transfers.upload(a.session, request);
  a.controller.abort();
  expect(await rejectionOf(uploading)).toMatchObject({ name: "AbortError" });
  expect([cancelled, request.bodyUsed]).toEqual([false, false]);
});

test("a transfer takes its listener off its sign-in when it is removed, and its folder goes with it", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const listening = () => getEventListeners(a.session.signal, "abort").length;
  const before = listening();
  const info = f.transfers.export(a.session, "ada");
  const route = await f.next();
  await f.finish(route);
  await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  const during = listening();
  await f.transfers.remove(a.session, info.id);
  expect([during - before, listening() - before, await stat(dirname(exportOutput(route))).then(() => "kept", () => "cleared")]).toEqual([1, 0, "cleared"]);
});

test("closing the transfers waits for the folders of those already removed to be cleared", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const info = f.transfers.export(a.session, "ada");
  const route = await f.next();
  await f.finish(route);
  await until(() => f.transfers.get(a.session, info.id).downloadable, "the export to be ready");
  const realRm = fsPromises.rm;
  const slow = spyOn(fsPromises, "rm").mockImplementation(async (...args: Parameters<typeof realRm>) => { await Bun.sleep(30); await realRm(...args); });
  try {
    const removing = f.transfers.remove(a.session, info.id);
    await f.transfers.close();
    expect(await stat(dirname(exportOutput(route))).then(() => "kept", () => "cleared")).toBe("cleared");
    await removing;
  } finally { slow.mockRestore(); }
});

test("a transfer whose folder can't be cleared when its sign-in ends is gone all the same, and nothing is left unhandled", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const info = await f.transfers.upload(a.session, upload());
  const realRm = fsPromises.rm;
  let refused = 0;
  const removing = spyOn(fsPromises, "rm").mockImplementation(async (...args: Parameters<typeof realRm>) => { refused += 1; await Promise.resolve(); throw Object.assign(new Error(`EACCES: permission denied, rm '${String(args[0])}'`), { code: "EACCES" }); });
  try {
    a.controller.abort();
    await settle(() => refused > 0);
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    expect([refused, f.transfers.list(a.session).archives.some((archive) => archive.id === info.id)]).toEqual([1, false]);
  } finally { removing.mockRestore(); }
});

test("closing the transfers lets an upload under way let go of its file before its folder is cleared", async () => {
  const f = await archiveFixture(cleanups); const a = owner();
  const holding = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const realRm = fsPromises.rm;
  const cleared: string[] = [];
  const opened = spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
    const file = await realOpen(path, flags, mode);
    holding.resolve();
    return { write: file.write.bind(file), close: async () => { closing.resolve(); await release.promise; await file.close(); } } as unknown as fsPromises.FileHandle;
  });
  const removing = spyOn(fsPromises, "rm").mockImplementation(async (...args: Parameters<typeof realRm>) => { cleared.push(String(args[0])); await realRm(...args); });
  try {
    void f.transfers.upload(a.session, upload(new ReadableStream({}))).catch(() => {});
    await holding.promise;
    const stopping = f.transfers.close();
    await closing.promise;
    await settle(() => false, 20);
    const early = cleared.length;
    release.resolve();
    await stopping;
    expect([early, cleared.length]).toEqual([0, 1]);
  } finally { opened.mockRestore(); removing.mockRestore(); }
});
