import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readFile, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shoreLog } from "../src/log.ts";
import type { WebArchiveInfo, WebRequestInfo } from "../src/protocol/web.ts";
import { Server } from "../src/swp/server.ts";
import { ArchiveTransfers, type ArchiveTransferLimits } from "../src/web/archives.ts";
import { WebSessions } from "../src/web/auth.ts";
import { WebRecovery, type WebRecoveryOptions } from "../src/web/recovery.ts";
import { RequestHistory } from "../src/web/requests.ts";
import { required } from "../src/util/required.ts";
import { archiveFixture, startWhenFree, upload } from "./support/archive_transfers.ts";
import { until } from "./support/until.ts";

const origin = "http://127.0.0.1:7430";
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function recoveryOptions(): Promise<WebRecoveryOptions> {
  const root = await mkdtemp(join(tmpdir(), "shore-web-recovery-"));
  const dataDir = join(root, "data");
  await mkdir(dataDir);
  return { dataDir, cacheDir: join(root, "cache") };
}

function start(config: WebRecoveryOptions, limits: Partial<ArchiveTransferLimits> = {}) {
  const recovery = new WebRecovery(config, origin);
  const sessions = new WebSessions(origin, 4, 60_000, recovery);
  const server = new Server();
  const transfers = new ArchiveTransfers(server, () => true, limits, recovery);
  transfers.restore(sessions);
  const requests = new RequestHistory(recovery);
  requests.restore(sessions);
  let closed = false;
  const close = async () => { if (closed) return; closed = true; await transfers.close(); sessions.close(); recovery.close(); };
  cleanups.push(close);
  return { recovery, sessions, transfers, requests, close, path: join(dirname(recovery.artifacts), "recovery.sqlite") };
}

function signIn(sessions: WebSessions) {
  const session = sessions.create();
  if (session === undefined) throw new Error("Missing test sign-in");
  return { session, request: new Request(origin, { headers: { cookie: sessions.cookie(session) } }) };
}

function request(label: string, extra: Record<string, unknown> = {}): WebRequestInfo {
  return {
    id: crypto.randomUUID(), rid: `rid-${label}`, operation: "clear", label, character: "ada", thread: "main",
    started_at: 1_000, expires_at: Date.now() + 60_000, phase: "completed", result_omitted: false, ...extra,
  };
}

function archive(extra: Record<string, unknown> = {}): WebArchiveInfo {
  return { id: crypto.randomUUID(), filename: "test.tar.gz", bytes: 12, expires_at: Date.now() + 60_000, phase: "imported", downloadable: false, ...extra };
}

function insert(path: string, table: "requests" | "archives", owner: string, rows: (string | { id: string })[]): void {
  const db = new Database(path);
  try {
    for (const info of rows) {
      if (typeof info === "string") db.query(`INSERT INTO ${table} VALUES (?, ?, ?)`).run(crypto.randomUUID(), owner, info);
      else db.query(`INSERT INTO ${table} VALUES (?, ?, ?)`).run(info.id, owner, JSON.stringify(info));
    }
  } finally {
    db.close();
  }
}

function saved(path: string, table: "requests" | "archives"): number {
  const db = new Database(path, { readonly: true });
  try {
    return db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? -1;
  } finally {
    db.close();
  }
}

test("a daemon starts on saved web UI requests an older daemon wrote: one whose result no longer fits is kept without it, and unreadable ones are dropped", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const signed = signIn(before.sessions);
  const good = request("good");
  const stale = request("stale", { result: { name: "clear", data: { no_longer: "a field" } } });
  before.recovery.saveRequest(signed.session.id, good);
  await before.close();
  insert(before.path, "requests", signed.session.id, [
    stale,
    "{ not json",
    "null",
    JSON.stringify({ ...request("no rid"), rid: undefined }),
    JSON.stringify(request("bad id", { id: "not-an-id" })),
    JSON.stringify(request("unsafe expiry", { expires_at: 2 ** 60 })),
  ]);

  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const after = start(config);
    const session = after.sessions.read(signed.request);
    if (session === undefined) throw new Error("The sign-in did not survive the restart");
    expect(after.requests.list(session).requests.toSorted((a, b) => a.label.localeCompare(b.label))).toEqual([
      good,
      request("stale", { id: stale.id, expires_at: stale.expires_at, result_omitted: true }),
    ]);
    expect(saved(after.path, "requests")).toBe(2);
    expect(warned.mock.calls).toEqual([["shore: saved web UI requests from an older daemon: 1 kept without their result, 5 dropped as unreadable"]]);
    await after.close();

    warned.mockClear();
    const again = start(config);
    const still = again.sessions.read(signed.request);
    if (still === undefined) throw new Error("The sign-in did not survive the second restart");
    expect(again.requests.list(still).requests).toHaveLength(2);
    expect(warned.mock.calls).toEqual([]);
  } finally {
    warned.mockRestore();
  }
});

