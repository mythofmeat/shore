import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientMessage } from "../src/protocol/client.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { WebRequestInfo } from "../src/protocol/web.ts";
import { type SessionMeta } from "../src/swp/session.ts";
import { required } from "../src/util/required.ts";
import { WebSessions, type WebSession } from "../src/web/auth.ts";
import { WebRecovery } from "../src/web/recovery.ts";
import { RequestHistory, RequestHistoryError } from "../src/web/requests.ts";

const origin = "http://127.0.0.1:7430";
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); setSystemTime(); });

type Asked = Exclude<ClientMessage, { type: "hello" | "cancel" }>;

async function recovered(): Promise<WebRecovery> {
  const root = await mkdtemp(join(tmpdir(), "shore-web-requests-"));
  await mkdir(join(root, "data"));
  const recovery = new WebRecovery({ dataDir: join(root, "data"), cacheDir: join(root, "cache") }, origin);
  cleanups.push(() => { recovery.close(); });
  return recovery;
}

function history(recovery?: WebRecovery, capacity = 4) {
  const sessions = new WebSessions(origin, capacity, 60_000, recovery);
  cleanups.push(() => { sessions.close(); });
  const requests = new RequestHistory(recovery);
  requests.restore(sessions);
  return { sessions, requests, signIn: (): WebSession => required(sessions.create()) };
}

function tab(sessionId = 1): SessionMeta {
  return { clientId: sessionId, sessionId, clientType: "web", clientName: "tab", capabilities: [], selectedCharacter: "ada", selectedThread: "main" };
}

function command(rid: string | undefined, name: string, args: unknown = {}): Asked {
  return { type: "command", ...(rid === undefined ? {} : { rid }), name, args };
}

function finished(rid: string, outcome: "completed" | "failed" | "cancelled" = "completed", error?: unknown): ServerMessage {
  return { type: "request_finished", rid, outcome, ...(error === undefined ? {} : { error }) } as ServerMessage;
}

function output(rid: string, name: string, data: unknown): ServerMessage {
  return { type: "command_output", rid, name, data };
}

function byRid<T extends readonly unknown[]>(rows: T[]): T[] {
  return rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

function refusal(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error instanceof RequestHistoryError ? [error.status, error.message] : error instanceof Error ? error.message : error;
  }
  return "accepted";
}

function saved(owner: WebSession, rid: string, extra: Partial<WebRequestInfo> = {}): WebRequestInfo {
  return { id: crypto.randomUUID(), rid, operation: "inject_system", label: "Add system instruction", character: "ada", thread: "main", started_at: 1_000, expires_at: owner.expiresAt, phase: "completed", result_omitted: false, ...extra };
}

function rids(requests: RequestHistory, session: WebSession): string[] {
  return requests.list(session).requests.map((request) => request.rid);
}

test("only a request that changes something is kept, under its label, and the list says how much it keeps", () => {
  const { requests, signIn } = history();
  const session = signIn();
  const kept = [
    requests.begin(session, tab(), { type: "message", rid: "said", text: "hi", stream: true, images: [] }),
    requests.begin(session, tab(), { type: "regen", rid: "again", stream: true }),
    requests.begin(session, tab(), command("injected", "inject_system", { text: "be brief" })),
    requests.begin(session, tab(), command("configured", "config", { key: "a", value: 1 })),
  ];
  const skipped = [
    requests.begin(session, tab(), command("status", "status")),
    requests.begin(session, tab(), command("read", "config", { key: "a" })),
    requests.begin(session, tab(), command("null", "config", null)),
    requests.begin(session, tab(), command("listed", "config", ["value"])),
    requests.begin(session, tab(), command("unknown", "no_such_command")),
  ];
  expect(skipped).toStrictEqual([undefined, undefined, undefined, undefined, undefined]);
  const listed = requests.list(session);
  expect([listed.max_records, listed.max_result_bytes]).toEqual([32, 65_536]);
  expect(kept.map((id) => listed.requests.find((request) => request.id === id)?.rid)).toEqual(["said", "again", "injected", "configured"]);
  expect(byRid([...listed.requests].map((request) => [request.rid, request.operation, request.label, request.character, request.thread, request.phase, request.result_omitted]))).toEqual([
    ["again", "regen", "Regenerate response", "ada", "main", "running", false],
    ["configured", "config", "Read or edit configuration", "ada", "main", "running", false],
    ["injected", "inject_system", "Add system instruction", "ada", "main", "running", false],
    ["said", "message", "Send message", "ada", "main", "running", false],
  ]);
});

