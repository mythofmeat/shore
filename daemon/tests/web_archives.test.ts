import { afterEach, expect, jest, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { readFile, rm, writeFile } from "node:fs/promises";
import { Server } from "../src/swp/server.ts";
import { ArchiveTransferError, ArchiveTransfers } from "../src/web/archives.ts";
import { type WebSession } from "../src/web/auth.ts";
import { archiveFixture, exportOutput, owner, upload } from "./support/archive_transfers.ts";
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

function trickle(pieces: Uint8Array[], gapMs: number): ReadableStream<Uint8Array> {
  const left = [...pieces];
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await Bun.sleep(gapMs);
      const piece = left.shift();
      if (piece === undefined) controller.close();
      else controller.enqueue(piece);
    },
  });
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
    await Bun.sleep(gapMs);
  }
  return sizes;
}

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
  const tooMany = [429, "Too many exports and imports are kept; remove a finished one first"];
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
  expect(await refusal(f.transfers.upload(a.session, upload(new ReadableStream({}), {}, AbortSignal.abort(new Error("the browser went away")))))).toBe("the browser went away");
  expect(f.transfers.list(a.session).archives).toEqual([]);
});

test("an upload is not cut off while its bytes keep coming, one at a time, but empty pieces are no progress", async () => {
  const f = await archiveFixture(cleanups, { requestMs: 400 }); const a = owner();
  const slow = await f.transfers.upload(a.session, upload(trickle(Array.from({ length: 12 }, () => bytes(1)), 50)));
  expect([slow.bytes, slow.phase]).toEqual([12, "ready"]);
  const empty = trickle([...Array.from({ length: 30 }, () => bytes(0)), bytes(1)], 20);
  expect(await refusal(f.transfers.upload(a.session, upload(empty)))).toBe("The transfer stalled");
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

test("a download comes in 64 KiB pieces for as long as the browser keeps reading, and one cut off or already over keeps the export for another try", async () => {
  const contents = bytes(6 * 64 * 1024 + 1000);
  const { f, a, info, whenFree } = await exported({ requestMs: 400 }, contents);
  const interrupted = new AbortController();
  const cut = reader(await whenFree(downloading(interrupted.signal)));
  await cut.read();
  interrupted.abort();
  expect(await refusal(cut.read())).toBe("The download was interrupted");
  expect(await refusal((await whenFree(downloading(AbortSignal.abort()))).text())).toBe("The download was interrupted");
  expect(f.transfers.get(a.session, info.id).phase).toBe("ready");
  expect(await chunks(await whenFree(), 80)).toEqual([...Array.from({ length: 6 }, () => 65536), 1000]);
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
