import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../src/cli/commands.ts";
import type { Fetch } from "../src/cli/connection.ts";
import { connect } from "../src/cli/session.ts";
import { saveSignIn, signInsPath } from "../src/cli/sign_ins.ts";
import type { CommandSpec, Leading } from "../src/cli/spec.ts";
import { Reported } from "../src/cli/terminal.ts";
import { required } from "../src/util/required.ts";
import { captured, cliHome } from "./support/cli.ts";
import { rejectionOf } from "./support/outcome.ts";

const THREADS = new Set(["home", "porch"]);

interface Daemon {
  readonly fetcher: Fetch;
  readonly hellos: string[];
}

type Serving = string | null | ((asked: string | null) => string | null);

function standIn(served: Serving = "ada"): Daemon {
  const hellos: string[] = [];
  const fetcher: Fetch = async (url) => {
    const query = new URL(url).searchParams;
    const thread = query.get("thread");
    hellos.push(`${query.get("character") ?? "-"}/${thread ?? "-"}`);
    const serving = typeof served === "function" ? served(query.get("character")) : served;
    const selected = serving === null ? null : thread !== null && THREADS.has(thread) ? thread : "home";
    return Response.json({ server_name: "shore", server_version: "1.0.0", characters: [], selected_character: serving, selected_thread: selected });
  };
  return { fetcher, hellos };
}

const adaAndBo = (usedLast: string | null): Serving => (asked) => asked === null ? usedLast : ["ada", "bo"].includes(asked) ? asked : null;

function home(saved: { character?: string; thread?: string } = {}): Record<string, string> {
  const env = cliHome();
  saveSignIn(signInsPath(env), "http://desk:7340", "tok");
  const data = required(env["SHORE_DATA_DIR"]);
  mkdirSync(join(data, "active_thread"), { recursive: true });
  if (saved.character !== undefined) writeFileSync(join(data, "active_character"), saved.character);
  if (saved.thread !== undefined) writeFileSync(join(data, "active_thread", saved.character ?? "ada"), saved.thread);
  return env;
}

function savedThread(env: Record<string, string>, character = "ada"): string {
  return readFileSync(join(required(env["SHORE_DATA_DIR"]), "active_thread", character), "utf8");
}

const READS: CommandSpec = { name: "log", about: "", readsThread: true };
const WRITES: CommandSpec = { name: "thread", about: "" };

function invoked(env: Record<string, string>, leading: Partial<Leading>, command: CommandSpec = READS): Parameters<typeof connect>[0] & { terminal: ReturnType<typeof captured> } {
  return {
    path: [ROOT, command],
    values: new Map(),
    terminal: captured(env),
    leading: { character: undefined, thread: undefined, threadFromEnv: false, addr: "desk", ...leading },
  };
}

