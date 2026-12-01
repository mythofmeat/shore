import { expect, jest, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startClaudeSignIn, type ClaudeSignInQuery } from "../src/llm/claude_sign_in.ts";
import { ClaudeCodeLaunchFailed } from "../src/llm/providers/claude_code.ts";
import { rejectionOf } from "./support/outcome.ts";

type Params = Parameters<ClaudeSignInQuery>[0];
type Reply = { account?: { email?: unknown; subscriptionType?: unknown } } | undefined;

interface Controls {
  claudeAuthenticate?: (loginWithClaudeAi: boolean) => Promise<{ manualUrl?: unknown }>;
  claudeOAuthCallback?: (code: string, state: string) => Promise<Reply>;
}

interface Sdk {
  runQuery: ClaudeSignInQuery;
  params: () => Params;
  closes: () => number;
  promptEnded: () => boolean;
  asked: unknown[][];
}

const URL_WITH_STATE = "https://claude.ai/oauth/authorize?code=true&state=st-41";

function fakeSdk(controls: Controls): Sdk {
  let seen: Params | undefined;
  let closes = 0;
  let promptDone = false;
  const asked: unknown[][] = [];
  const runQuery: ClaudeSignInQuery = (params) => {
    seen = params;
    void (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next().then(() => {
      promptDone = true;
    });
    const session = {
      close: () => {
        closes += 1;
      },
      ...(controls.claudeAuthenticate === undefined ? {} : {
        claudeAuthenticate: (loginWithClaudeAi: boolean) => {
          asked.push(["authenticate", loginWithClaudeAi]);
          return controls.claudeAuthenticate?.(loginWithClaudeAi);
        },
      }),
      ...(controls.claudeOAuthCallback === undefined ? {} : {
        claudeOAuthCallback: (code: string, state: string) => {
          asked.push(["callback", code, state]);
          return controls.claudeOAuthCallback?.(code, state);
        },
      }),
    };
    return session;
  };
  return {
    runQuery,
    params: () => {
      if (seen === undefined) throw new Error("the SDK was never asked for a session");
      return seen;
    },
    closes: () => closes,
    promptEnded: () => promptDone,
    asked,
  };
}

function signingIn(reply?: Reply | Error, manualUrl: unknown = URL_WITH_STATE): Sdk {
  return fakeSdk({
    claudeAuthenticate: () => Promise.resolve({ manualUrl }),
    claudeOAuthCallback: () => reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply),
  });
}