test("a request needs a correlation ID of its own, and only the sign-in that holds the history may start, list or dismiss", () => {
  const { sessions, requests, signIn } = history();
  const session = signIn(); const other = signIn();
  expect(refusal(() => requests.begin(session, tab(), command(undefined, "inject_system")))).toEqual([400, "A request needs a correlation ID"]);
  const id = required(requests.begin(session, tab(), command("once", "inject_system")));
  expect(refusal(() => requests.begin(session, tab(), command("once", "inject_system")))).toEqual([409, "This request ID already has an outcome; inspect it before starting a new action"]);
  expect(refusal(() => requests.acknowledge(session, id))).toEqual([409, "Wait for this request to finish before dismissing it"]);
  expect(refusal(() => requests.acknowledge(other, id))).toEqual([404, "Request outcome missing or expired"]);
  expect(rids(requests, other)).toEqual([]);
  const strangers = new WebSessions(origin, 4, 60_000);
  cleanups.push(() => { strangers.close(); });
  const elsewhere = required(strangers.create());
  const forged = { ...session };
  const signedOut = signIn();
  sessions.revoke(signedOut);
  for (const stranger of [forged, elsewhere, signedOut]) {
    expect([
      refusal(() => requests.list(stranger)),
      refusal(() => requests.acknowledge(stranger, id)),
      refusal(() => requests.begin(stranger, tab(), command("theirs", "inject_system"))),
    ]).toEqual([[401, "Sign in again"], [401, "Sign in again"], [401, "Sign in again"]]);
  }
  requests.settle(1, finished("once"));
  expect(refusal(() => requests.acknowledge(forged, id))).toEqual([401, "Sign in again"]);
  expect(rids(requests, session)).toEqual(["once"]);
});

test("what a request comes to is written down: that it was taken, its result, and how it finished, with the reason cut to 4096 characters", () => {
  const { requests, signIn } = history();
  const session = signIn();
  const id = required(requests.begin(session, tab(7), command("asked", "inject_system")));
  const record = () => required(requests.list(session).requests.find((request) => request.id === id));
  expect(requests.settle(7, { type: "request_accepted", rid: "asked" })).toBeUndefined();
  expect(record().accepted).toBe(true);
  expect(requests.settle(7, output("asked", "inject_system", { injected: true }))).toBeUndefined();
  expect(record()).toMatchObject({ accepted: true, phase: "running", result: { name: "inject_system", data: { injected: true } }, result_omitted: false });
  expect(requests.settle(8, finished("asked"))).toBeUndefined();
  expect(record().phase).toBe("running");
  const failure = finished("asked", "failed", { code: "invalid_request", message: `why${"x".repeat(5000)}` });
  expect(requests.settle(7, failure)).toEqual({ owner: session.id, finished: failure as Extract<ServerMessage, { type: "request_finished" }> });
  expect(record()).toMatchObject({ accepted: true, phase: "failed", error: { code: "invalid_request", message: `why${"x".repeat(4093)}` } });
  expect(requests.settle(7, finished("asked"))).toBeUndefined();
  expect(record().phase).toBe("failed");
  expect(requests.settle(7, { type: "error", rid: "asked", code: "internal_error", message: "late" })).toBeUndefined();
  expect(record().phase).toBe("failed");
});

