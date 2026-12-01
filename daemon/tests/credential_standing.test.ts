import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import {
  configureCredentialStanding,
  credentialStanding,
  forgetCredentialStanding,
  noteCredentialStanding,
  standingForFailure,
} from "../src/llm/credential_standing.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-12T10:00:00Z");
const HOUR = 60 * 60 * 1000;

afterEach(() => {
  configureCredentialStanding(undefined);
});

function cache(name: string): string {
  return testTmp(`credential-standing-${name}-${crypto.randomUUID()}`);
}

function saved(dir: string, provider: string): unknown {
  return JSON.parse(readFileSync(join(dir, "providers", provider, "credentials.json"), "utf8"));
}

test("standings are kept in memory with no cache folder, and saved pretty printed with their version with one", () => {
  configureCredentialStanding(undefined);
  noteCredentialStanding("deepseek", "work", "works", null, NOW);
  expect(credentialStanding("deepseek", "work")).toEqual({ standing: "works", detail: null, checked_at: "2026-11-12T10:00:00.000Z" });
  expect(credentialStanding("deepseek", "home")).toBeUndefined();

  const dir = cache("saved");
  configureCredentialStanding(dir);
  expect(credentialStanding("deepseek", "work")).toBeUndefined();
  noteCredentialStanding("deepseek", "work", "invalid", "401 from the provider", NOW);
  expect(readFileSync(join(dir, "providers", "deepseek", "credentials.json"), "utf8")).toBe(`${JSON.stringify({
    version: 1, credentials: { work: { standing: "invalid", detail: "401 from the provider", checked_at: "2026-11-12T10:00:00.000Z" } },
  }, null, 2)}\n`);
  expect(readdirSync(join(dir, "providers", "deepseek"))).toEqual(["credentials.json"]);
});

test("a standing that hasn't changed is saved again only once the saved one is over an hour old", () => {
  const dir = cache("stale");
  configureCredentialStanding(dir);
  noteCredentialStanding("deepseek", "work", "works", null, NOW);
  noteCredentialStanding("deepseek", "work", "works", null, NOW + HOUR);
  expect(saved(dir, "deepseek")).toMatchObject({ credentials: { work: { checked_at: "2026-11-12T10:00:00.000Z" } } });
  expect(credentialStanding("deepseek", "work")?.checked_at).toBe("2026-11-12T11:00:00.000Z");

  const later = cache("later");
  configureCredentialStanding(later);
  noteCredentialStanding("deepseek", "work", "works", null, NOW);
  noteCredentialStanding("deepseek", "work", "works", null, NOW + HOUR + 1);
  expect(saved(later, "deepseek")).toMatchObject({ credentials: { work: { checked_at: "2026-11-12T11:00:00.001Z" } } });
});

test("a new standing or detail is saved at once", () => {
  const dir = cache("changed");
  configureCredentialStanding(dir);
  noteCredentialStanding("deepseek", "work", "works", "fine", NOW);
  noteCredentialStanding("deepseek", "work", "works", "still fine", NOW + 1);
  expect(saved(dir, "deepseek")).toMatchObject({ credentials: { work: { detail: "still fine" } } });
  noteCredentialStanding("deepseek", "work", "over_quota", "still fine", NOW + 2);
  expect(saved(dir, "deepseek")).toMatchObject({ credentials: { work: { standing: "over_quota" } } });
});

test("forgetting a standing removes it from the file or moves it to a new name, and forgetting one never noted writes nothing", () => {
  const dir = cache("forget");
  configureCredentialStanding(dir);
  forgetCredentialStanding("deepseek", "nobody", "somebody");
  forgetCredentialStanding("deepseek", "nobody");
  expect(existsSync(join(dir, "providers", "deepseek"))).toBe(false);

  noteCredentialStanding("deepseek", "work", "works", null, NOW);
  noteCredentialStanding("deepseek", "home", "invalid", null, NOW);
  forgetCredentialStanding("deepseek", "work", "office");
  forgetCredentialStanding("deepseek", "home");
  configureCredentialStanding(dir);
  expect([credentialStanding("deepseek", "work"), credentialStanding("deepseek", "home"), credentialStanding("deepseek", "office")?.standing])
    .toEqual([undefined, undefined, "works"]);
});

test("a standings file that can't be read or saved is warned about, leaves nothing behind, and the standing is still kept in memory", () => {
  const dir = cache("broken");
  const folder = join(dir, "providers", "deepseek");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "credentials.json"), "{ not json");
  mkdirSync(join(dir, "providers", "openai", "credentials.json"), { recursive: true });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    configureCredentialStanding(dir);
    expect(credentialStanding("deepseek", "work")).toBeUndefined();
    expect(credentialStanding("anthropic", "work")).toBeUndefined();
    noteCredentialStanding("openai", "work", "works", null, NOW);
    noteCredentialStanding("anthropic", "work", "works", 1n as unknown as string, NOW);
    expect(credentialStanding("openai", "work")?.standing).toBe("works");
    expect(readdirSync(join(dir, "providers", "openai"))).toEqual(["credentials.json"]);
    expect(readdirSync(join(dir, "providers", "anthropic"))).toEqual([]);
    expect(warned.mock.calls.map(call => String(call[0]).split(": ").slice(0, 2).join(": "))).toEqual([
      "shore: could not read credential standings for deepseek",
      "shore: could not read credential standings for openai",
      "shore: could not save credential standings for openai",
      "shore: could not save credential standings for anthropic",
    ]);
  } finally {
    warned.mockRestore();
  }
});

test("a refused key stands as invalid and a spent quota or budget as over quota, while other failures say nothing about the key", () => {
  expect(standingForFailure("invalid_key")).toBe("invalid");
  expect(standingForFailure("quota_exhausted")).toBe("over_quota");
  expect(standingForFailure("budget_exhausted")).toBe("over_quota");
  for (const kind of ["missing_key", "rate_limited_credential", "not_credential_failure", "unknown"] as const) {
    expect(standingForFailure(kind), kind).toBeUndefined();
  }
});
