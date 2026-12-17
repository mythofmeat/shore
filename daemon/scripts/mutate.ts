import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { closeSync, cpSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, freemem, setPriority, tmpdir } from "node:os";
import { join } from "node:path";

import { coverageMap, readCoverageMap, testsToCover } from "./coverage_map.ts";
import { DAEMON_EQUIVALENTS, DAEMON_FLOORS } from "./mutation_guards.ts";
import { unreclaimable } from "./scope_memory.ts";

const ROOT = join(import.meta.dir, "..");
const COPIED = ["src", "tests"];
const LINKED = ["node_modules", "package.json", "bun.lock", "bunfig.toml", "tsconfig.json", "prompts", "vendor", "dist", "scripts"];
const UNMUTATED = [/^src\/protocol\//, /^src\/testing\//, /\.d\.ts$/, /\.generated\./];
const MIN_TIMEOUT_MS = 60_000;
const TIMEOUT_FACTOR = 5;
const TEST_TIMEOUT = "--timeout=20000";
const MEMORY_CAP_BYTES = 2 * 1024 ** 3;
const MEMORY_SLOW_BYTES = (MEMORY_CAP_BYTES / 16) * 15;
const MEMORY_KILL_BYTES = (MEMORY_CAP_BYTES / 8) * 7;
const MEMORY_POLL_MS = 20;
const capped = Bun.spawnSync(["systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=64M", "true"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
const cap = ["systemd-run", "--user", "--scope", "-q", "-p", `MemoryHigh=${String(MEMORY_SLOW_BYTES)}`, "-p", `MemoryMax=${String(MEMORY_CAP_BYTES)}`, "-p", "MemorySwapMax=0"];
const running = new Map<number, string | undefined>();
let scopes = 0;
const scratch = new Set<string>();
const ISOLATION = "isolation.test.ts";
let isolationImage: string | undefined;
let containers = 0;
const LOGGING_CALL = /^(?:shoreLog|console|(?:[\w$#]+\??\.)*log)\??\.(?:debug|info|warn|error|trace|log)(?:\?\.)?\(/;

export interface Mutant {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly lastLine: number;
  readonly scopeLines: readonly [number, number] | undefined;
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

type Outcome = "killed" | "survived" | "timeout" | "uncovered" | "leaked";

interface Scope {
  readonly name: string;
  readonly owner: string | undefined;
  readonly lines: readonly [number, number] | undefined;
}

const BINARY: ReadonlyMap<ts.SyntaxKind, string> = new Map([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "==="],
  [ts.SyntaxKind.EqualsEqualsToken, "!="],
  [ts.SyntaxKind.ExclamationEqualsToken, "=="],
  [ts.SyntaxKind.LessThanToken, "<="],
  [ts.SyntaxKind.LessThanEqualsToken, "<"],
  [ts.SyntaxKind.GreaterThanToken, ">="],
  [ts.SyntaxKind.GreaterThanEqualsToken, ">"],
  [ts.SyntaxKind.AmpersandAmpersandToken, "||"],
  [ts.SyntaxKind.BarBarToken, "&&"],
  [ts.SyntaxKind.PlusToken, "-"],
  [ts.SyntaxKind.MinusToken, "+"],
  [ts.SyntaxKind.AsteriskToken, "/"],
  [ts.SyntaxKind.SlashToken, "*"],
]);

function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

function compact(text: string, max = 60): string {
  const flattened = flat(text).trim();
  return flattened.length > max ? `${flattened.slice(0, max - 1)}…` : flattened;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((starts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function skipped(n: ts.Node): boolean {
  if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isHeritageClause(n) || ts.isTypeParameterDeclaration(n)) return true;
  if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isModuleDeclaration(n)) return true;
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n)) && n.body === undefined) return true;
  return false;
}

function scopeOf(n: ts.Node, outer: Scope, source: ts.SourceFile, starts: readonly number[]): Scope {
  const lines = (): readonly [number, number] => [lineAt(starts, n.getStart(source)), lineAt(starts, n.end)];
  const inner = (name: string): Scope => ({ name, owner: outer.owner, lines: lines() });
  const member = (name: string): string => (outer.owner === undefined ? name : `${outer.owner}.${name}`);
  if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return { ...outer, owner: n.name?.text ?? outer.owner };
  if (ts.isFunctionDeclaration(n)) return inner(n.name?.text ?? outer.name);
  if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isPropertyDeclaration(n)) return inner(member(n.name.getText(source)));
  if (ts.isConstructorDeclaration(n)) return inner(member("constructor"));
  if (ts.isClassStaticBlockDeclaration(n)) return inner(member("static"));
  if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
    const { parent } = n;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return inner(parent.name.text);
    if (ts.isPropertyAssignment(parent)) return inner(parent.name.getText(source));
    return inner(outer.name);
  }
  return outer;
}

const BODY_OWNERS = [ts.isFunctionDeclaration, ts.isFunctionExpression, ts.isArrowFunction, ts.isMethodDeclaration, ts.isConstructorDeclaration, ts.isGetAccessorDeclaration, ts.isSetAccessorDeclaration];

function fallsOffTheEnd(n: ts.Node): boolean {
  const { parent } = n;
  if (ts.isIfStatement(parent)) return fallsOffTheEnd(parent);
  if (ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
    const clauses: ts.Node = parent.parent;
    return parent.statements.at(-1) === n && ts.isCaseBlock(clauses) && clauses.clauses.at(-1) === parent && fallsOffTheEnd(clauses.parent);
  }
  if (!ts.isBlock(parent) || parent.statements.at(-1) !== n) return false;
  const owner = parent.parent;
  if (BODY_OWNERS.some((is) => is(owner))) return true;
  if (ts.isCatchClause(owner)) return fallsOffTheEnd(owner.parent);
  if (ts.isTryStatement(owner)) return owner.finallyBlock !== parent && fallsOffTheEnd(owner);
  return (ts.isIfStatement(owner) || ts.isBlock(owner)) && fallsOffTheEnd(owner);
}

function landsOnABreak(n: ts.Node): boolean {
  const { parent } = n;
  if (ts.isIfStatement(parent)) return landsOnABreak(parent);
  if (ts.isBlock(parent)) return parent.statements.at(-1) === n && landsOnABreak(parent);
  if (!(ts.isCaseClause(parent) || ts.isDefaultClause(parent)) || parent.statements.at(-1) !== n) return false;
  const block: ts.Node = parent.parent;
  if (!ts.isCaseBlock(block)) return false;
  const next = block.clauses.slice(block.clauses.indexOf(parent) + 1).find((clause) => clause.statements.length > 0)?.statements[0];
  return next === undefined || (ts.isBreakStatement(next) && next.label === undefined);
}

function returnsNothingAtTheEnd(n: ts.Node): boolean {
  if (!ts.isReturnStatement(n)) return false;
  const value = n.expression;
  return (value === undefined || (ts.isIdentifier(value) && value.text === "undefined")) && fallsOffTheEnd(n);
}

export function mutantsOf(file: string, text: string, source: ts.SourceFile): Mutant[] {
  const starts = lineStarts(text);
  const raw: { start: number; end: number; replacement: string; scope: Scope }[] = [];
  const visit = (n: ts.Node, scope: Scope): void => {
    if (skipped(n)) return;
    if (ts.isCallExpression(n) && LOGGING_CALL.test(n.getText(source))) return;
    const add = (start: number, end: number, replacement: string): void => {
      raw.push({ start, end, replacement, scope });
    };
    if (ts.isBinaryExpression(n)) {
      const swapped = BINARY.get(n.operatorToken.kind);
      if (swapped !== undefined) add(n.operatorToken.getStart(source), n.operatorToken.end, swapped);
    }
    if ((ts.isIfStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) && n.expression.kind !== ts.SyntaxKind.TrueKeyword) {
      add(n.expression.getStart(source), n.expression.end, `!(${n.expression.getText(source)})`);
    }
    if (ts.isConditionalExpression(n)) add(n.condition.getStart(source), n.condition.end, `!(${n.condition.getText(source)})`);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) add(n.getStart(source), n.end, n.operand.getText(source));
    if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) add(n.getStart(source), n.end, n.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true");
    if (ts.isNumericLiteral(n)) {
      const value = Number(n.text);
      if (Number.isFinite(value)) add(n.getStart(source), n.end, String(value + 1));
    }
    const deletable = (ts.isExpressionStatement(n) && !LOGGING_CALL.test(n.expression.getText(source))) || (ts.isReturnStatement(n) && !returnsNothingAtTheEnd(n)) || ts.isThrowStatement(n) || (ts.isBreakStatement(n) && !(n.label === undefined && landsOnABreak(n))) || ts.isContinueStatement(n);
    if (deletable) add(n.getStart(source), n.end, "{}");
    const inner = scopeOf(n, scope, source, starts);
    n.forEachChild((child) => {
      visit(child, inner);
    });
  };
  const top: Scope = { name: "<module>", owner: undefined, lines: undefined };
  source.forEachChild((child) => {
    visit(child, top);
  });
  const seen = new Map<string, number>();
  return raw
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((m) => {
      const lineStart = text.lastIndexOf("\n", m.start - 1) + 1;
      const newline = text.indexOf("\n", m.end);
      const before = flat(text.slice(lineStart, m.start)).trimStart();
      const after = flat(text.slice(m.end, newline === -1 ? text.length : newline)).trimEnd();
      const shown = `${before.length > 32 ? `…${before.slice(-31)}` : before}「${compact(text.slice(m.start, m.end), 40)} → ${compact(m.replacement, 40)}」${after.length > 32 ? `${after.slice(0, 31)}…` : after}`;
      const key = `${file}:${m.scope.name}: ${shown}`;
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      return {
        id: n > 1 ? `${key} #${String(n)}` : key,
        file,
        line: lineAt(starts, m.start),
        lastLine: lineAt(starts, m.end),
        scopeLines: m.scope.lines,
        start: m.start,
        end: m.end,
        replacement: m.replacement,
      };
    });
}

export function mutatedFiles(): string[] {
  return [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(ROOT)].filter((file) => !UNMUTATED.some((re) => re.test(file))).sort();
}

async function parseSources(texts: readonly string[], extension: "ts" | "tsx" = "ts"): Promise<ts.SourceFile[]> {
  const base = "/__shore_mutate__";
  const paths = texts.map((_text, index) => `${base}/${String(index)}.${extension}`);
  const files = Object.fromEntries(paths.map((path, index) => [path, texts[index] ?? ""]));
  files[`${base}/tsconfig.json`] = JSON.stringify({ files: paths, compilerOptions: { noLib: true, noResolve: true } });
  const api = new API({ cwd: base, fs: createVirtualFileSystem(files) });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [`${base}/tsconfig.json`] });
    try {
      const project = snapshot.getProject(`${base}/tsconfig.json`);
      if (project === undefined) throw new Error("TypeScript did not load the mutated sources");
      const sources: ts.SourceFile[] = [];
      for (const path of paths) {
        const source = await project.program.getSourceFile(path);
        if (source === undefined) throw new Error(`TypeScript did not parse ${path}`);
        sources.push(source);
      }
      return sources;
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
}

