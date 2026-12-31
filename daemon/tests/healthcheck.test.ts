import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { testRunRoot } from "./support/tmp.ts";

const SCRIPT = new URL("../scripts/healthcheck.sh", import.meta.url).pathname;
const TLS = { cert: readFileSync(new URL("./support/web-tls/cert.pem", import.meta.url)), key: readFileSync(new URL("./support/web-tls/key.pem", import.meta.url)) };

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function standIn(tls = false) {
  let answering = true;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...(tls ? { tls: TLS } : {}), fetch: () => new Response(null, { status: answering ? 204 : 500 }) });
  cleanups.push(() => { void server.stop(true); });
  return { url: `http://127.0.0.1:${String(server.port)}/api/health`, answer: (yes: boolean) => { answering = yes; } };
}

function daemon() {
  const child = Bun.spawn(["sleep", "60"], { stdout: "ignore", stderr: "ignore" });
  cleanups.push(() => { child.kill("SIGKILL"); });
  return child;
}

async function check(url: string, pid: number, state: string, limit: string | null = "2") {
  const run = Bun.spawn(["sh", SCRIPT], { stdout: "ignore", stderr: "pipe", env: { PATH: process.env.PATH ?? "", SHORE_HEALTH_URL: url, SHORE_HEALTH_PID: String(pid), SHORE_HEALTH_STATE: state, ...(limit === null ? {} : { SHORE_HEALTH_FAILURES: limit }) } });
  const said = await new Response(run.stderr).text();
  return { healthy: await run.exited === 0, said: said.replace(/\d+/g, "N") };
}

const stateDir = () => mkdtempSync(join(testRunRoot(), "health-"));

test("a daemon that answered and then stops answering is killed once it has failed the limit in a row", async () => {
  const server = standIn();
  const child = daemon();
  const state = stateDir();
  expect((await check(server.url, child.pid, state)).healthy).toBe(true);
  server.answer(false);
  expect(await check(server.url, child.pid, state)).toEqual({ healthy: false, said: "" });
  expect(child.killed || child.exitCode !== null).toBe(false);
  expect(await check(server.url, child.pid, state)).toEqual({
    healthy: false,
    said: `shore: the daemon (pid N) answered http://N.N.N.N:N/api/health before but not the last N times, so it is stopped for the container to restart\n`,
  });
  expect(await child.exited).not.toBe(0);
  expect(child.signalCode).toBe("SIGKILL");
});

test("with no limit set, as in the container, the fifth check in a row that fails kills the daemon", async () => {
  const server = standIn();
  const child = daemon();
  const state = stateDir();
  await check(server.url, child.pid, state, null);
  server.answer(false);
  for (let i = 0; i < 4; i++) expect(await check(server.url, child.pid, state, null)).toEqual({ healthy: false, said: "" });
  expect(child.exitCode ?? child.signalCode).toBeNull();
  expect((await check(server.url, child.pid, state, null)).said).toContain("so it is stopped for the container to restart");
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
});

test("a daemon that never answered, such as one still starting, is never killed", async () => {
  const server = standIn();
  server.answer(false);
  const child = daemon();
  const state = stateDir();
  for (let i = 0; i < 4; i++) expect(await check(server.url, child.pid, state)).toEqual({ healthy: false, said: "" });
  expect(child.exitCode).toBeNull();
});

test("an answer in between starts the count of failures again", async () => {
  const server = standIn();
  const child = daemon();
  const state = stateDir();
  await check(server.url, child.pid, state);
  server.answer(false);
  await check(server.url, child.pid, state);
  server.answer(true);
  expect((await check(server.url, child.pid, state)).healthy).toBe(true);
  server.answer(false);
  expect(await check(server.url, child.pid, state)).toEqual({ healthy: false, said: "" });
  expect(child.exitCode).toBeNull();
});

test("an answer from an earlier daemon doesn't count for a new one", async () => {
  const server = standIn();
  const earlier = daemon();
  const later = daemon();
  const state = stateDir();
  await check(server.url, earlier.pid, state);
  server.answer(false);
  for (let i = 0; i < 3; i++) expect((await check(server.url, later.pid, state)).healthy).toBe(false);
  expect(later.exitCode).toBeNull();
});

test("a daemon serving https answers the same check", async () => {
  const server = standIn(true);
  const child = daemon();
  expect((await check(server.url, child.pid, stateDir())).healthy).toBe(true);
});