async function microtasks(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

async function ended(sdk: Sdk): Promise<[number, boolean, boolean]> {
  await microtasks();
  return [sdk.closes(), sdk.promptEnded(), sdk.params().options?.abortController?.signal.aborted === true];
}

test("a sign-in starts Claude Code with none of the user's settings, tools or history, asks for a claude.ai login, and hands back its address and state", async () => {
  const sdk = signingIn();
  const flow = await startClaudeSignIn(sdk.runQuery, { CLAUDE_CONFIG_DIR: "/logins/work" });
  expect([flow.url, flow.state]).toEqual([URL_WITH_STATE, "st-41"]);
  const options = sdk.params().options;
  expect({
    cwd: options?.cwd, env: options?.env, settingSources: options?.settingSources, strictMcpConfig: options?.strictMcpConfig,
    tools: options?.tools, skills: options?.skills, persistSession: options?.persistSession,
  }).toEqual({
    cwd: tmpdir(), env: { CLAUDE_CONFIG_DIR: "/logins/work" }, settingSources: [], strictMcpConfig: true, tools: [], skills: [], persistSession: false,
  });
  expect(sdk.asked).toEqual([["authenticate", true]]);
  expect(await ended(sdk)).toEqual([0, false, false]);
  flow.close();
  expect((await startClaudeSignIn(signingIn(undefined, "https://claude.ai/oauth/authorize").runQuery, {})).state).toBe("");
});

test("a code is passed on with its state, the reply says who signed in and on what plan, and the session ends either way", async () => {
  const sdk = signingIn({ account: { email: "kim@example.com", subscriptionType: "max" } });
  const flow = await startClaudeSignIn(sdk.runQuery, {});
  expect(await flow.submit("the-code", "st-41")).toStrictEqual({ email: "kim@example.com", plan: "max" });
  expect(sdk.asked).toEqual([["authenticate", true], ["callback", "the-code", "st-41"]]);
  expect(await ended(sdk)).toEqual([1, true, true]);

  for (const reply of [undefined, {}, { account: { email: "", subscriptionType: 42 } }, { account: { email: 7, subscriptionType: "" } }]) {
    expect(await (await startClaudeSignIn(signingIn(reply).runQuery, {})).submit("c", "s"), JSON.stringify(reply)).toStrictEqual({});
  }
  expect(await (await startClaudeSignIn(signingIn({ account: { subscriptionType: "pro" } }).runQuery, {})).submit("c", "s")).toStrictEqual({ plan: "pro" });

  const refused = signingIn(new Error("Request failed with status code 400"));
  const refusedFlow = await startClaudeSignIn(refused.runQuery, {});
  expect(await rejectionOf(refusedFlow.submit("c", "s"))).toMatchObject({ message: "Request failed with status code 400" });
  expect(await ended(refused)).toEqual([1, true, true]);
});

test("closing a sign-in ends its session once, however often it is closed", async () => {
  const sdk = signingIn();
  const flow = await startClaudeSignIn(sdk.runQuery, {});
  flow.close();
  flow.close();
  expect(await ended(sdk)).toEqual([1, true, true]);
});

test("a Claude Code that can't relay a sign-in, won't start one or gives no address fails saying so, with its session ended", async () => {
  const relayless = "this version of the Claude Agent SDK can't relay a sign-in: its query has no claudeAuthenticate or claudeOAuthCallback";
  const halfway = fakeSdk({ claudeAuthenticate: () => Promise.resolve({ manualUrl: URL_WITH_STATE }) });
  expect(await rejectionOf(startClaudeSignIn(halfway.runQuery, {}))).toMatchObject({ message: relayless });
  expect(halfway.asked).toEqual([]);
  expect(await ended(halfway)).toEqual([1, true, true]);
  const bare = fakeSdk({});
  expect(await rejectionOf(startClaudeSignIn(bare.runQuery, {}))).toMatchObject({ message: relayless });

  for (const manualUrl of ["", 5, null]) {
    const sdk = signingIn(undefined, manualUrl);
    expect(await rejectionOf(startClaudeSignIn(sdk.runQuery, {})), String(manualUrl)).toMatchObject({ message: "Claude Code started a sign-in but gave no address to open" });
    expect(await ended(sdk)).toEqual([1, true, true]);
  }

  const missing = Object.assign(new Error("Claude Code executable not found at /x"), { errorClass: "executable_not_found" });
  const unlaunched = fakeSdk({ claudeAuthenticate: () => Promise.reject(missing), claudeOAuthCallback: () => Promise.resolve(undefined) });
  const launchFailure = await rejectionOf(startClaudeSignIn(unlaunched.runQuery, {}));
  expect(launchFailure).toBeInstanceOf(ClaudeCodeLaunchFailed);
  expect(launchFailure).toMatchObject({ message: "Claude Code could not start: Claude Code executable not found at /x", cause: missing });
  expect(await ended(unlaunched)).toEqual([1, true, true]);

  const other = new Error("the network went away");
  expect(await rejectionOf(startClaudeSignIn(fakeSdk({ claudeAuthenticate: () => Promise.reject(other), claudeOAuthCallback: () => Promise.resolve(undefined) }).runQuery, {}))).toBe(other);
  const unstartable = new Error("no session");
  expect(await rejectionOf(startClaudeSignIn(() => {
    throw unstartable;
  }, {}))).toBe(unstartable);
});

test("a sign-in Claude Code doesn't start within 30 seconds is given up, with its session ended", async () => {
  jest.useFakeTimers();
  try {
    const sdk = fakeSdk({ claudeAuthenticate: () => new Promise(() => {}), claudeOAuthCallback: () => Promise.resolve(undefined) });
    let outcome: unknown;
    const starting = startClaudeSignIn(sdk.runQuery, {}).then(() => "started", (error: unknown) => error);
    void starting.then((settled) => {
      outcome = settled;
    });
    await microtasks();
    jest.advanceTimersByTime(29_999);
    await microtasks();
    expect(outcome).toBeUndefined();
    jest.advanceTimersByTime(1);
    await microtasks();
    expect(outcome).toMatchObject({ message: "Claude Code didn't start the sign-in within 30 seconds" });
    expect(await ended(sdk)).toEqual([1, true, true]);
  } finally {
    jest.useRealTimers();
  }
});

test("a sign-in still waiting on Claude Code doesn't keep the daemon from exiting", async () => {
  const child = Bun.spawn([process.execPath, "-e", [
    `import { startClaudeSignIn } from ${JSON.stringify(join(import.meta.dir, "../src/llm/claude_sign_in.ts"))};`,
    "void startClaudeSignIn(() => ({ close: () => {}, claudeAuthenticate: () => new Promise(() => {}), claudeOAuthCallback: () => Promise.resolve(undefined) }), {});",
    "console.log(\"waiting\");",
  ].join("\n")], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000 });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect([code, child.signalCode, stdout]).toEqual([0, null, "waiting\n"]);
}, 20_000);