export async function allMutants(files: readonly string[]): Promise<Map<string, Mutant[]>> {
  const result = new Map<string, Mutant[]>();
  for (const extension of ["ts", "tsx"] as const) {
    const mine = files.filter((file) => file.endsWith(`.${extension}`));
    if (mine.length === 0) continue;
    const texts = mine.map((file) => readFileSync(join(ROOT, file), "utf8"));
    const sources = await parseSources(texts, extension);
    mine.forEach((file, i) => {
      const source = sources[i];
      const text = texts[i];
      if (source === undefined || text === undefined) throw new Error(`could not parse ${file}`);
      result.set(file, mutantsOf(file, text, source));
    });
  }
  return result;
}

export interface Changes {
  readonly lines: Set<number>;
  readonly deletedAfter: Set<number>;
}

export function changedLines(rev: string): Map<string, Changes> {
  const diff = Bun.spawnSync(["git", "diff", "--no-color", "--no-ext-diff", "--relative", "--src-prefix=a/", "--dst-prefix=b/", "-U0", "-M", rev, "--", "src"], { cwd: ROOT, stderr: "pipe" });
  if (!diff.success) throw new Error(`git diff ${rev} failed: ${diff.stderr.toString().trim()}`);
  const changed = new Map<string, Changes>();
  let file: Changes | undefined;
  for (const line of diff.stdout.toString().split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(4);
      file = undefined;
      if (path.startsWith("b/")) {
        file = changed.get(path.slice(2)) ?? { lines: new Set(), deletedAfter: new Set() };
        changed.set(path.slice(2), file);
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk === null || file === undefined) continue;
    const first = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count === 0) file.deletedAfter.add(first);
    for (let i = 0; i < count; i++) file.lines.add(first + i);
  }
  return changed;
}