test("a finished request without a reason is kept without one, whether the reason is missing or empty", () => {
  const { requests, signIn } = history();
  const session = signIn();
  for (const [rid, outcome, error] of [["missing", "completed", undefined], ["empty", "cancelled", null]] as const) {
    requests.begin(session, tab(), command(rid, "inject_system"));
    requests.settle(1, { type: "request_finished", rid, outcome, ...(error === undefined ? {} : { error }) });
  }
  const listed = requests.list(session).requests;
  expect(byRid(listed.map((request) => [request.rid, request.phase, Object.hasOwn(request, "error")]))).toEqual([["empty", "cancelled", false], ["missing", "completed", false]]);
});

test("a result is kept only when it is the request's first, of its own operation, well formed and at most 64 KiB; otherwise the record says it was left out", () => {
  const { requests, signIn } = history();
  const session = signIn();
  const edit = (ref: string) => ({ ref, edited: true });
  const sized = (bytes: number) => { const base = JSON.stringify({ name: "edit", data: edit("") }).length; return edit("r".repeat(bytes - base)); };
  const outcomes: [string, string, unknown[]][] = [
    ["twice", "inject_system", [output("twice", "inject_system", { injected: true }), output("twice", "inject_system", { injected: false })]],
    ["stranger first", "edit", [output("stranger first", "inject_system", { injected: true }), output("stranger first", "edit", edit("m1"))]],
    ["stranger", "edit", [output("stranger", "inject_system", { injected: true })]],
    ["malformed first", "inject_system", [output("malformed first", "inject_system", { injected: "yes" }), output("malformed first", "inject_system", { injected: true })]],
    ["just fits", "edit", [output("just fits", "edit", sized(65_536))]],
    ["one too many", "edit", [output("one too many", "edit", sized(65_537))]],
  ];
  for (const [rid, name, outputs] of outcomes) {
    requests.begin(session, tab(), command(rid, name));
    for (const message of outputs) requests.settle(1, message as ServerMessage);
  }
  const listed = new Map(requests.list(session).requests.map((request) => [request.rid, request]));
  expect(outcomes.map(([rid]) => { const request = required(listed.get(rid)); return [rid, request.result_omitted, request.result === undefined ? "none" : JSON.stringify(request.result).length]; })).toEqual([
    ["twice", true, "none"],
    ["stranger first", true, "none"],
    ["stranger", true, "none"],
    ["malformed first", true, "none"],
    ["just fits", false, 65_536],
    ["one too many", true, "none"],
  ]);
});

test("an outcome the record can't hold is shown until the daemon restarts, but is never written down", async () => {
  const recovery = await recovered();
  const first = history(recovery);
  const session = first.signIn();
  first.requests.begin(session, tab(), command("odd", "inject_system"));
  first.requests.settle(1, finished("odd", "failed", { code: "no_such_code", message: "strange" }));
  expect(first.requests.list(session).requests.map((request) => [request.rid, request.phase])).toEqual([["odd", "failed"]]);
  expect(recovery.requests().map((row) => [row.info.rid, row.info.phase])).toEqual([["odd", "running"]]);
  const again = new RequestHistory(recovery);
  again.restore(first.sessions);
  expect(again.list(session).requests.map((request) => [request.rid, request.phase])).toEqual([["odd", "uncertain"]]);
});

test("a history written down before a restart comes back with a running request as uncertain, without what ran out to the millisecond, and without what no sign-in owns", async () => {
  const recovery = await recovered();
  const { sessions, signIn } = history(recovery);
  const session = signIn();
  const now = Date.now() + 5_000;
  recovery.saveRequest(session.id, saved(session, "ends now", { expires_at: now }));
  recovery.saveRequest(session.id, saved(session, "ends after", { expires_at: now + 1, phase: "running" }));
  recovery.saveRequest(session.id, saved(session, "kept", { phase: "failed", error: { code: "invalid_request", message: "no" } }));
  setSystemTime(new Date(now));
  const again = new RequestHistory(recovery);
  again.restore(sessions);
  const written = () => byRid(recovery.requests().map((row) => [row.info.rid, row.info.phase]));
  expect(written()).toEqual([["ends after", "uncertain"], ["kept", "failed"]]);
  expect(byRid(again.list(session).requests.map((request) => [request.rid, request.phase]))).toEqual([["ends after", "uncertain"], ["kept", "failed"]]);
  const strangers = new WebSessions(origin, 4, 60_000);
  cleanups.push(() => { strangers.close(); });
  new RequestHistory(recovery).restore(strangers);
  expect(written()).toEqual([]);
});

