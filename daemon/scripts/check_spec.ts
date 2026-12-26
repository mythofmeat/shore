import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Glob } from "bun";

const REPO = join(import.meta.dir, "..", "..");
const SPEC = join(REPO, "features");
const UNTESTED = 14;

type Listed = Record<string, Record<string, string[]>>;

const offenders: string[] = [];
const literals = new Map<string, ReadonlySet<string>>();
const lists = new Map<string, Listed>();
const listedFiles = new Set<string>();
let scenarios = 0;
let untested = 0;

function isThere(path: string, name: string): boolean {
  let named = literals.get(path);
  if (named === undefined) {
    const file = join(REPO, path);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    named = new Set([...text.matchAll(/\(\s*("(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)\s*,/g)].map(([, literal = ""]) => literal));
    literals.set(path, named);
  }
  return named.has(JSON.stringify(name)) || named.has(`\`${name}\``);
}

function listOf(area: string): Listed {
  let list = lists.get(area);
  if (list === undefined) {
    const file = join(SPEC, area, "tests.json");
    list = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Listed : {};
    lists.set(area, list);
  }
  return list;
}

for (const rel of [...new Glob("**/*.feature").scanSync(SPEC)].sort()) {
  listedFiles.add(rel);
  const area = dirname(rel);
  const listed = listOf(area)[rel.slice(area.length + 1)] ?? {};
  const written = new Set<string>();
  for (const [, name = ""] of readFileSync(join(SPEC, rel), "utf8").matchAll(/^\s*Scenario(?: Outline)?:\s*(.*\S)\s*$/gm)) {
    scenarios++;
    if (written.has(name)) offenders.push(`${rel}: two scenarios are called "${name}"`);
    written.add(name);
    const tests = listed[name];
    if (tests === undefined) offenders.push(`${rel}: "${name}" is not in tests.json`);
    else if (tests.length === 0) untested++;
    for (const test of tests ?? []) {
      const [path = ""] = test.split(": ", 1);
      if (!isThere(path, test.slice(path.length + 2))) offenders.push(`${rel}: "${name}" names a test that isn't there: ${test}`);
    }
  }
  for (const name of Object.keys(listed)) if (!written.has(name)) offenders.push(`${rel}: tests.json has "${name}", which is not a scenario`);
}

for (const [area, list] of lists) {
  for (const file of Object.keys(list)) if (!listedFiles.has(join(area, file))) offenders.push(`${area}/tests.json has ${file}, which is not there`);
}

if (untested > UNTESTED) offenders.push(`${String(untested)} scenarios have no test, and at most ${String(UNTESTED)} may`);
if (untested < UNTESTED) offenders.push(`only ${String(untested)} scenarios have no test now: lower UNTESTED in scripts/check_spec.ts from ${String(UNTESTED)}`);

if (offenders.length > 0) {
  console.error(`features/ and its tests don't match in ${String(offenders.length)} place(s):\n`);
  for (const offender of offenders) console.error(`  ${offender}`);
  console.error("\nEach folder's tests.json names the tests behind each scenario. Change it with the scenario or the test.");
  process.exit(1);
}
console.log(`${String(scenarios)} scenarios, ${String(scenarios - untested)} of them with tests`);
