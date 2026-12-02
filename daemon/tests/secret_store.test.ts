import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { SecretStore, secretStoreFor, secretStorePath } from "../src/llm/secret_store.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

function place(name: string): string {
  const dir = testTmp(`secret-store-${name}-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function written(path: string, providers: unknown): void {
  writeFileSync(path, JSON.stringify({ version: 1, providers }));
}

test("keys are saved to a file only their owner can read, pretty printed with its version, whatever the umask", () => {
  const dir = place("save");
  const store = new SecretStore(secretStorePath(dir));
  const umask = process.umask(0o277);
  try {
    store.set("deepseek", "work", "sk-not-a-real-key");
    store.set("deepseek", "home", "sk-another-fake");
  } finally {
    process.umask(umask);
  }
  expect(readFileSync(store.path, "utf8")).toBe(`${JSON.stringify({ version: 1, providers: { deepseek: { work: "sk-not-a-real-key", home: "sk-another-fake" } } }, null, 2)}\n`);
  expect(statSync(store.path).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["provider_secrets.json"]);
  expect([store.get("deepseek", "work"), store.has("deepseek", "home"), store.has("deepseek", "gone"), store.any()]).toEqual(["sk-not-a-real-key", true, false, true]);
  rmSync(dir, { recursive: true, force: true });
});

test("a store notices its file being changed or removed from outside, and rereads it only when its modified time moves", () => {
  const dir = place("reread");
  const store = new SecretStore(secretStorePath(dir));
  store.set("openrouter", "work", "first");
  rmSync(store.path);
  expect(store.get("openrouter", "work")).toBeUndefined();
  written(store.path, { openrouter: { work: "second" } });
  utimesSync(store.path, 1000, 1000);
  expect(store.get("openrouter", "work")).toBe("second");
  written(store.path, { openrouter: { work: "third" } });
  utimesSync(store.path, 1000, 1000);
  expect(store.get("openrouter", "work")).toBe("second");
  utimesSync(store.path, 2000, 2000);
  expect(store.get("openrouter", "work")).toBe("third");
  rmSync(dir, { recursive: true, force: true });
});

test("a store whose file can't be looked at, or isn't JSON, says so instead of acting empty", async () => {
  const dir = place("broken");
  writeFileSync(join(dir, "file"), "not a folder");
  const lookedAt = new SecretStore(join(dir, "file", "provider_secrets.json"));
  expect(await rejectionOf(Promise.resolve().then(() => lookedAt.get("a", "b")))).toMatchObject({ code: "ENOTDIR" });
  writeFileSync(join(dir, "provider_secrets.json"), "{ not json");
  expect(() => new SecretStore(secretStorePath(dir)).get("a", "b")).toThrow(`${secretStorePath(dir)} is not valid JSON`);
  rmSync(dir, { recursive: true, force: true });
});

test("only string keys under an object of providers count, and blank ones are as good as none", () => {
  const dir = place("shapes");
  const path = secretStorePath(dir);
  const read = (providers: unknown) => {
    written(path, providers);
    return new SecretStore(path);
  };
  for (const providers of [null, 5, [{ work: "v" }]]) {
    const store = read(providers);
    expect([store.get("0", "work"), store.any()], JSON.stringify(providers)).toEqual([undefined, false]);
  }
  const store = read({ a: null, b: ["v"], c: 5, d: { work: "v", count: 7, blank: "  " }, e: {} });
  expect([store.get("a", "work"), store.get("b", "0"), store.get("d", "work"), store.get("d", "count"), store.get("d", "blank"), store.has("d", "blank")])
    .toEqual([undefined, undefined, "v", undefined, undefined, false]);
  expect(read({ e: {} }).any()).toBe(false);
  expect(read({ e: { one: "v" } }).any()).toBe(true);
  rmSync(dir, { recursive: true, force: true });
});

test("removing a provider's last key removes the provider, and removing or renaming a key that isn't there writes nothing", () => {
  const dir = place("remove");
  const store = new SecretStore(secretStorePath(dir));
  store.remove("deepseek", "work");
  store.rename("deepseek", "work", "home");
  expect(store.removeProvider("deepseek")).toBe(0);
  expect(existsSync(store.path)).toBe(false);

  store.set("deepseek", "work", "a");
  store.set("openai", "work", "b");
  store.set("openai", "home", "c");
  const before = readFileSync(store.path, "utf8");
  store.remove("openai", "gone");
  store.rename("openai", "gone", "here");
  expect(readFileSync(store.path, "utf8")).toBe(before);
  store.remove("deepseek", "work");
  expect(JSON.parse(readFileSync(store.path, "utf8"))).toEqual({ version: 1, providers: { openai: { work: "b", home: "c" } } });
  store.rename("openai", "work", "office");
  expect([store.get("openai", "office"), store.get("openai", "work")]).toEqual(["b", undefined]);
  expect(store.removeProvider("openai")).toBe(2);
  expect(JSON.parse(readFileSync(store.path, "utf8"))).toEqual({ version: 1, providers: {} });
  rmSync(dir, { recursive: true, force: true });
});

test("a save that can't finish leaves no temporary file behind and says why, and a key that can't be written leaves the file as it was", () => {
  const dir = place("failed");
  const store = new SecretStore(secretStorePath(dir));
  store.set("deepseek", "work", "a");
  utimesSync(store.path, 1000, 1000);
  expect(store.get("deepseek", "work")).toBe("a");
  rmSync(store.path);
  mkdirSync(store.path);
  utimesSync(store.path, 1000, 1000);
  expect(() => store.set("deepseek", "home", "b")).toThrow();
  expect(readdirSync(dir)).toEqual(["provider_secrets.json"]);

  const other = place("unwritable");
  const fresh = new SecretStore(secretStorePath(other));
  expect(() => fresh.set("deepseek", "work", 1n as unknown as string)).toThrow(TypeError);
  expect(readdirSync(other)).toEqual([]);
  rmSync(dir, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
});

test("every use of a data folder shares one store", () => {
  const dir = place("shared");
  expect(secretStoreFor(dir)).toBe(secretStoreFor(dir));
  expect(secretStoreFor(dir).path).toBe(join(dir, "provider_secrets.json"));
});