describe("connecting for a command", () => {
  test("the character and thread asked for are the ones the daemon serves, so nothing is said or saved", async () => {
    const env = home();
    const daemon = standIn();
    const run = invoked(env, { character: "ada", thread: "porch" });
    const session = await connect(run, daemon.fetcher);
    expect([session.character, session.connection.character, session.connection.thread, session.hello.selected_thread]).toEqual(["ada", "ada", "porch", "porch"]);
    expect(daemon.hellos).toEqual(["ada/porch"]);
    expect(run.terminal.stderr).toBe("");
    expect(() => savedThread(env)).toThrow();
  });

  test("without a character or thread on the line the saved ones are asked for", async () => {
    const env = home({ character: "bo", thread: "porch" });
    const daemon = standIn("bo");
    const session = await connect(invoked(env, {}), daemon.fetcher);
    expect(session.character).toBe("bo");
    expect(daemon.hellos).toEqual(["bo/porch"]);
  });

  test("the character shown is the one the daemon serves, else the one named, else Assistant", async () => {
    const plain = invoked(home(), {});
    expect((await connect(plain, standIn().fetcher)).character).toBe("ada");
    expect(plain.terminal.stderr).toBe("");
    expect((await connect(invoked(home(), { character: "cy" }, WRITES), standIn(null).fetcher)).character).toBe("cy");
    expect((await connect(invoked(home(), {}), standIn(null).fetcher)).character).toBe("Assistant");
    expect((await connect(invoked(home(), {}), standIn("").fetcher)).character).toBe("Assistant");
  });

  test("a character named on the line that isn't there is refused by a command that reads a thread, and any other command goes on naming it to the daemon", async () => {
    for (const serving of [adaAndBo("ada"), adaAndBo(null), "ada"]) {
      const daemon = standIn(serving);
      expect((await rejectionOf(connect(invoked(home(), { character: "zed" }), daemon.fetcher)) as Error).message).toBe("character \"zed\" not found; run `shore character` to list available characters");
      const run = invoked(home(), { character: "zed", thread: "porch" }, WRITES);
      const session = await connect(run, daemon.fetcher);
      expect([session.character, session.connection.character, run.terminal.stderr]).toEqual(["zed", "zed", ""]);
      expect(daemon.hellos).toEqual(["zed/-", "zed/porch"]);
    }
    expect((await connect(invoked(home({ character: "bo" }), { character: "" }), standIn(adaAndBo("ada")).fetcher)).character).toBe("ada");
  });

  test("a saved character that is gone counts as none, and the one the command goes to instead is named", async () => {
    const env = home({ character: "zed", thread: "attic" });
    const daemon = standIn(adaAndBo("bo"));
    const run = invoked(env, {});
    const session = await connect(run, daemon.fetcher);
    expect(daemon.hellos).toEqual(["zed/attic", "-/-"]);
    expect([session.character, session.connection.character, session.connection.thread]).toEqual(["bo", "bo", "home"]);
    expect(run.terminal.stderr).toBe("character \"zed\" not found; falling back to \"bo\"\n");
    expect(savedThread(env, "zed"), "nothing is saved over it").toBe("attic");
    const elsewhere = invoked(env, { thread: "porch" });
    expect((await connect(elsewhere, standIn(adaAndBo("bo")).fetcher)).connection.thread, "the thread on the line still counts").toBe("porch");

    const undecided = invoked(env, {});
    const left = await connect(undecided, standIn(adaAndBo(null)).fetcher);
    expect([left.character, left.connection.character, undecided.terminal.stderr], "the daemon then says that one has to be chosen").toEqual(["Assistant", undefined, ""]);
  });

  test("a stale saved thread falls back to the one served, says so and saves it", async () => {
    const env = home({ thread: "gone" });
    const daemon = standIn();
    const run = invoked(env, { character: "ada" });
    const session = await connect(run, daemon.fetcher);
    expect(daemon.hellos).toEqual(["ada/gone"]);
    expect(session.connection.thread).toBe("home");
    expect(run.terminal.stderr).toBe("thread \"gone\" not found for ada; falling back to \"home\"\n");
    expect(savedThread(env)).toBe("home");
  });

  test("a stale thread from the environment tries the saved one next, and falls back from that too", async () => {
    const env = home({ thread: "work" });
    const daemon = standIn();
    const run = invoked(env, { character: "ada", thread: "eval", threadFromEnv: true });
    await connect(run, daemon.fetcher);
    expect(daemon.hellos).toEqual(["ada/eval", "ada/work"]);
    expect(run.terminal.stderr).toBe("thread \"eval\" not found for ada; falling back to \"home\"\n");
    expect(savedThread(env)).toBe("home");
  });

  test("a stale thread from the environment uses the saved one when that still exists", async () => {
    const env = home({ thread: "porch" });
    const daemon = standIn();
    const run = invoked(env, { character: "ada", thread: "eval", threadFromEnv: true });
    const session = await connect(run, daemon.fetcher);
    expect(daemon.hellos).toEqual(["ada/eval", "ada/porch"]);
    expect(session.connection.thread).toBe("porch");
    expect(run.terminal.stderr).toBe("thread \"eval\" not found for ada; falling back to \"porch\"\n");
  });

  test("a saved thread tried after a stale one from the environment, answered with no thread, changes nothing", async () => {
    const env = home({ thread: "work" });
    const hellos: string[] = [];
    const fetcher: Fetch = async (url) => {
      const thread = new URL(url).searchParams.get("thread") ?? "-";
      hellos.push(thread);
      return Response.json({ server_name: "shore", server_version: "1.0.0", characters: [], selected_character: "ada", ...(thread === "eval" ? { selected_thread: "home" } : {}) });
    };
    const run = invoked(env, { character: "ada", thread: "eval", threadFromEnv: true });
    await connect(run, fetcher);
    expect(hellos).toEqual(["eval", "work"]);
    expect(run.terminal.stderr).toBe("");
    expect(savedThread(env)).toBe("work");
  });

  test("the saved thread isn't asked for again when it is the one already asked for or already served", async () => {
    for (const saved of ["eval", "home"]) {
      const daemon = standIn();
      await connect(invoked(home({ thread: saved }), { character: "ada", thread: "eval", threadFromEnv: true }), daemon.fetcher);
      expect(daemon.hellos).toEqual(["ada/eval"]);
    }
    const daemon = standIn();
    await connect(invoked(home(), { character: "ada", thread: "eval", threadFromEnv: true }), daemon.fetcher);
    expect(daemon.hellos).toEqual(["ada/eval"]);
  });

  test("a missing thread named with --thread is refused for a command that reads it, even when it matches the environment", async () => {
    const env = home({ thread: "work" });
    const daemon = standIn();
    const run = invoked(env, { character: "ada", thread: "eval" });
    const refused = await connect(run, daemon.fetcher).then(() => undefined, (error: unknown) => error);
    expect(refused).toBeInstanceOf(Reported);
    expect((refused as Error).message).toBe("thread \"eval\" not found for ada");
    expect(daemon.hellos).toEqual(["ada/eval"]);
    expect(savedThread(env)).toBe("work");
    expect(run.terminal.stderr).toBe([
      "error: thread \"eval\" not found for ada",
      "",
      "  requested via --thread",
      "  daemon default: \"home\"",
      "",
      "  shore thread             list available threads",
      "  shore thread new eval   create thread",
      "  shore thread use eval   set as active thread",
      "",
    ].join("\n"));
  });

  test("a missing thread named with --thread is left alone for a command that doesn't read it", async () => {
    const env = home({ thread: "work" });
    const run = invoked(env, { character: "ada", thread: "eval" }, WRITES);
    const session = await connect(run, standIn().fetcher);
    expect(session.connection.thread).toBe("home");
    expect(run.terminal.stderr).toBe("");
    expect(savedThread(env)).toBe("work");
  });

  test("a thread that can't be saved is said, and the command still goes ahead", async () => {
    const env = home({ thread: "gone" });
    const folder = join(required(env["SHORE_DATA_DIR"]), "active_thread", "ada");
    const run = invoked({ ...env, SHORE_DATA_DIR: join(folder, "inside") }, { character: "ada", thread: "gone", threadFromEnv: true });
    writeFileSync(folder, "gone");
    const session = await connect(run, standIn().fetcher);
    expect(session.connection.thread).toBe("home");
    expect(run.terminal.stderr).toStartWith("thread \"gone\" not found for ada; falling back to \"home\"\nfailed to save active thread \"home\": Error: ");
  });

  test("a daemon that serves no thread leaves the thread as asked", async () => {
    const run = invoked(home({ thread: "gone" }), { character: "ada" });
    const nothing: Fetch = async () => Response.json({ server_name: "shore", server_version: "1.0.0", characters: [], selected_character: "ada" });
    await connect(run, nothing);
    expect(run.terminal.stderr).toBe("");
  });

  test("the address on the line is the one connected to", async () => {
    const env = home();
    const reached: string[] = [];
    const fetcher: Fetch = async (url) => {
      reached.push(new URL(url).origin);
      return Response.json({ server_name: "shore", server_version: "1.0.0", characters: [] });
    };
    saveSignIn(signInsPath(env), "http://other:7340", "tok2");
    await connect(invoked(env, { addr: "other" }), fetcher);
    writeFileSync(join(required(env["SHORE_CONFIG_DIR"]), "client.toml"), "default_address = \"http://desk:7340\"\n");
    await connect(invoked(env, { addr: undefined }), fetcher);
    expect(reached).toEqual(["http://other:7340", "http://desk:7340"]);
  });
});