test("a push subscription an older daemon saved is kept, and gets its browser's address once that browser gives it again", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const { session } = signIn(before.sessions);
  const other = signIn(before.sessions).session;
  await before.close();
  const db = new Database(before.path);
  db.run(`DROP TABLE push_targets;
    CREATE TABLE push_targets (endpoint TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL);`);
  db.query("INSERT INTO push_targets VALUES (?, ?, ?, ?)").run("https://push.example/a", session.id, "key", "secret");
  db.close();

  const after = start(config);
  expect(after.recovery.pushTargets()).toEqual([{ endpoint: "https://push.example/a", owner: session.id, keys: { p256dh: "key", auth: "secret" }, origin: "" }]);
  const again = { endpoint: "https://push.example/a", owner: other.id, keys: { p256dh: "new key", auth: "new secret" }, origin: "https://shore.example" };
  after.recovery.savePushTarget(again);
  await after.close();
  expect(start(config).recovery.pushTargets()).toEqual([again]);
});

test("a daemon starts on saved archive jobs an older daemon wrote: one whose result no longer fits is kept without it, and unreadable ones are dropped", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const signed = signIn(before.sessions);
  const good = archive();
  const stale = archive({ result: { no_longer: "a field" } });
  before.recovery.saveArchive(signed.session.id, good);
  await before.close();
  insert(before.path, "archives", signed.session.id, [stale]);

  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const trimmed = start(config);
    const session = trimmed.sessions.read(signed.request);
    if (session === undefined) throw new Error("The sign-in did not survive the restart");
    expect(trimmed.transfers.get(session, good.id)).toEqual(good);
    expect(trimmed.transfers.get(session, stale.id)).toEqual(archive({ id: stale.id, expires_at: stale.expires_at }));
    expect(warned.mock.calls).toEqual([["shore: saved web UI archives from an older daemon: 1 kept without their result, 0 dropped as unreadable"]]);
    await trimmed.close();

    warned.mockClear();
    insert(trimmed.path, "archives", signed.session.id, ["{ not json", JSON.stringify(archive({ id: "not-an-id" }))]);
    const dropped = start(config);
    const still = dropped.sessions.read(signed.request);
    if (still === undefined) throw new Error("The sign-in did not survive the second restart");
    expect(dropped.transfers.list(still).archives.map((info) => info.id).toSorted()).toEqual([good.id, stale.id].toSorted());
    expect(saved(dropped.path, "archives")).toBe(2);
    expect(warned.mock.calls).toEqual([["shore: saved web UI archives from an older daemon: 0 kept without their result, 2 dropped as unreadable"]]);
  } finally {
    warned.mockRestore();
  }
});