test("an outcome that comes once its record's time has run out, to the millisecond, is not written down", async () => {
  const recovery = await recovered();
  const start = Date.now();
  setSystemTime(new Date(start));
  const { sessions, requests, signIn } = history(recovery);
  const session = signIn();
  requests.begin(session, tab(), command("late", "inject_system"));
  requests.begin(session, tab(), command("in time", "inject_system"));
  setSystemTime(new Date(start + 30_000));
  sessions.renew(session, new Request(origin, { headers: { cookie: sessions.cookie(session) } }));
  setSystemTime(new Date(start + 59_999));
  requests.settle(1, finished("in time"));
  setSystemTime(new Date(start + 60_000));
  expect(requests.settle(1, finished("late"))).toMatchObject({ owner: session.id });
  expect(byRid(recovery.requests().map((row) => [row.info.rid, row.info.phase]))).toEqual([["in time", "completed"], ["late", "running"]]);
  expect(rids(requests, session)).toEqual([]);
});

test("a request whose sign-in has ended settles to nothing", () => {
  const { sessions, requests, signIn } = history();
  const session = signIn();
  requests.begin(session, tab(), command("orphan", "inject_system"));
  sessions.revoke(session);
  expect(requests.settle(1, finished("orphan"))).toBeUndefined();
});

test("a dismissed outcome is gone from the list and the store, and other requests still running go on to finish", async () => {
  const recovery = await recovered();
  const { requests, signIn } = history(recovery);
  const session = signIn();
  requests.begin(session, tab(), command("running", "inject_system"));
  const done = required(requests.begin(session, tab(), command("done", "inject_system")));
  requests.settle(1, finished("done"));
  requests.acknowledge(session, done);
  expect(rids(requests, session)).toEqual(["running"]);
  expect(recovery.requests().map((row) => row.info.rid)).toEqual(["running"]);
  expect(refusal(() => requests.acknowledge(session, done))).toEqual([404, "Request outcome missing or expired"]);
  requests.settle(1, finished("running"));
  expect(requests.list(session).requests.map((request) => [request.rid, request.phase])).toEqual([["running", "completed"]]);
});

test("an outcome whose time has run out, to the millisecond, can't be listed or dismissed, and its correlation ID is free again", async () => {
  const recovery = await recovered();
  const { sessions, signIn } = history(recovery);
  const session = signIn();
  const ends = Date.now() + 5_000;
  const old = saved(session, "old", { expires_at: ends });
  const restored = () => {
    recovery.saveRequest(session.id, old);
    recovery.saveRequest(session.id, saved(session, "current", { expires_at: ends + 1 }));
    setSystemTime(new Date(ends - 1));
    const requests = new RequestHistory(recovery);
    requests.restore(sessions);
    setSystemTime(new Date(ends));
    return requests;
  };
  expect(rids(restored(), session)).toEqual(["current"]);
  expect(refusal(() => restored().acknowledge(session, old.id))).toEqual([404, "Request outcome missing or expired"]);
  expect(restored().begin(session, tab(), command("old", "inject_system"))).toBeString();
});