export function inDiff(mutant: Mutant, changed: ReadonlyMap<string, Changes>): boolean {
  const file = changed.get(mutant.file);
  if (file === undefined) return false;
  for (let line = mutant.line; line <= mutant.lastLine; line++) if (file.lines.has(line)) return true;
  for (const after of file.deletedAfter) if (mutant.line <= after && after < mutant.lastLine) return true;
  return false;
}

export interface Coverage {
  readonly tests: readonly string[];
  readonly ms: readonly number[];
  readonly hits: ReadonlyMap<string, ReadonlyMap<number, readonly number[]>>;
  readonly executable: ReadonlyMap<string, ReadonlySet<number>>;
}

export function parseLcov(text: string): Map<string, Map<number, number>> {
  const files = new Map<string, Map<number, number>>();
  let current: Map<number, number> | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("SF:")) {
      current = files.get(line.slice(3)) ?? new Map();
      files.set(line.slice(3), current);
    } else if (line.startsWith("DA:") && current !== undefined) {
      const [at, count] = line.slice(3).split(",");
      const lineNumber = Number(at);
      current.set(lineNumber, Math.max(current.get(lineNumber) ?? 0, Number(count)));
    } else if (line === "end_of_record") {
      current = undefined;
    }
  }
  return files;
}

export function testsFor(mutant: Mutant, coverage: Coverage): number[] | undefined {
  const hits = coverage.hits.get(mutant.file);
  const executable = coverage.executable.get(mutant.file);
  if (hits === undefined || executable === undefined) return undefined;
  const covering = (from: number, to: number): number[] => {
    const found = new Set<number>();
    for (let line = from; line <= to; line++) for (const test of hits.get(line) ?? []) found.add(test);
    return [...found].sort((a, b) => a - b);
  };
  for (let line = mutant.line; line <= mutant.lastLine; line++) {
    if (executable.has(line)) {
      const found = covering(mutant.line, mutant.lastLine);
      return found.length > 0 ? found : undefined;
    }
  }
  const [from, to] = mutant.scopeLines ?? [1, Number.MAX_SAFE_INTEGER];
  const found = covering(from, Math.min(to, Math.max(0, ...hits.keys())));
  return found.length > 0 ? found : undefined;
}

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "shore-mutate-"));
  scratch.add(dir);
  for (const name of COPIED) cpSync(join(ROOT, name), join(dir, name), { recursive: true });
  for (const name of LINKED) symlinkSync(join(ROOT, name), join(dir, name));
  return dir;
}

function stop(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
  const unit = running.get(pid);
  if (unit !== undefined) Bun.spawnSync(["systemctl", "--user", "kill", "--signal=SIGKILL", `${unit}.scope`], { stdout: "ignore", stderr: "ignore" });
}