test("a restarted daemon says what became of the archive jobs it was in the middle of, and drops those whose time or sign-in has run out", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const signed = signIn(before.sessions);
  const exportResult = { name: "export_character", data: { character: "ada", archive: "/archive.tar.gz", bytes: 12, live: true, call_diagnostics: "included", external_memory: "rebuild_from_archived_segments" } };
  const importResult = { name: "import_character", data: { character: "ada", archive: "/archive.tar.gz", imported: true, external_memory: "queued_for_rebuild_when_retain_is_enabled" } };
  const now = Date.now();
  const jobs = {
    importing: archive({ phase: "importing", result: importResult }),
    uploading: archive({ phase: "uploading" }),
    exporting: archive({ phase: "exporting" }),
    ready: archive({ phase: "ready", downloadable: true, result: exportResult }),
    imported: archive({ result: importResult }),
    expired: archive({ expires_at: now }),
  };
  for (const job of Object.values(jobs)) before.recovery.saveArchive(signed.session.id, job);
  await before.close();

  setSystemTime(new Date(now));
  try {
    const after = start(config);
    const session = after.sessions.read(signed.request);
    if (session === undefined) throw new Error("The sign-in did not survive the restart");
    const restarted = "The daemon restarted and removed the temporary file. Upload or export it again.";
    const expected = [
      archive({ id: jobs.importing.id, expires_at: jobs.importing.expires_at, phase: "uncertain", error: "The daemon stopped before the import outcome was recorded." }),
      archive({ id: jobs.uploading.id, expires_at: jobs.uploading.expires_at, phase: "failed", error: restarted }),
      archive({ id: jobs.exporting.id, expires_at: jobs.exporting.expires_at, phase: "failed", error: restarted }),
      archive({ id: jobs.ready.id, expires_at: jobs.ready.expires_at, phase: "failed", error: restarted }),
      jobs.imported,
    ].toSorted((a, b) => a.id.localeCompare(b.id));
    expect(after.transfers.list(session).archives.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(expected);
    expect(after.recovery.archives().map((kept) => kept.info).toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(expected);

    new ArchiveTransfers(new Server(), () => true, {}, after.recovery).restore(new WebSessions(origin, 4, 60_000));
    expect(after.recovery.archives()).toEqual([]);
  } finally {
    setSystemTime();
  }
});

test("an archive job kept from before the restart holds no bytes against what the transfers may keep", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const signed = signIn(before.sessions);
  before.recovery.saveArchive(signed.session.id, archive());
  await before.close();
  const after = start(config, { uploadBytes: 13, totalBytes: 13 });
  const session = after.sessions.read(signed.request);
  if (session === undefined) throw new Error("The sign-in did not survive the restart");
  expect((await after.transfers.upload(session, upload("archive bytes"))).bytes).toBe(13);
});

test("an upload is written down from its start, kept in a folder and file only the daemon can read, and written down as ready with its size once its bytes are in", async () => {
  const daemon = start(await recoveryOptions());
  const signed = signIn(daemon.sessions);
  const sending = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({ async pull(controller) { await sending.promise; controller.enqueue(new TextEncoder().encode("archive bytes")); controller.close(); } });
  const uploading = daemon.transfers.upload(signed.session, upload(body));
  const [started] = daemon.recovery.archives();
  if (started === undefined) throw new Error("The upload was not written down as it started");
  expect(started).toEqual({ owner: signed.session.id, info: { id: started.info.id, filename: "ada.tar.gz", bytes: 0, expires_at: started.info.expires_at, phase: "uploading", downloadable: false } });
  sending.resolve();
  const info = await uploading;
  expect(daemon.recovery.archives()).toEqual([{ owner: signed.session.id, info: { ...started.info, bytes: 13, phase: "ready" } }]);
  const folder = join(daemon.recovery.artifacts, info.id);
  const file = join(folder, "archive.tar.gz");
  expect([(await stat(folder)).mode & 0o777, (await stat(file)).mode & 0o777, await readFile(file, "utf8")]).toEqual([0o700, 0o600, "archive bytes"]);
});

test("the folders the recovery store makes on its way are private, and a folder that is a link elsewhere is refused", async () => {
  const config = await recoveryOptions();
  new WebRecovery(config, origin).close();
  expect([(await stat(config.cacheDir)).mode & 0o777, (await stat(join(config.cacheDir, "web"))).mode & 0o777]).toEqual([0o700, 0o700]);
  const linked = await recoveryOptions();
  const elsewhere = await mkdtemp(join(tmpdir(), "shore-web-recovery-elsewhere-"));
  await mkdir(linked.cacheDir);
  await symlink(elsewhere, join(linked.cacheDir, "web"));
  expect(() => new WebRecovery(linked, origin)).toThrow("Browser recovery requires a private directory");
});

