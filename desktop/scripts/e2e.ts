import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PLAYWRIGHT = join(ROOT, "node_modules", ".bin", "playwright");

const generated = Bun.spawnSync(["bun", join(ROOT, "..", "daemon", "scripts", "generate.ts")], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
if (generated.exitCode !== 0) process.exit(generated.exitCode);

if (process.platform === "darwin") {
  const playwright = Bun.spawn([PLAYWRIGHT, "test", ...process.argv.slice(2)], { cwd: ROOT, stdio: ["inherit", "inherit", "inherit"] });
  process.exit(await playwright.exited);
}

for (const tool of ["kwin_wayland", "dbus-run-session"]) {
  if (Bun.which(tool) !== null) continue;
  console.error(`The desktop journeys run in a private, invisible KWin session and need ${tool}.`);
  process.exit(1);
}

function sessionGroups(leader: number): Set<number> {
  const processes = new Map<number, { parent: number; group: number }>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(join("/proc", entry, "stat"), "utf8");
      const [, parent, group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      processes.set(Number(entry), { parent: Number(parent), group: Number(group) });
    } catch {}
  }
  const found = new Set([...processes].filter(([, { group }]) => group === leader).map(([pid]) => pid));
  for (let grown = true; grown;) {
    grown = false;
    for (const [pid, { parent }] of processes) {
      if (found.has(pid) || !found.has(parent)) continue;
      found.add(pid);
      grown = true;
    }
  }
  return new Set([leader, ...[...found].map((pid) => processes.get(pid)?.group ?? pid)]);
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const home = await mkdtemp(join(tmpdir(), "shore-desktop-e2e-"));
const display = `shore-desktop-e2e-${String(process.pid)}`;
const status = join(home, "status");
const session = join(home, "session.sh");
const kwinLog = join(home, "kwin.log");
try {
  await Promise.all(["config", "data", "cache", "state", "tmp"].map((name) => mkdir(join(home, name))));
  const playwright = [PLAYWRIGHT, "test", ...process.argv.slice(2)].map(quote).join(" ");
  await writeFile(session, `#!/bin/sh\nexec 2>&1\nexport TMPDIR=${quote(join(home, "tmp"))}\ncd ${quote(ROOT)}\n${playwright}\necho $? > ${quote(status)}\n`, { mode: 0o755 });
  const kwin = Bun.spawn([
    "dbus-run-session", "--", "kwin_wayland", "--virtual", "--no-lockscreen", "--no-global-shortcuts", "--no-kactivities",
    "--socket", display, "--width", "1280", "--height", "900", "--exit-with-session", session,
  ], {
    env: {
      ...process.env, DISPLAY: "", WAYLAND_DISPLAY: display, SHORE_DESKTOP_E2E_DISPLAY: display,
      XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
    },
    stdout: "inherit", stderr: Bun.file(kwinLog), detached: true,
  });
  const endSession = () => {
    for (const group of sessionGroups(kwin.pid)) {
      try {
        process.kill(-group, "SIGKILL");
      } catch {}
    }
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, endSession);
  const code = await kwin.exited;
  endSession();
  const log = await readFile(kwinLog, "utf8").catch(() => "");
  const result = await readFile(status, "utf8").then((text) => Number(text.trim()), () => undefined);
  if (result === undefined) console.error(`KWin exited (${String(code)}) before the journeys finished:\n${log.slice(-4000)}`);
  process.exitCode = result ?? 1;
} finally {
  await rm(home, { recursive: true, force: true });
  const runtime = process.env["XDG_RUNTIME_DIR"];
  if (runtime !== undefined) await Promise.all([display, `${display}.lock`].map((name) => rm(join(runtime, name), { force: true })));
}