function scopeMemory(pid: number, unit: string): number {
  try {
    const group = readFileSync(`/proc/${String(pid)}/cgroup`, "utf8").trim().split("::")[1] ?? "";
    if (!group.endsWith(`/${unit}.scope`)) return 0;
    const dir = `/sys/fs/cgroup${group}`;
    return unreclaimable(Number(readFileSync(`${dir}/memory.current`, "utf8")), readFileSync(`${dir}/memory.stat`, "utf8"));
  } catch {
    return 0;
  }
}

interface TestRun {
  code: number | undefined;
  ms: number;
  stoppedAt: number | undefined;
}

function mib(bytes: number): string {
  return String(Math.round(bytes / 1024 ** 2));
}

function ending(run: TestRun): string {
  if (run.code === undefined) return "timed out";
  if (run.stoppedAt !== undefined) return `stopped holding ${mib(run.stoppedAt)} MiB the kernel couldn't reclaim, over the ${mib(MEMORY_KILL_BYTES)} MiB a test run may hold`;
  return `exit ${String(run.code)}`;
}

async function bunTest(dir: string, args: readonly string[], timeoutMs: number, log?: string): Promise<TestRun> {
  const started = performance.now();
  const fd = log === undefined ? undefined : openSync(log, "w");
  scopes += 1;
  const unit = capped ? `shore-mutate-${String(process.pid)}-${String(scopes)}` : undefined;
  const proc = Bun.spawn(["setsid", ...(unit === undefined ? [] : [...cap, `--unit=${unit}`]), "bun", "test", ...args], { cwd: dir, stdout: fd ?? "ignore", stderr: fd ?? "ignore" });
  running.set(proc.pid, unit);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop(proc.pid);
  }, timeoutMs);
  let stoppedAt: number | undefined;
  const watchdog = unit === undefined ? undefined : setInterval(() => {
    const held = scopeMemory(proc.pid, unit);
    if (held <= MEMORY_KILL_BYTES) return;
    stoppedAt ??= held;
    stop(proc.pid);
  }, MEMORY_POLL_MS);
  const code = await proc.exited;
  clearTimeout(timer);
  clearInterval(watchdog);
  if (fd !== undefined) closeSync(fd);
  stop(proc.pid);
  running.delete(proc.pid);
  return { code: timedOut ? undefined : code, ms: performance.now() - started, stoppedAt };
}

function buildIsolationImage(): string | undefined {
  const built = Bun.spawnSync(["docker", "build", "-q", "--build-arg", `BUN_VERSION=${readFileSync(join(ROOT, ".bun-version"), "utf8").trim()}`, "-f", join(ROOT, "scripts", "isolation.Dockerfile"), join(ROOT, "scripts")], { stderr: "pipe" });
  const image = built.stdout.toString().trim();
  return built.exitCode === 0 && image !== "" ? image : undefined;
}

async function isolationTest(image: string, dir: string, timeoutMs: number, log?: string): Promise<TestRun> {
  const started = performance.now();
  const fd = log === undefined ? undefined : openSync(log, "w");
  containers += 1;
  const name = `shore-mutate-${String(process.pid)}-${String(containers)}`;
  const mounts = [`${ROOT}:/src/daemon:ro`, ...COPIED.map((copied) => `${join(dir, copied)}:/src/daemon/${copied}:ro`)].flatMap((mount) => ["-v", mount]);
  const proc = Bun.spawn(["docker", "run", "--rm", "--name", name, ...mounts, image, TEST_TIMEOUT, `./tests/${ISOLATION}`], { stdout: fd ?? "ignore", stderr: fd ?? "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    Bun.spawnSync(["docker", "kill", name], { stdout: "ignore", stderr: "ignore" });
  }, timeoutMs);
  const code = await proc.exited;
  clearTimeout(timer);
  if (fd !== undefined) closeSync(fd);
  return { code: timedOut ? undefined : code, ms: performance.now() - started, stoppedAt: undefined };
}

function cleanUp(): void {
  for (const pid of running.keys()) stop(pid);
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    cleanUp();
    process.exit(130);
  });
}

async function pool<T, R>(items: readonly T[], workers: number, label: string, work: (dir: string, item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  let done = 0;
  const dirs = Array.from({ length: Math.min(workers, items.length) }, workspace);
  try {
    await Promise.all(
      dirs.map(async (dir) => {
        for (;;) {
          const index = next++;
          const item = items[index];
          if (item === undefined) return;
          results[index] = await work(dir, item);
          done++;
          if (done % 25 === 0 || done === items.length) process.stderr.write(`  ${label} ${String(done)}/${String(items.length)}\n`);
        }
      }),
    );
  } finally {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
      scratch.delete(dir);
    }
  }
  return results;
}

function failures(log: string): string {
  let lines: string[];
  try {
    lines = readFileSync(log, "utf8").split("\n");
  } catch {
    return "";
  }
  const shown = new Set<number>();
  lines.forEach((line, i) => {
    if (!line.startsWith("(fail)")) return;
    for (let j = Math.max(0, i - 30); j <= i; j++) shown.add(j);
  });
  if (shown.size === 0) for (let j = Math.max(0, lines.length - 40); j < lines.length; j++) shown.add(j);
  return [...shown].sort((a, b) => a - b).map((j) => `    | ${lines[j] ?? ""}`).join("\n");
}

function allTests(): string[] {
  return [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync(join(ROOT, "tests"))].sort();
}