test("a renewed sign-in is written down with its new expiry, so it outlives a restart", async () => {
  const config = await recoveryOptions();
  const now = Date.now();
  setSystemTime(new Date(now));
  try {
    const daemon = start(config);
    const signed = signIn(daemon.sessions);
    setSystemTime(new Date(now + 30_000));
    daemon.sessions.renew(signed.session, signed.request);
    expect(daemon.recovery.sessions().map((session) => session.expires_at)).toEqual([now + 90_000]);
  } finally {
    setSystemTime();
  }
});

async function recording() {
  const recovery = new WebRecovery(await recoveryOptions(), origin);
  const sessions = new WebSessions(origin, 4, 60_000, recovery);
  cleanups.push(() => { sessions.close(); recovery.close(); });
  const f = await archiveFixture(cleanups, {}, false, recovery);
  const session = required(sessions.create());
  const written = (id: string) => recovery.archives().find(({ info }) => info.id === id)?.info.phase;
  return { recovery, f, session, written };
}

test("an export and an import are written down as they go, through to ready, imported or failed, and one removed is forgotten", async () => {
  const { f, session, written } = await recording();
  const phases: unknown[] = [];
  const exported = f.transfers.export(session, "ada");
  phases.push(written(exported.id));
  await f.finish(await f.next());
  await until(() => f.transfers.get(session, exported.id).downloadable, "the export to be ready");
  phases.push(written(exported.id));
  const kept = await f.transfers.upload(session, upload());
  f.transfers.import(session, kept.id);
  phases.push(written(kept.id));
  await f.finish(await f.next());
  await until(() => f.transfers.get(session, kept.id).phase === "imported", "the import to finish");
  phases.push(written(kept.id));
  const failing = await startWhenFree(() => f.transfers.export(session, "bo"));
  await f.finish(await f.next(), "failed");
  await until(() => f.transfers.get(session, failing.id).phase === "failed", "the export to fail");
  phases.push(written(failing.id));
  await f.transfers.remove(session, exported.id);
  phases.push(written(exported.id));
  expect(phases).toEqual(["exporting", "ready", "importing", "imported", "failed", undefined]);
});

test("an import is written down as imported before its folder is cleared away", async () => {
  const { f, session, written } = await recording();
  const kept = await f.transfers.upload(session, upload());
  const clearing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const realRm = fsPromises.rm;
  const removing = spyOn(fsPromises, "rm").mockImplementation(async (...args: Parameters<typeof realRm>) => { clearing.resolve(); await release.promise; await realRm(...args); });
  try {
    f.transfers.import(session, kept.id);
    await f.finish(await f.next());
    await clearing.promise;
    const during = written(kept.id);
    release.resolve();
    await until(() => f.transfers.get(session, kept.id).phase === "imported", "the import to finish");
    expect(during).toBe("imported");
  } finally { removing.mockRestore(); }
});

test("an export whose failure can't be written down still says it failed, and nothing is left unhandled", async () => {
  const { recovery, f, session } = await recording();
  const realSave = recovery.saveArchive.bind(recovery);
  const saving = spyOn(recovery, "saveArchive").mockImplementation((owner: string, info: WebArchiveInfo) => {
    if (info.phase === "failed") throw new Error("database or disk is full");
    realSave(owner, info);
  });
  try {
    const info = f.transfers.export(session, "ada");
    await f.finish(await f.next(), "failed");
    await until(() => f.transfers.get(session, info.id).phase === "failed", "the export to fail");
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    expect(f.transfers.get(session, info.id).error).toBe("Refusing to overwrite existing character");
  } finally { saving.mockRestore(); }
});

test("an upload under way when the daemon stops is remembered after the restart, as failed", async () => {
  const config = await recoveryOptions();
  const before = start(config);
  const signed = signIn(before.sessions);
  const uploading = before.transfers.upload(signed.session, upload(new ReadableStream({})));
  void uploading.catch(() => {});
  await until(() => before.recovery.archives().length === 1, "the upload to be written down");
  await before.close();
  const after = start(config);
  const session = after.sessions.read(signed.request);
  if (session === undefined) throw new Error("The sign-in did not survive the restart");
  expect(after.transfers.list(session).archives.map((kept) => [kept.phase, kept.error])).toEqual([["failed", "The daemon restarted and removed the temporary file. Upload or export it again."]]);
});
