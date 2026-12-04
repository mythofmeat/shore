import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { applyPatch } from "../src/tools/patch/apply.ts";
import { testTmp } from "./support/tmp.ts";

const SCENARIOS = join(import.meta.dir, "fixtures", "codex_apply_patch", "scenarios");

function snapshot(root: string, dir = root, entries: Record<string, string> = {}): Record<string, string> {
  if (!existsSync(dir)) return entries;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      entries[relative(root, path)] = "<dir>";
      snapshot(root, path, entries);
    } else {
      entries[relative(root, path)] = readFileSync(path).toString("hex");
    }
  }
  return entries;
}

describe("Codex's apply_patch scenarios", () => {
  const names = readdirSync(SCENARIOS).filter((name) => statSync(join(SCENARIOS, name)).isDirectory()).sort();

  test("all of them are here", () => {
    expect(names.length).toBe(23);
  });

  for (const name of names) {
    test(name, async () => {
      const scenario = join(SCENARIOS, name);
      const work = testTmp(`patch-scenario-${name}-${crypto.randomUUID()}`);
      mkdirSync(work, { recursive: true });
      if (existsSync(join(scenario, "input"))) cpSync(join(scenario, "input"), work, { recursive: true });
      await applyPatch(readFileSync(join(scenario, "patch.txt"), "utf8"), work).catch(() => "");
      expect(snapshot(work)).toEqual(snapshot(join(scenario, "expected")));
    });
  }
});
