import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { deviceLines, signIn, thisComputer, usedAt } from "../src/cli/access.ts";
import { ROOT } from "../src/cli/commands.ts";
import type { Fetch } from "../src/cli/connection.ts";
import { clientConfigPath, DEFAULT_ADDR, saveClientDefaultIfUnset } from "../src/cli/address.ts";
import { signInsPath } from "../src/cli/sign_ins.ts";
import { subcommand } from "../src/cli/spec.ts";
import type { WebDeviceList } from "../src/protocol/web.ts";
import { required } from "../src/util/required.ts";
import { captured, cliDaemon, cliHome, shore, signInFile, type CliDaemon } from "./support/cli.ts";
import { rejectionOf } from "./support/outcome.ts";

const PLAIN = { coloured: false, decorated: false, width: 80 };
const CHOOSE = (origin: string): string => `${origin} has no password yet. Set an initial password for all browsers and CLIs:\n`;

function signedInSaying(origin: string, env: Record<string, string>): string {
  return `Signed in to ${origin}; credentials saved to ${signInsPath(env)}\nSaved ${origin} as default_address in ${clientConfigPath(env)}\n`;
}

function kept(env: Record<string, string>): string | undefined {
  const path = signInsPath(env);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

describe("signing in to a daemon with no password yet", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon({ signedIn: false });
  });
  afterAll(async () => {
    await daemon.stop();
  });

  test("on a terminal the first password is typed twice and must match, or nothing changes", async () => {
    const home = cliHome();
    const differ = await shore(["sign-in", daemon.origin, "--name", "desk"], home, { inTerminal: true, secrets: ["first pass", "first pasz"] });
    expect(differ).toEqual({ code: 1, stdout: "", stderr: `${CHOOSE(daemon.origin)}New password (input hidden): Confirm password: error: passwords do not match; no changes made\n` });
    const cancelled = captured(home, { inTerminal: true });
    cancelled.readSecret = () => Promise.reject(new Error("cancelled; no changes made"));
    const { runCli } = await import("../src/cli/main.ts");
    expect(await runCli(["sign-in", daemon.origin], cancelled)).toBe(1);
    expect(cancelled.stderr).toBe(`${CHOOSE(daemon.origin)}error: cancelled; no changes made\n`);
    expect(kept(home)).toBeUndefined();
    const state = await (await fetch(`${daemon.origin}/api/sign-in`)).json() as { password_set: boolean };
    expect(state.password_set).toBe(false);
  });

  test("piped in, it is chosen first and then signed in with, the line ending dropped", async () => {
    const home = cliHome();
    const given = daemon.origin.replace("http://", "");
    const signed = await shore(["sign-in", `${given}/`, "--name", "desk", "--stdin"], home, { input: "first pass word\r\n" });
    expect(signed).toEqual({ code: 0, stdout: signedInSaying(daemon.origin, home), stderr: CHOOSE(daemon.origin) });
    expect(kept(home)).toMatch(new RegExp(`^"${daemon.origin}" = "[^"]+"\\n$`));
    const listed = await shore(["--addr", daemon.origin, "devices"], home);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(/^── devices ─+\n {2}\* \S+ {2}desk · CLI · last used \d{4}-\d\d-\d\d \d\d:\d\d {2}current\n$/);
  });
});