function testsChangedSince(rev: string): Set<string> {
  const diff = Bun.spawnSync(["git", "diff", "--name-only", "--no-renames", "--relative", rev, "--", "tests"], { cwd: ROOT, stderr: "pipe" });
  if (!diff.success) throw new Error(`git diff ${rev} failed: ${diff.stderr.toString().trim()}`);
  return new Set(diff.stdout.toString().split("\n").filter((line) => line.startsWith("tests/")).map((line) => line.slice("tests/".length)));
}

function afterSecondTry(first: Result, second: Result | undefined): Result {
  if (second === undefined) return first;
  if (second.outcome === "killed" || second.outcome === "timeout" || first.outcome === "uncovered") return second;
  return first;
}

async function collectCoverage(files: ReadonlySet<string>, workers: number, tests: readonly string[] = allTests()): Promise<{ coverage: Coverage; problems: string[] }> {
  const logs = mkdtempSync(join(tmpdir(), "shore-mutate-logs-"));
  const runs = await pool(tests, workers, "coverage", async (dir, test) => {
    const out = join(dir, "coverage-out");
    rmSync(out, { recursive: true, force: true });
    const log = join(logs, `${test.replaceAll("/", "_")}.log`);
    const run = await bunTest(dir, [TEST_TIMEOUT, "--coverage", "--coverage-reporter=lcov", `--coverage-dir=${out}`, `./tests/${test}`], MIN_TIMEOUT_MS * 10, log);
    let lcov = "";
    try {
      lcov = readFileSync(join(out, "lcov.info"), "utf8");
    } catch {
      lcov = "";
    }
    rmSync(out, { recursive: true, force: true });
    return { test, run, lcov: parseLcov(lcov), log };
  });
  const problems: string[] = [];
  const hits = new Map<string, Map<number, number[]>>();
  const executable = new Map<string, Set<number>>();
  runs.forEach(({ test, run, lcov, log }, index) => {
    if (run.code !== 0) problems.push(`tests/${test} fails before any mutation (${ending(run)}); its output is in ${log}\n${failures(log)}`);
    else rmSync(log, { force: true });
    for (const [file, lines] of lcov) {
      if (!files.has(file)) continue;
      const fileHits = hits.get(file) ?? new Map<number, number[]>();
      hits.set(file, fileHits);
      const fileLines = executable.get(file) ?? new Set<number>();
      executable.set(file, fileLines);
      for (const [line, count] of lines) {
        fileLines.add(line);
        if (count > 0) fileHits.set(line, [...(fileHits.get(line) ?? []), index]);
      }
    }
  });
  if (problems.length === 0) rmSync(logs, { recursive: true, force: true });
  return { coverage: { tests, ms: runs.map((r) => r.run.ms), hits, executable }, problems };
}

async function underIsolation(image: string, results: readonly Result[], workers: number): Promise<{ results: Result[]; problems: string[] }> {
  const missed = results.filter((r) => r.outcome === "survived" || r.outcome === "uncovered");
  if (missed.length === 0) return { results: [...results], problems: [] };
  const timeoutMs = MIN_TIMEOUT_MS * TIMEOUT_FACTOR;
  const [baseline] = await pool([0], 1, "isolation", async (dir) => {
    const log = join(dir, "isolation.log");
    return { run: await isolationTest(image, dir, timeoutMs, log), log };
  });
  if (baseline === undefined || baseline.run.code !== 0) {
    return { results: [...results], problems: [`tests/${ISOLATION} fails in its container before any mutation (${baseline === undefined ? "it didn't run" : ending(baseline.run)})${baseline === undefined ? "" : `\n${failures(baseline.log)}`}`] };
  }
  console.error(`${String(missed.length)} mutants no other test catches, run against tests/${ISOLATION} in its container`);
  const caught = new Map(await pool(missed, workers, "isolation", async (dir, { mutant }): Promise<[Mutant, Outcome | undefined]> => {
    const path = join(dir, mutant.file);
    const pristine = readFileSync(path, "utf8");
    writeFileSync(path, pristine.slice(0, mutant.start) + mutant.replacement + pristine.slice(mutant.end));
    try {
      const run = await isolationTest(image, dir, timeoutMs);
      return [mutant, run.code === 0 ? undefined : run.code === undefined ? "timeout" : "killed"];
    } finally {
      writeFileSync(path, pristine);
    }
  }));
  return { results: results.map((r) => ({ mutant: r.mutant, outcome: caught.get(r.mutant) ?? r.outcome })), problems: [] };
}

interface Result {
  readonly mutant: Mutant;
  readonly outcome: Outcome;
}

function stem(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.(test\.)?tsx?$/u, "");
}

export function likeliestFirst(mutant: Mutant, tests: readonly number[], coverage: Coverage): number[] {
  const own = stem(mutant.file);
  const rank = (t: number): number => (stem(coverage.tests[t] ?? "") === own ? 0 : 1);
  return [...tests].sort((a, b) => rank(a) - rank(b) || (coverage.ms[a] ?? 0) - (coverage.ms[b] ?? 0) || a - b);
}

export function failingFile(log: string): string | undefined {
  let current: string | undefined;
  for (const line of log.split("\n")) {
    const header = /^(?:::group::)?(?:\.\/)?(tests\/\S+\.test\.tsx?):$/.exec(line);
    if (header !== null) current = header[1];
    else if (line.startsWith("(fail)")) return current;
  }
  return undefined;
}

