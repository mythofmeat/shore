import { readFileSync } from "node:fs";

export interface CoverageMap {
  readonly tests: readonly string[];
  readonly files: Readonly<Record<string, readonly string[]>>;
}

export interface CoverageHits {
  readonly tests: readonly string[];
  readonly hits: ReadonlyMap<string, ReadonlyMap<number, readonly number[]>>;
}

export function coverageMap(coverage: CoverageHits): CoverageMap {
  const files: Record<string, string[]> = {};
  for (const [file, lines] of [...coverage.hits].sort(([a], [b]) => a.localeCompare(b))) {
    const tests = new Set<number>();
    for (const hit of lines.values()) for (const t of hit) tests.add(t);
    files[file] = [...tests].sort((a, b) => a - b).map((t) => coverage.tests[t] ?? "");
  }
  return { tests: coverage.tests, files };
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function parseCoverageMap(text: string): CoverageMap | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { tests, files } = parsed as { tests?: unknown; files?: unknown };
  if (!strings(tests) || typeof files !== "object" || files === null) return undefined;
  const entries = Object.entries(files);
  if (!entries.every(([, value]) => strings(value))) return undefined;
  return { tests, files: Object.fromEntries(entries) as Record<string, string[]> };
}

export function readCoverageMap(path: string): CoverageMap | undefined {
  try {
    return parseCoverageMap(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

export function testsToCover(map: CoverageMap, changedFiles: Iterable<string>, changedTests: ReadonlySet<string>, every: readonly string[]): string[] {
  const known = new Set(map.tests);
  const ran = new Set<string>();
  for (const file of changedFiles) for (const test of map.files[file] ?? []) ran.add(test);
  return every.filter((test) => ran.has(test) || changedTests.has(test) || !known.has(test));
}