describe("signing in to a daemon with a password", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon();
  });
  afterAll(async () => {
    await daemon.stop();
  });

  test("on a terminal the password is asked for once, and the CLI goes by this computer's name unless named", async () => {
    const home = cliHome();
    const signed = await shore(["sign-in", daemon.origin], home, { inTerminal: true, secrets: ["test password"] });
    expect(signed).toEqual({ code: 0, stdout: signedInSaying(daemon.origin, home), stderr: "Password (input hidden): " });
    const listed = await shore(["devices", "--json"], { ...home, SHORE_ADDR: daemon.origin });
    const mine = (JSON.parse(listed.stdout) as WebDeviceList).devices.find((device) => device.current);
    expect(mine?.name).toBe(thisComputer());
  });

  test("a refused password says so and keeps nothing", async () => {
    const home = cliHome();
    const refused = await shore(["sign-in", daemon.origin, "--stdin"], home, { input: "wrong password\n" });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/^error: .+\n$/);
    expect(refused.stderr).not.toContain("HTTP");
    expect(kept(home)).toBeUndefined();
  });

  test("without a terminal or stdin the password has nowhere to come from", async () => {
    const home = cliHome();
    expect(await shore(["sign-in", daemon.origin], home)).toEqual({ code: 1, stdout: "", stderr: "error: no interactive terminal available for password prompt; pass it via --stdin\n" });
  });

  test("a sign-in for one address is kept beside those for others", async () => {
    const home = cliHome();
    signInFile(home, "https://shore.example", "other");
    expect((await shore(["sign-in", daemon.origin, "--stdin"], home, { input: "test password" })).code).toBe(0);
    expect(kept(home)).toMatch(new RegExp(`^"${daemon.origin}" = "[^"]+"\\n"https://shore.example" = "other"\\n$`));
  });
});

describe("devices", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon();
  });
  afterAll(async () => {
    await daemon.stop();
  });

  test("the list shows who is signed in, and as JSON is the list the daemon sent", async () => {
    const listed = await shore(["devices"], daemon.env);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(/^── devices ─+\n(?: {2}[* ] \S+ {2}.+ · (?:CLI|browser) · .+\n)+$/);
    expect(listed.stdout).toMatch(/ {2}\* \S+ +Test CLI · CLI · last used [\d -:]+ {2}current\n/);
    const raw = await shore(["devices", "--json"], daemon.env);
    const list = JSON.parse(raw.stdout) as WebDeviceList;
    expect(raw.stdout).toBe(`${JSON.stringify(list, null, 2)}\n`);
    expect(deviceLines(PLAIN, list)).toBe(listed.stdout);
  });

  test("a device is signed out by its id, and can't be used after", async () => {
    const other = cliHome();
    expect((await shore(["sign-in", daemon.origin, "--name", "spare", "--stdin"], other, { input: "test password" })).code).toBe(0);
    const list = JSON.parse((await shore(["devices", "--json"], daemon.env)).stdout) as WebDeviceList;
    const spare = required(list.devices.find((device) => device.name === "spare"));
    expect(await shore(["devices", "sign-out", spare.id], daemon.env)).toEqual({ code: 0, stdout: `Signed out ${spare.id}\n`, stderr: "" });
    const refused = await shore(["--addr", daemon.origin, "devices"], other);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe(`error: this credential isn’t signed in to this daemon; run \`shore sign-in ${daemon.origin}\`\n`);
    expect(await shore(["devices", "sign-out", "nobody"], daemon.env)).toEqual({ code: 1, stdout: "", stderr: "error: no device has that id\n" });
  });

  test("a sign-in link names the address a browser opens", async () => {
    const here = await shore(["devices", "link"], daemon.env);
    expect(here.stdout).toMatch(new RegExp(`^${daemon.origin}/#login=\\S+\\nOpen this one-time link in a browser within 5 minutes to sign in without a password\\.\\n$`));
    const there = await shore(["devices", "link", "--address", "phone.example:7340"], daemon.env);
    expect(there.stdout).toStartWith("http://phone.example:7340/#login=");
    const raw = await shore(["devices", "--json", "link", "--address", "https://shore.example/x"], daemon.env);
    const printed = JSON.parse(raw.stdout) as { link: string; code: string; expires_at: number };
    expect(Object.keys(printed)).toEqual(["link", "code", "expires_at"]);
    expect(printed.link).toBe(`https://shore.example/#login=${printed.code}`);
    expect(printed.expires_at).toBeGreaterThan(Date.now());
  });

  test("a CLI that isn't signed in is told how, and sends nothing", async () => {
    const home = { ...cliHome(), SHORE_ADDR: daemon.origin };
    expect(await shore(["devices"], home)).toEqual({ code: 1, stdout: "", stderr: `error: not signed in to ${daemon.origin}; run \`shore sign-in ${daemon.origin}\`\n` });
  });
});