async function runMutants(mutants: readonly Mutant[], coverage: Coverage, workers: number): Promise<{ results: Result[]; problems: string[] }> {
  const planned = mutants.map((mutant) => {
    const tests = testsFor(mutant, coverage);
    return { mutant, tests: tests === undefined ? undefined : likeliestFirst(mutant, tests, coverage) };
  });
  const covered = planned.filter((p) => p.tests !== undefined);
  const cost = (tests: readonly number[] | undefined): number => (tests ?? []).reduce((sum, t) => sum + (coverage.ms[t] ?? 0), 0);
  const timeoutFor = (tests: readonly number[]): number => Math.max(MIN_TIMEOUT_MS, Math.ceil(cost(tests) * TIMEOUT_FACTOR));
  const paths = (tests: readonly number[]): string[] => tests.map((t) => `./tests/${coverage.tests[t] ?? ""}`);
  covered.sort((a, b) => cost(b.tests) - cost(a.tests));
  const files = covered.reduce((sum, p) => sum + (p.tests?.length ?? 0), 0);
  console.error(`${String(mutants.length)} mutants, ${String(mutants.length - covered.length)} on lines no test runs, ${covered.length === 0 ? "0" : (files / covered.length).toFixed(1)} test files each on average, ${String(workers)} workers`);
  const problems: string[] = [];
  const together = new Map<string, Promise<boolean>>();
  const passTogether = (dir: string, tests: readonly number[]): Promise<boolean> => {
    const key = tests.join(" ");
    const known = together.get(key);
    if (known !== undefined) return known;
    const check = (async () => {
      const log = join(dir, "together.log");
      const run = await bunTest(dir, [TEST_TIMEOUT, "--bail", ...paths(tests)], timeoutFor(tests), log);
      if (run.code === 0) return true;
      const cause = run.stoppedAt === undefined ? ", though each passes on its own: an earlier file leaves something behind that a later one trips on" : "";
      problems.push(`${paths(tests).join(" ")} fail together with nothing mutated (${ending(run)})${cause}\n${failures(log)}`);
      return false;
    })();
    together.set(key, check);
    return check;
  };
  const ran = await pool(covered, workers, "mutants", async (dir, { mutant, tests }): Promise<Result> => {
    const chosen = tests ?? [];
    const path = join(dir, mutant.file);
    const log = join(dir, "mutant.log");
    const pristine = readFileSync(path, "utf8");
    writeFileSync(path, pristine.slice(0, mutant.start) + mutant.replacement + pristine.slice(mutant.end));
    let run: TestRun;
    try {
      run = await bunTest(dir, [TEST_TIMEOUT, "--bail", ...paths(chosen)], timeoutFor(chosen), log);
    } finally {
      writeFileSync(path, pristine);
    }
    if (run.code === 0) return { mutant, outcome: "survived" };
    const caught: Outcome = run.code === undefined ? "timeout" : "killed";
    if (chosen.length === 1) return { mutant, outcome: caught };
    const failed = run.code === undefined ? undefined : failingFile(readFileSync(log, "utf8"));
    const at = chosen.findIndex((t) => `tests/${coverage.tests[t] ?? ""}` === failed);
    if (at === 0) return { mutant, outcome: caught };
    return { mutant, outcome: await passTogether(dir, at === -1 ? chosen : chosen.slice(0, at + 1)) ? caught : "leaked" };
  });
  const uncovered = planned.filter((p) => p.tests === undefined).map(({ mutant }): Result => ({ mutant, outcome: "uncovered" }));
  const order = new Map(mutants.map((m, i) => [m, i]));
  return { results: [...ran, ...uncovered].sort((a, b) => (order.get(a.mutant) ?? 0) - (order.get(b.mutant) ?? 0)), problems };
}

export function floorFor(file: string): number {
  return DAEMON_FLOORS[file] ?? 1;
}

export function tableProblems(mutants: ReadonlyMap<string, readonly Mutant[]>): string[] {
  const ids = new Set<string>();
  for (const list of mutants.values()) for (const m of list) ids.add(m.id);
  const problems: string[] = [];
  for (const [file, floor] of Object.entries(DAEMON_FLOORS)) {
    if ((mutants.get(file)?.length ?? 0) === 0) problems.push(`floor for ${file}, which has no mutants`);
    if (!(floor >= 0 && floor < 1)) problems.push(`floor for ${file} is ${String(floor)}; a file with no floor must catch every mutant, so a floor must be below 1`);
  }
  const listed = new Set<string>();
  for (const id of DAEMON_EQUIVALENTS) {
    if (listed.has(id)) problems.push(`equivalent mutant listed twice: ${id}`);
    listed.add(id);
    if (!ids.has(id)) problems.push(`equivalent mutant matches no mutant: ${id}`);
  }
  return problems;
}

function shardOf(files: readonly string[], mutants: ReadonlyMap<string, readonly Mutant[]>, index: number, count: number): string[] {
  const loads = Array.from({ length: count }, () => 0);
  const mine: string[] = [];
  for (const file of [...files].sort((a, b) => (mutants.get(b)?.length ?? 0) - (mutants.get(a)?.length ?? 0) || a.localeCompare(b))) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + (mutants.get(file)?.length ?? 0);
    if (lightest === index - 1) mine.push(file);
  }
  return mine.sort();
}

