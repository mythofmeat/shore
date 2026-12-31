import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { baseUrl, chosenAddress, DEFAULT_ADDR, discoverAddress, instancesPath, liveInstances, originOf } from "../src/cli/address.ts";
import { DaemonError } from "../src/cli/failure.ts";
import { credentialFor, saveSignIn, signInsPath, tomlTable } from "../src/cli/sign_ins.ts";
import { readActiveCharacter, readActiveThread, writeActiveThread } from "../src/cli/state.ts";
import { required } from "../src/util/required.ts";
import { captured, cliHome } from "./support/cli.ts";
import { testRunRoot } from "./support/tmp.ts";

const ORIGIN = "https://shore.example";

function thrown(run: () => unknown): DaemonError {
  try {
    run();
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("nothing was thrown");
}

function goneProcess(): number {
  const finished = Bun.spawnSync(["true"]);
  return finished.pid;
}

describe("addresses", () => {
  test("an address without a scheme means http, and without a port means the daemon's web port", () => {
    expect(baseUrl(" desk:7340/ ")).toBe("http://desk:7340");
    expect(baseUrl("https://shore.example/")).toBe("https://shore.example");
    expect(baseUrl("http://desk")).toBe("http://desk");
    expect(baseUrl("shore-daemon")).toBe("http://shore-daemon:7340");
    expect(baseUrl("desk:80")).toBe("http://desk:80");
    expect(baseUrl("desk/shore/")).toBe("http://desk:7340/shore");
    expect(baseUrl("[::1]")).toBe("http://[::1]:7340");
    expect(baseUrl("[::1]:9000")).toBe("http://[::1]:9000");
    expect(baseUrl("[::1]/x")).toBe("http://[::1]:7340/x");
  });

  test("an origin drops the path and a scheme's own port, and an unparsable address is kept as given", () => {
    expect(originOf("shore-daemon")).toBe("http://shore-daemon:7340");
    expect(originOf("https://shore.example:443/")).toBe(ORIGIN);
    expect(originOf("desk:7340/shore")).toBe("http://desk:7340");
    expect(originOf("http://[::")).toBe("http://[::");
  });
});

describe("finding the daemon", () => {
  function registry(contents: string): string {
    const home = cliHome();
    const path = instancesPath(home);
    mkdirSync(required(home["SHORE_RUNTIME_DIR"]), { recursive: true });
    writeFileSync(path, contents);
    return path;
  }

  test("the registry lives in the runtime folder", () => {
    expect(instancesPath({ SHORE_RUNTIME_DIR: "/run/x" })).toBe("/run/x/instances.json");
  });

  test("a daemon whose process has gone, or that has no address, isn't counted, and one without a pid is", () => {
    const path = registry(JSON.stringify([
      { id: "gone", addr: "http://127.0.0.1:7341", pid: goneProcess() },
      { id: "impossible", addr: "http://127.0.0.1:7342", pid: 4_294_967_295 },
      { id: "zero", addr: "http://127.0.0.1:7345", pid: 0 },
      { id: "here", addr: "http://127.0.0.1:7343", pid: process.pid },
      { id: "init", addr: "http://127.0.0.1:7346", pid: 1 },
      { addr: "http://127.0.0.1:7344" },
      { id: "quiet", addr: "" },
    ]));
    expect(liveInstances(path)?.map((entry) => entry.addr)).toEqual(["http://127.0.0.1:7343", "http://127.0.0.1:7346", "http://127.0.0.1:7344"]);
  });

  test("a registry says whether it is missing, unreadable, blank or corrupt", () => {
    const home = cliHome();
    expect(liveInstances(join(required(home["HOME"]), "instances.json"))).toBeUndefined();
    const unreadable = thrown(() => liveInstances(required(home["HOME"])));
    expect([unreadable.kind, unreadable.message]).toEqual(["discovery", `discovery error: cannot read instances registry ${required(home["HOME"])}: Error: EISDIR: illegal operation on a directory, read`]);
    expect(liveInstances(registry("  \n"))).toEqual([]);
    const corrupt = registry("[{");
    expect(thrown(() => liveInstances(corrupt)).message).toStartWith(`discovery error: corrupt instances registry ${corrupt}: SyntaxError: `);
    for (const shape of ["{}", "[1]", "[null]", "[{\"id\":\"x\"}]", "[{\"addr\":1}]", "[{\"addr\":\"a\",\"id\":2}]", "[{\"addr\":\"a\",\"pid\":-1}]", "[{\"addr\":\"a\",\"pid\":1.5}]", "[{\"addr\":\"a\",\"pid\":\"1\"}]"]) {
      const path = registry(shape);
      expect(thrown(() => liveInstances(path)).message).toBe(`discovery error: corrupt instances registry ${path}: expected a JSON array of daemon instances`);
    }
  });

  test("with no daemon registered the default address is used, with one its address, and with two it refuses to choose", () => {
    const none = captured(cliHome());
    expect(discoverAddress(none)).toBe(DEFAULT_ADDR);
    expect(none.stderr).toBe("");
    expect(DEFAULT_ADDR).toBe("http://127.0.0.1:7340");
    const home = cliHome();
    mkdirSync(required(home["SHORE_RUNTIME_DIR"]), { recursive: true });
    writeFileSync(instancesPath(home), "[]");
    expect(discoverAddress(captured(home))).toBe(DEFAULT_ADDR);
    writeFileSync(instancesPath(home), JSON.stringify([{ addr: "http://127.0.0.1:7341" }]));
    expect(discoverAddress(captured(home))).toBe("http://127.0.0.1:7341");
    writeFileSync(instancesPath(home), JSON.stringify([{ id: "work", addr: "http://127.0.0.1:7340" }, { addr: "http://127.0.0.1:7341" }]));
    const two = thrown(() => discoverAddress(captured(home)));
    expect([two.kind, two.message]).toEqual(["discovery", "discovery error: 2 daemons running (work at http://127.0.0.1:7340, http://127.0.0.1:7341); specify one with --addr, SHORE_ADDR, or default_address in client.toml"]);
    expect(chosenAddress("http://given", captured(home))).toBe("http://given");
  });

  test("the client's own default wins over the registry, and a client.toml that can't be used is warned about and skipped", () => {
    const home = cliHome();
    const config = required(home["SHORE_CONFIG_DIR"]);
    mkdirSync(required(home["SHORE_RUNTIME_DIR"]), { recursive: true });
    writeFileSync(instancesPath(home), JSON.stringify([{ addr: "http://127.0.0.1:7341" }]));
    mkdirSync(config, { recursive: true });
    const clientToml = join(config, "client.toml");
    writeFileSync(clientToml, "default_address = \"https://shore.example\"\n");
    const terminal = captured(home);
    expect(chosenAddress(undefined, terminal)).toBe(ORIGIN);
    expect(chosenAddress("http://given", terminal), "an address that is given wins over both").toBe("http://given");
    expect(terminal.stderr).toBe("");
    writeFileSync(clientToml, "");
    expect(discoverAddress(terminal)).toBe("http://127.0.0.1:7341");
    for (const [text, why] of [
      ["default_address = \"x\"\nport = 1\n", "unknown field `port`, expected `default_address`"],
      ["default_address = 7\n", "default_address is not a string"],
      ["default_address = \"x", "TOML Parse error: Unterminated string"],
    ] as const) {
      writeFileSync(clientToml, text);
      const warned = captured(home);
      expect(discoverAddress(warned)).toBe("http://127.0.0.1:7341");
      expect(warned.stderr).toBe(`warning: invalid ${clientToml}: ${why}\n`);
    }
    const other = cliHome();
    const folder = join(required(other["SHORE_CONFIG_DIR"]), "client.toml");
    mkdirSync(folder, { recursive: true });
    const unreadable = captured(other);
    expect(discoverAddress(unreadable)).toBe(DEFAULT_ADDR);
    expect(unreadable.stderr).toStartWith(`warning: cannot read ${folder}: Error: EISDIR`);
  });
});

describe("sign-ins", () => {
  test("each address keeps its own sign-in, trimmed, in a file only its owner can read", () => {
    const home = cliHome();
    const path = signInsPath(home);
    expect(path).toBe(join(required(home["SHORE_CONFIG_DIR"]), "sign-ins.toml"));
    saveSignIn(path, ORIGIN, "  shore_signed\n");
    saveSignIn(path, "http://other:7340", "shore_other");
    expect(credentialFor(path, ORIGIN)).toBe("shore_signed");
    expect(credentialFor(path, "http://other:7340")).toBe("shore_other");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toBe("\"http://other:7340\" = \"shore_other\"\n\"https://shore.example\" = \"  shore_signed\\n\"\n");
    expect(readdirSync(required(home["SHORE_CONFIG_DIR"]))).toEqual(["sign-ins.toml"]);
  });

  test("without a sign-in for the address the error says how to sign in, and a blank or unreadable one counts as none", () => {
    const home = cliHome();
    const path = signInsPath(home);
    const missing = thrown(() => credentialFor(path, ORIGIN));
    expect([missing.kind, missing.message]).toEqual(["unauthorized", "not signed in to https://shore.example; run `shore sign-in https://shore.example`"]);
    saveSignIn(path, ORIGIN, "   ");
    expect(() => credentialFor(path, ORIGIN)).toThrow("not signed in");
    writeFileSync(path, "not = [toml");
    expect(() => credentialFor(path, ORIGIN)).toThrow("not signed in");
    writeFileSync(path, `"${ORIGIN}" = "t"\nother = 1\n`);
    expect(() => credentialFor(path, ORIGIN)).toThrow("not signed in");
    saveSignIn(path, "http://b", "fresh");
    expect(readFileSync(path, "utf8")).toBe("\"http://b\" = \"fresh\"\n");
  });

  test("the file is written as TOML that reads back the same, whatever the addresses and tokens hold", () => {
    const entries = new Map([["plain_key-1", "a\"b\\c"], ["with space", "\b\t\n\f\r\u0001\u007F é"], ["", "empty key"]]);
    const text = tomlTable(entries);
    expect(text.split("\n")).toEqual([
      "\"\" = \"empty key\"",
      "plain_key-1 = \"a\\\"b\\\\c\"",
      "\"with space\" = \"\\b\\t\\n\\f\\r\\u0001\\u007F é\"",
      "",
    ]);
    expect(new Map(Object.entries(Bun.TOML.parse(text)))).toEqual(entries);
  });

  test("a sign-in that can't be saved leaves nothing half-written behind", () => {
    const home = cliHome();
    const config = required(home["SHORE_CONFIG_DIR"]);
    mkdirSync(join(config, "sign-ins.toml"), { recursive: true });
    expect(() => saveSignIn(join(config, "sign-ins.toml"), ORIGIN, "t")).toThrow();
    expect(readdirSync(config)).toEqual(["sign-ins.toml"]);
    const locked = join(testRunRoot(), `locked-${crypto.randomUUID()}`);
    mkdirSync(locked, { mode: 0o555 });
    try {
      expect(() => saveSignIn(join(locked, "sign-ins.toml"), ORIGIN, "t")).toThrow(expect.objectContaining({ code: "EACCES" }));
    } finally {
      chmodSync(locked, 0o755);
    }
    expect(readdirSync(locked)).toEqual([]);
  });
});

describe("the active character and thread", () => {
  test("are read trimmed from the data folder, a missing or empty file being none", () => {
    const home = cliHome();
    const data = required(home["SHORE_DATA_DIR"]);
    expect(readActiveCharacter(home)).toBeUndefined();
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "active_character"), "  carol  \n");
    expect(readActiveCharacter(home)).toBe("carol");
    writeFileSync(join(data, "active_character"), "\n");
    expect(readActiveCharacter(home)).toBeUndefined();
    expect(readActiveThread(home, "carol")).toBeUndefined();
    writeActiveThread(home, "carol", "garden");
    expect(readFileSync(join(data, "active_thread", "carol"), "utf8")).toBe("garden");
    expect(readActiveThread(home, "carol")).toBe("garden");
    writeActiveThread(home, "carol", "porch");
    expect(readActiveThread(home, "carol")).toBe("porch");
  });

  test("a character name that could escape the folder names no thread file", () => {
    const home = cliHome();
    for (const name of ["", ".", "..", "a/b", "a\\b"]) {
      writeActiveThread(home, name, "x");
      expect(readActiveThread(home, name)).toBeUndefined();
    }
    expect(readdirSync(required(home["HOME"]))).toEqual([]);
    writeActiveThread(home, "..a", "x");
    expect(readActiveThread(home, "..a")).toBe("x");
  });
});