describe("a sign-in that goes wrong", () => {
  const signInCommand = required(subcommand(ROOT, "sign-in"));

  function invocation(env: Record<string, string>): Parameters<typeof signIn>[0] & { terminal: ReturnType<typeof captured> } {
    return {
      path: [ROOT, signInCommand],
      values: new Map<string, string | true>([["address", "desk"], ["stdin", true]]),
      terminal: captured(env, { input: "hunter22" }),
      leading: { character: undefined, thread: undefined, threadFromEnv: false, addr: undefined },
    };
  }

  function door(state: Response, password: Response, signed: Response): { fetcher: Fetch; asked: string[] } {
    const asked: string[] = [];
    const fetcher: Fetch = async (url, init) => {
      const path = new URL(url).pathname;
      asked.push(`${init.method ?? "GET"} ${path}`);
      if (path === "/api/password") return password;
      return init.method === "POST" ? signed : state;
    };
    return { fetcher, asked };
  }

  const open = (): Response => Response.json({ password_set: true });

  test("an answer that can't be read says so and keeps nothing", async () => {
    for (const [state, signed, said] of [
      [new Response("\"not a problem\"", { status: 500 }), Response.json({ token: "t" }), "daemon returned HTTP 500 Internal Server Error"],
      [new Response("null", { status: 500 }), Response.json({ token: "t" }), "daemon returned HTTP 500 Internal Server Error"],
      [new Response("<html>", { status: 502 }), Response.json({ token: "t" }), "daemon returned HTTP 502 Bad Gateway"],
      [Response.json({ message: 7 }, { status: 403 }), Response.json({ token: "t" }), "daemon returned HTTP 403 Forbidden"],
      [Response.json({ set: true }), Response.json({ token: "t" }), "protocol error: invalid sign-in state response from daemon"],
      [new Response("<html>"), Response.json({ token: "t" }), "protocol error: invalid sign-in state response from daemon"],
      [open(), Response.json({}), "protocol error: invalid sign-in response from daemon"],
      [open(), Response.json({ code: "unauthorized", message: "That password isn’t right" }, { status: 401 }), "That password isn’t right"],
    ] as const) {
      const home = cliHome();
      const { fetcher } = door(state, new Response(null, { status: 204 }), signed);
      expect((await rejectionOf(signIn(invocation(home), fetcher)) as Error).message).toBe(said);
      expect(kept(home)).toBeUndefined();
    }
  });

  test("on a terminal a first password typed the same twice is chosen, then signed in with", async () => {
    const home = cliHome();
    const bodies: unknown[] = [];
    const { fetcher, asked } = door(Response.json({ password_set: false }), new Response(null, { status: 204 }), Response.json({ token: "t" }));
    const recording: Fetch = async (url, init) => {
      bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
      return await fetcher(url, init);
    };
    const run = { ...invocation(home), values: new Map([["address", "desk"]]), terminal: captured(home, { inTerminal: true, secrets: ["same pass", "same pass"] }) };
    await signIn(run, recording);
    expect(asked).toEqual(["GET /api/sign-in", "POST /api/password", "POST /api/sign-in"]);
    expect(bodies).toEqual([undefined, { password: "same pass" }, { name: thisComputer(), password: "same pass" }]);
    expect(run.terminal.stderr).toBe(`${CHOOSE("http://desk:7340")}New password (input hidden): Confirm password: `);
    expect(kept(home)).toBe("\"http://desk:7340\" = \"t\"\n");
  });

  test("a password the daemon won't take as its first is refused before signing in", async () => {
    const home = cliHome();
    const { fetcher, asked } = door(Response.json({ password_set: false }), Response.json({ code: "invalid_request", message: "Choose a password of at least 8 characters" }, { status: 400 }), Response.json({ token: "t" }));
    expect((await rejectionOf(signIn(invocation(home), fetcher)) as Error).message).toBe("Choose a password of at least 8 characters");
    expect(asked.slice(0, 2)).toEqual(["GET /api/sign-in", "POST /api/password"]);
    expect(kept(home)).toBeUndefined();
  });

  test("a sign-in nobody answers says where it looked", async () => {
    const refused = await shore(["sign-in", "127.0.0.1:1", "--stdin"], cliHome(), { input: "x" });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toStartWith("error: connection failed: could not connect to http://127.0.0.1:1 (");
    expect(refused.stderr).toEndWith("The default daemon port is 7340: try http://127.0.0.1:7340, or verify that the daemon is running\n");
  });
});