function describe(result: Result): string {
  const shown = result.outcome === "uncovered" ? "no test runs" : result.outcome === "leaked" ? "failed only from another test file's leftovers" : result.outcome;
  return `${shown}: ${result.mutant.file}:${String(result.mutant.line)}  ${result.mutant.id}`;
}

async function main(args: readonly string[]): Promise<number> {
  setPriority(19);
  const listOnly = args.includes("--list");
  const filters = args.filter((a) => !a.startsWith("--"));
  const diffArg = args.find((a) => a.startsWith("--diff="));
  const shardArg = args.find((a) => a.startsWith("--shard="));
  const shard = shardArg === undefined ? undefined : /^--shard=(\d+)\/(\d+)$/.exec(shardArg);
  if (shard === null || (shard !== undefined && (Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2])))) {
    console.error("--shard takes i/n with 1 <= i <= n, such as --shard=2/4");
    return 2;
  }
  const files = mutatedFiles();
  const mutants = await allMutants(files);
  const problems = tableProblems(mutants);
  const equivalent = new Set(DAEMON_EQUIVALENTS);

  if (diffArg !== undefined && args.includes("--count")) {
    const changed = changedLines(diffArg.slice("--diff=".length));
    console.log(String([...mutants.values()].flat().filter((m) => inDiff(m, changed)).length));
    for (const p of problems) console.error(`problem: ${p}`);
    return problems.length > 0 ? 1 : 0;
  }

  if (listOnly) {
    for (const file of files) {
      const mine = mutants.get(file) ?? [];
      if (mine.length === 0 || (filters.length > 0 && !filters.some((f) => file.includes(f)))) continue;
      console.log(`${String(mine.length).padStart(5)}  ${file}`);
      if (filters.length > 0) for (const m of mine) console.log(`         ${String(m.line).padStart(5)}  ${m.id}`);
    }
    for (const p of problems) console.error(`problem: ${p}`);
    return problems.length > 0 ? 1 : 0;
  }

  const generated = Bun.spawnSync([process.execPath, join(ROOT, "scripts", "generate.ts")], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  if (generated.exitCode !== 0) {
    console.log("problem: generating the wire types, validators and browser assets failed");
    return 1;
  }
  process.env.SHORE_GENERATED = "1";
  const requested = Number(args.find((a) => a.startsWith("--workers="))?.slice("--workers=".length));
  const workers = Number.isInteger(requested) && requested > 0
    ? requested
    : Math.max(1, Math.min(Math.floor(availableParallelism() / 4), capped ? Math.floor(freemem() / (MEMORY_CAP_BYTES * 1.25)) : Infinity));
  if (!capped) console.error("systemd-run --user is unavailable, so test runs have no memory cap");
  const writeMap = args.find((a) => a.startsWith("--write-map="))?.slice("--write-map=".length);
  if (writeMap !== undefined) {
    const { coverage, problems: baseline } = await collectCoverage(new Set(files), workers);
    const map = coverageMap(coverage);
    writeFileSync(writeMap, JSON.stringify(map));
    console.log(`${writeMap} says which of ${String(map.tests.length)} test files run each of ${String(Object.keys(map.files).length)} files`);
    problems.push(...baseline);
    for (const p of problems) console.log(`problem: ${p}`);
    return problems.length > 0 ? 1 : 0;
  }
  if (args.includes("--isolation")) {
    isolationImage = buildIsolationImage();
    if (isolationImage === undefined) {
      console.log("problem: --isolation needs docker to build scripts/isolation.Dockerfile, and it didn't build");
      return 1;
    }
  }

  if (diffArg !== undefined) {
    const rev = diffArg.slice("--diff=".length);
    const changed = changedLines(rev);
    const inScope = [...mutants.values()].flat().filter((m) => inDiff(m, changed));
    const chosen = shard === undefined ? inScope : inScope.filter((_m, i) => i % Number(shard[2]) === Number(shard[1]) - 1);
    console.log(`${String(inScope.length)} mutants on lines changed since ${rev}${shard === undefined ? "" : `, ${String(chosen.length)} of them in shard ${shard[1] ?? ""}/${shard[2] ?? ""}`}`);
    if (chosen.length === 0) {
      for (const p of problems) console.log(`problem: ${p}`);
      return problems.length > 0 ? 1 : 0;
    }
    const every = allTests();
    const mapPath = args.find((a) => a.startsWith("--map="))?.slice("--map=".length);
    const map = mapPath === undefined ? undefined : readCoverageMap(mapPath);
    if (mapPath !== undefined && map === undefined) console.error(`${mapPath} isn't a coverage map, so every test file runs for coverage`);
    const first = map === undefined ? every : testsToCover(map, changed.keys(), testsChangedSince(rev), every);
    if (first.length < every.length) console.error(`${String(first.length)} of ${String(every.length)} test files ran the changed files on main or changed since, so coverage comes from them first`);
    const { coverage, problems: baseline } = await collectCoverage(new Set(chosen.map((m) => m.file)), workers, first);
    problems.push(...baseline);
    if (baseline.length > 0) {
      for (const p of problems) console.log(`problem: ${p}`);
      return 1;
    }
    const ran = await runMutants(chosen, coverage, workers);
    problems.push(...ran.problems);
    let tried = ran.results;
    const escaped = tried.filter((r) => r.outcome !== "killed" && r.outcome !== "timeout" && !equivalent.has(r.mutant.id)).map((r) => r.mutant);
    const rest = every.filter((test) => !first.includes(test));
    if (escaped.length > 0 && rest.length > 0) {
      console.error(`${String(escaped.length)} mutants escaped those test files, so they run again against the other ${String(rest.length)}`);
      const wider = await collectCoverage(new Set(escaped.map((m) => m.file)), workers, rest);
      problems.push(...wider.problems);
      if (wider.problems.length > 0) {
        for (const p of problems) console.log(`problem: ${p}`);
        return 1;
      }
      const again = await runMutants(escaped, wider.coverage, workers);
      problems.push(...again.problems);
      const second = new Map(again.results.map((r) => [r.mutant, r]));
      tried = tried.map((r) => afterSecondTry(r, second.get(r.mutant)));
    }
    const contained = isolationImage === undefined ? { results: tried, problems: [] } : await underIsolation(isolationImage, tried, workers);
    problems.push(...contained.problems);
    const results = contained.results;
    let missed = 0;
    for (const r of results) {
      const caught = r.outcome === "killed" || r.outcome === "timeout";
      if (equivalent.has(r.mutant.id)) {
        if (caught) problems.push(`listed as equivalent, but a test catches it: ${r.mutant.id}`);
        continue;
      }
      if (caught) continue;
      console.log(describe(r));
      if (r.outcome !== "leaked") missed++;
    }
    const leaked = results.filter((r) => r.outcome === "leaked" && !equivalent.has(r.mutant.id)).length;
    console.log(`${String(results.length - missed - leaked)}/${String(results.length)} mutants on changed lines caught${leaked > 0 ? `, ${String(leaked)} failed only from another test file's leftovers` : ""}`);
    if (missed > 0) console.log("Every mutant on a changed line must fail a test. Add a test for each one above, or, when no input can tell a mutant apart from the original, add its id to DAEMON_EQUIVALENTS in scripts/mutation_guards.ts and say why in the pull request.");
    for (const p of problems) console.log(`problem: ${p}`);
    return missed > 0 || problems.length > 0 ? 1 : 0;
  }

  const filtered = files.filter((file) => (mutants.get(file)?.length ?? 0) > 0 && (filters.length === 0 || filters.some((f) => file.includes(f))));
  const targets = shard === undefined ? filtered : shardOf(filtered, mutants, Number(shard[1]), Number(shard[2]));
  const chosen = targets.flatMap((file) => mutants.get(file) ?? []);
  if (targets.length === 0) {
    console.log("no files to mutate");
    for (const p of problems) console.log(`problem: ${p}`);
    return problems.length > 0 ? 1 : 0;
  }
  const { coverage, problems: baseline } = await collectCoverage(new Set(targets), workers);
  problems.push(...baseline);
  if (baseline.length > 0 || args.includes("--baseline")) {
    for (const p of problems) console.log(`problem: ${p}`);
    return problems.length > 0 ? 1 : 0;
  }
  const { results, problems: leaks } = await runMutants(chosen, coverage, workers);
  problems.push(...leaks);
  const showSurvivors = args.includes("--survivors");
  let below = 0;
  let caughtAll = 0;
  let countedAll = 0;
  for (const file of targets) {
    const mine = results.filter((r) => r.mutant.file === file);
    const counted = mine.filter((r) => !equivalent.has(r.mutant.id));
    for (const r of mine) if (equivalent.has(r.mutant.id) && (r.outcome === "killed" || r.outcome === "timeout")) problems.push(`listed as equivalent, but a test catches it: ${r.mutant.id}`);
    const caught = counted.filter((r) => r.outcome === "killed" || r.outcome === "timeout").length;
    caughtAll += caught;
    countedAll += counted.length;
    const rate = counted.length === 0 ? 1 : caught / counted.length;
    const floor = floorFor(file);
    const failing = rate < floor;
    if (failing) below++;
    const uncovered = counted.filter((r) => r.outcome === "uncovered").length;
    const timedOut = counted.filter((r) => r.outcome === "timeout").length;
    const leaked = counted.filter((r) => r.outcome === "leaked").length;
    const notes = [uncovered > 0 ? `${String(uncovered)} on lines no test runs` : "", timedOut > 0 ? `${String(timedOut)} timed out` : "", leaked > 0 ? `${String(leaked)} failed only from another test file's leftovers` : ""].filter((n) => n !== "").join(", ");
    console.log(`${failing ? "BELOW" : "ok   "} ${(rate * 100).toFixed(1).padStart(5)}% (floor ${String(Math.round(floor * 100))}%) ${String(caught)}/${String(counted.length)}${notes === "" ? "" : ` (${notes})`}  ${file}`);
    if (!showSurvivors && !failing) continue;
    for (const r of counted) if (r.outcome === "survived" || r.outcome === "uncovered" || r.outcome === "leaked") console.log(`    ${describe(r)}`);
  }
  console.log(`${String(caughtAll)}/${String(countedAll)} mutants caught`);
  for (const p of problems) console.log(`problem: ${p}`);
  return below > 0 || problems.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