test("a sign-in keeps 32 outcomes, newest first: another drops its oldest finished one, never one still running nor another sign-in's", () => {
  const start = Date.now();
  const at = (offset: number) => { setSystemTime(new Date(start + offset)); };
  at(0);
  const { requests, signIn } = history();
  const session = signIn(); const other = signIn();
  at(-100);
  requests.begin(other, tab(2), command("theirs", "inject_system"));
  requests.settle(2, finished("theirs"));
  for (const offset of [3, 1, 2]) {
    at(offset);
    requests.begin(session, tab(), command(`done ${String(offset)}`, "inject_system"));
    requests.settle(1, finished(`done ${String(offset)}`));
  }
  for (let offset = 10; offset < 39; offset += 1) {
    at(offset);
    requests.begin(session, tab(), command(`running ${String(offset)}`, "inject_system"));
  }
  expect(rids(requests, session).slice(-3)).toEqual(["done 3", "done 2", "done 1"]);
  const dropped: string[][] = [];
  for (const next of ["next 1", "next 2", "next 3"]) {
    const before = new Set(rids(requests, session));
    at(50);
    requests.begin(session, tab(), command(next, "inject_system"));
    const after = new Set(rids(requests, session));
    dropped.push([...before].filter((rid) => !after.has(rid)));
    expect(after.size).toBe(32);
  }
  expect(dropped).toEqual([["done 1"], ["done 2"], ["done 3"]]);
  expect(refusal(() => requests.begin(session, tab(), command("next 4", "inject_system")))).toEqual([429, "Review and dismiss earlier uncertain requests before starting another action"]);
  requests.begin(other, tab(2), command("theirs again", "inject_system"));
  expect(rids(requests, other)).toEqual(["theirs again", "theirs"]);
});

test("all sign-ins together keep 256 outcomes: when full, the oldest finished one goes whoever's it is, and with none finished nothing more starts", () => {
  const start = Date.now();
  setSystemTime(new Date(start));
  const { requests, signIn } = history(undefined, 9);
  const full = Array.from({ length: 8 }, () => signIn());
  const late = signIn();
  for (const [index, session] of full.entries()) {
    for (let count = 0; count < 32; count += 1) {
      setSystemTime(new Date(start + index * 100 + count));
      requests.begin(session, tab(index), command(`r${String(count)}`, "inject_system"));
    }
  }
  requests.settle(3, finished("r5"));
  setSystemTime(new Date(start + 1_000));
  expect(requests.begin(late, tab(9), command("late", "inject_system"))).toBeString();
  expect(rids(requests, required(full[3]))).not.toContain("r5");
  expect(rids(requests, required(full[3]))).toHaveLength(31);
  expect(refusal(() => requests.begin(late, tab(9), command("later", "inject_system")))).toEqual([429, "Review and dismiss earlier uncertain requests before starting another action"]);
});

test("a history restored over a sign-in's limit is brought back to it by the next request, oldest finished first, and keeps what it can't be sure of", async () => {
  const recovery = await recovered();
  const { sessions, signIn } = history(recovery);
  const session = signIn();
  for (let offset = 0; offset < 34; offset += 1) {
    recovery.saveRequest(session.id, saved(session, `r${String(offset)}`, { started_at: 1_000 + offset, phase: offset < 2 ? "running" : "completed" }));
  }
  const requests = new RequestHistory(recovery);
  requests.restore(sessions);
  requests.begin(session, tab(), command("next", "inject_system"));
  const kept = rids(requests, session);
  expect([kept.length, ...["r0", "r1", "r2", "r3", "r4", "r5"].map((rid) => kept.includes(rid))]).toEqual([32, true, true, false, false, false, true]);
});

test("a purge forgets the character's finished requests, here and in recovery, and keeps those still running and other characters'", async () => {
  const recovery = await recovered();
  const { requests, signIn } = history(recovery);
  const session = signIn();
  for (const [rid, character] of [["done", "ada"], ["failed", "ada"], ["running", "ada"], ["theirs", "bo"]] as const) {
    requests.begin(session, { ...tab(), selectedCharacter: character }, command(rid, "inject_system"));
  }
  requests.settle(1, finished("done"));
  requests.settle(1, finished("failed", "failed", { code: "internal_error", message: "no" }));
  requests.settle(1, finished("theirs"));
  requests.forgetCharacter("ada");
  expect(rids(requests, session).toSorted()).toEqual(["running", "theirs"]);
  expect(recovery.requests().map((kept) => kept.info.rid).toSorted()).toEqual(["running", "theirs"]);
});
