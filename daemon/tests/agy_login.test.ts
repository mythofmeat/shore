import { expect, jest, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AcpCommand } from "../src/llm/acp/types.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { AgyConnection, AgyUnavailable, type AgyConnectionDeps } from "../src/llm/providers/agy_connection.ts";
import { AGY_LOGIN_FINISH_WITHIN_MS, agyLogin } from "../src/llm/providers/agy_login.ts";
import { agyLoginCommand, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { fakeAcp } from "../src/testing/fake_acp_agent.ts";
import { required } from "../src/util/required.ts";
import { agyOnPath, fakeLogin, noAgyRuns, type FakeLogin } from "./support/agy.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const LINK = "https://accounts.google.com/o/oauth2/auth?client_id=shore-test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
const ASKED = ["Open this link in a browser to log in with Google:", "", `  ${LINK}  `, "", "Then paste the authorization code, or the full URL of the page you land on, and press Enter:"];

function asking(): FakeLogin {
  const fake = fakeLogin();
  fake.say(...ASKED);
  return fake;
}

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

async function asked(fake: FakeLogin, linkWithinMs = 1000, finishWithinMs?: number) {
  const login = await agyLogin(fake.wire, linkWithinMs, finishWithinMs);
  await turn();
  return login;
}

async function messageOf(promise: Promise<unknown>): Promise<string> {
  return ((await rejectionOf(promise)) as Error).message;
}

test("the sign-in link is the first line agy prints that is a web address and nothing else, and agy is left waiting for the code however long that takes", async () => {
  const fake = fakeLogin();
  jest.useFakeTimers();
  try {
    fake.say("See https://antigravity.google/docs for help", "http://insecure.example/x", ...ASKED, "https://later.example/");
    const login = await agyLogin(fake.wire, 30_000);
    expect(login.url).toBe(LINK);
    jest.advanceTimersByTime(120_000);
    expect([fake.wrote, fake.kills]).toStrictEqual([[], 0]);
    login.close();
    expect(fake.kills).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

test("an agy that ends without printing a link fails the sign-in with what it complained of, or the last thing it said, or its exit code", async () => {
  const said = fakeLogin();
  said.say("Usage: agy acp [flags]", "", "unknown flag: --login", " ");
  said.exit(2);
  expect(await messageOf(agyLogin(said.wire, 1000))).toBe("`agy acp --login` gave no sign-in link: unknown flag: --login");
  const complained = fakeLogin();
  complained.say("Starting…");
  complained.exit(127, "first complaint\n  agy: cannot open display  \n\n");
  expect(await messageOf(agyLogin(complained.wire, 1000))).toBe("`agy acp --login` gave no sign-in link: agy: cannot open display");
  const quiet = fakeLogin();
  quiet.exit(3);
  expect(await messageOf(agyLogin(quiet.wire, 1000))).toBe("`agy acp --login` gave no sign-in link: exit code 3");
  expect([said.kills, complained.kills, quiet.kills]).toStrictEqual([0, 0, 0]);
});

test("an agy that prints no link in time is stopped, and the sign-in fails saying so", async () => {
  const fake = fakeLogin();
  fake.say("Starting…");
  expect(await messageOf(agyLogin(fake.wire, 20))).toBe("`agy acp --login` printed no sign-in link within 0.02 seconds, so Shore stopped it");
  expect(fake.kills).toBe(1);
});

test("the pasted code is written to agy as one line, and the sign-in is done when agy ends with no error, however long ago that was", async () => {
  const fake = asking();
  jest.useFakeTimers();
  try {
    const login = await agyLogin(fake.wire, 1000);
    const done = login.submit("4/0AbCd-code");
    expect(fake.wrote).toStrictEqual(["4/0AbCd-code"]);
    fake.say("Logged in.");
    fake.exit(0);
    expect(await done).toBeUndefined();
    jest.advanceTimersByTime(AGY_LOGIN_FINISH_WITHIN_MS * 2);
    expect(fake.kills).toBe(0);
    expect(AGY_LOGIN_FINISH_WITHIN_MS).toBe(60_000);
  } finally {
    jest.useRealTimers();
  }
});

test("an agy that refuses the code fails the sign-in with what it complained of, or the last thing it said after the code, or its exit code", async () => {
  const refused = asking();
  const first = (await asked(refused)).submit("wrong");
  refused.say("Exchanging the code…", "login failed: invalid_grant", "");
  refused.exit(1);
  expect(await messageOf(first)).toBe("login failed: invalid_grant");
  const complained = asking();
  const second = (await asked(complained)).submit("wrong");
  complained.say("Exchanging the code…");
  complained.exit(1, "Error: network unreachable\n");
  expect(await messageOf(second)).toBe("Error: network unreachable");
  const quiet = asking();
  const third = (await asked(quiet)).submit("wrong");
  quiet.exit(4);
  expect(await messageOf(third)).toBe("exit code 4");
  expect([refused.kills, complained.kills, quiet.kills]).toStrictEqual([0, 0, 0]);
});

test("an agy that does not finish with the code in time is stopped, and the sign-in fails saying so", async () => {
  const fake = asking();
  const login = await asked(fake, 1000, 20);
  expect(await messageOf(login.submit("code"))).toBe("agy did not finish signing in within 0.02 seconds, so Shore stopped it");
  expect(fake.kills).toBe(1);
});

let folders = 0;

function connected(login: FakeLogin | Error | FakeLogin[], limits: Pick<AgyConnectionDeps, "answerWithinMs" | "signInWithinMs" | "ambient" | "env"> = {}) {
  folders += 1;
  const root = testTmp(`agy-login-${String(folders)}`);
  const paths = agyPaths(root);
  const agent = fakeAcp({});
  const started: unknown[] = [];
  const connection = new AgyConnection({
    agy: agyOnPath,
    run: noAgyRuns, root: () => root, env: () => ({ PATH: "/usr/bin", HOME: "/home/ada" }), ...limits,
    start: (spec: AcpCommand) => {
      if (!spec.command.includes("--login")) return agent.start(spec);
      started.push([spec, existsSync(paths.profile), existsSync(paths.cwd)]);
      if (login instanceof Error) throw login;
      return required(Array.isArray(login) ? login.shift() : login).wire;
    },
  });
  return { connection, agent, started, paths };
}

test("Shore starts agy's terminal sign-in on its own profile, in the environment agy runs in, with the profile and working folders in place", async () => {
  const fake = asking();
  const { connection, started, paths } = connected([fake, asking()]);
  const login = await connection.login();
  expect(login.url).toBe(LINK);
  expect(started).toStrictEqual([[{ command: ["agy", "acp", "--login", "--gemini-dir", paths.profile], cwd: paths.cwd, env: { PATH: "/usr/bin", HOME: "/home/ada" } }, true, true]]);
  expect(agyLoginCommand("/opt/agy/bin/agy", agyPaths("/c/agy"))).toStrictEqual(["/opt/agy/bin/agy", "acp", "--login", "--gemini-dir", "/c/agy/home/.gemini"]);
  login.close();
  expect(fake.kills).toBe(1);
  expect((await connection.login()).url).toBe(LINK);
  expect(started.length).toBe(2);
});

test("a sign-in that agy finishes stops the agy that was running, so the next turn starts one that is signed in, and a refused code leaves it running", async () => {
  const refused = asking();
  const first = connected(refused);
  await first.connection.session({ systemPrompt: "x" });
  const failing = (await first.connection.login()).submit("wrong");
  refused.say("login failed: invalid_grant");
  refused.exit(1);
  expect(await messageOf(failing)).toBe("login failed: invalid_grant");
  expect(first.agent.kills).toBe(0);

  const taken = asking();
  const second = connected(taken);
  await second.connection.session({ systemPrompt: "x" });
  const finishing = (await second.connection.login()).submit("right");
  taken.exit(0);
  await finishing;
  await turn();
  expect([taken.wrote, second.agent.kills]).toStrictEqual([["right"], 1]);
});

test("the connection's own limits apply to the sign-in: how long agy may take to print the link, and to finish with the code", async () => {
  const silent = fakeLogin();
  expect(await messageOf(connected(silent, { answerWithinMs: 20 }).connection.login())).toBe("`agy acp --login` printed no sign-in link within 0.02 seconds, so Shore stopped it");
  const slow = asking();
  const login = await connected(slow, { signInWithinMs: 30 }).connection.login();
  expect(await messageOf(login.submit("code"))).toBe("agy did not finish signing in within 0.03 seconds, so Shore stopped it");
});

test("when the daemon has capabilities to pass on, agy's sign-in is started without them", async () => {
  const tools = testTmp("agy-login-tools");
  mkdirSync(tools, { recursive: true });
  const setpriv = join(tools, "setpriv");
  writeFileSync(setpriv, "#!/bin/sh\n");
  chmodSync(setpriv, 0o755);
  const fake = asking();
  const { connection, started, paths } = connected(fake, { ambient: () => true, env: () => ({ PATH: tools }) });
  const login = await connection.login();
  expect(started).toStrictEqual([[{ command: [setpriv, "--inh-caps=-all", "--ambient-caps=-all", "--", "agy", "acp", "--login", "--gemini-dir", paths.profile], cwd: paths.cwd, env: { PATH: tools } }, true, true]]);
  login.close();
});

test("an agy that cannot be started fails the sign-in as unavailable, saying which agy it was and how to name another", async () => {
  const error = await rejectionOf(connected(new Error("spawn agy ENOENT")).connection.login());
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("agy could not be started from agy (spawn agy ENOENT). Set SHORE_AGY_PATH to run an agy you installed yourself");
});

test("the agy provider offers the sign-in as a flow: the link, a code that is taken as it is, and a way to stop", async () => {
  const fake = asking();
  const provider = new AgyProvider({ connection: connected(fake).connection });
  const flow = await provider.signIn();
  expect([flow.url, flow.state]).toStrictEqual([LINK, ""]);
  const done = flow.submit("4/code", "ignored");
  fake.exit(0);
  expect(await done).toStrictEqual({});
  expect(fake.wrote).toStrictEqual(["4/code"]);
  const stopped = asking();
  (await new AgyProvider({ connection: connected(stopped).connection }).signIn()).close();
  expect(stopped.kills).toBe(1);
});