describe("describing devices", () => {
  test("a device's last use is shown in local time, or that it hasn't been used", () => {
    expect(usedAt(1_700_000_000_000)).toBe("last used 2023-11-14 22:13");
    expect(usedAt(Date.UTC(2024, 0, 2, 3, 4))).toBe("last used 2024-01-02 03:04");
    expect([usedAt(undefined), usedAt(0), usedAt(-5)]).toEqual(["never used", "never used", "never used"]);
    expect(usedAt(1)).toBe("last used 1970-01-01 00:00");
    expect(usedAt(9e15)).toBe("invalid timestamp");
  });

  test("each device is a line with its id, name, kind and last use, and which one this is", () => {
    expect(deviceLines(PLAIN, {
      devices: [
        { id: "b1", kind: "browser", name: "Firefox on Linux", created_at: 0, last_used_at: 0, current: false },
        { id: "c1", kind: "cli", name: "desk", created_at: 0, last_used_at: 1_700_000_000_000, current: true },
        { id: "k1", kind: "automation", name: "Phone", created_at: 0, operations: ["presence", "status"], current: false },
        { id: "k2", kind: "automation", name: "Bare", created_at: 0, current: false },
      ],
    })).toBe([
      `── devices ${"─".repeat(69)}`,
      "    b1  Firefox on Linux · browser · never used",
      `  * c1  desk · CLI · ${usedAt(1_700_000_000_000)}  current`,
      "    k1  Phone · automation key (presence, status) · never used",
      "    k2  Bare · automation key · never used",
      "",
    ].join("\n"));
    expect(deviceLines(PLAIN, { devices: [] })).toBe(`── devices ${"─".repeat(69)}\n  (no signed-in devices)\n`);
  });

  test("this computer's name is its host name, or the command line when it has none", () => {
    expect(thisComputer()).toBe(hostname().trim() === "" ? "CLI" : hostname().trim());
    expect([thisComputer(" desk \n"), thisComputer("  "), thisComputer("")]).toEqual(["desk", "CLI", "CLI"]);
  });
});

test("the first daemon signed in to becomes the default, unless there is one or it is the usual address", () => {
  const env = cliHome();
  const path = clientConfigPath(env);
  expect([saveClientDefaultIfUnset(env, DEFAULT_ADDR), existsSync(path)]).toEqual([false, false]);
  expect([saveClientDefaultIfUnset(env, "http://desk:7340"), readFileSync(path, "utf8")]).toEqual([true, 'default_address = "http://desk:7340"\n']);
  expect([saveClientDefaultIfUnset(env, "http://den:7340"), readFileSync(path, "utf8")]).toEqual([false, 'default_address = "http://desk:7340"\n']);
  const blocked = cliHome();
  writeFileSync(join(required(blocked["HOME"]), "config"), "a file where the folder should be");
  expect(saveClientDefaultIfUnset(blocked, "http://desk:7340"), "signing in works all the same").toBe(false);
});
