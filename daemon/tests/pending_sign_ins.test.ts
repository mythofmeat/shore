import { afterEach, expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { SignInFlow } from "../src/llm/claude_sign_in.ts";
import { beginSignIn, cancelSignIn, closeSignIns, pendingSignIn, readPastedCode, takeSignIn } from "../src/llm/sign_in.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;

afterEach(() => {
  closeSignIns();
  jest.useRealTimers();
});

interface Opened {
  closed: string[];
  started: number;
  start: () => Promise<{ flow: SignInFlow; detail: string }>;
}

function opener(name: string): Opened {
  const opened: Opened = {
    closed: [],
    started: 0,
    start: () => {
      opened.started += 1;
      const state = `${name}-${String(opened.started)}`;
      const folder = testTmp(`sign-in-${state}-${crypto.randomUUID()}`);
      mkdirSync(folder, { recursive: true });
      return Promise.resolve({
        flow: { url: `https://claude.example/authorize?state=${state}`, state, submit: () => Promise.resolve({}), close: () => opened.closed.push(state) },
        detail: folder,
      });
    },
  };
  return opened;
}

function removeFolder(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
}

async function microtasks(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

test("a sign-in waits 15 minutes for its code, and starting it again for the same login, in any case, joins it", async () => {
  const work = opener("work");
  const first = await beginSignIn("claude_agent", "Work", work.start, removeFolder, 1_000_000);
  expect(first.joined).toBe(false);
  expect(first.pending.expiresAt).toBe(1_000_000 + 15 * MINUTE);
  expect(first.pending.flow.state).toBe("work-1");
  const again = await beginSignIn("claude_agent", "WORK", work.start, removeFolder);
  expect(again.joined).toBe(true);
  expect(again.pending).toBe(first.pending);
  expect(pendingSignIn("claude_agent", "work")).toBe(first.pending);
  expect(pendingSignIn("claude_agent", "home")).toBeUndefined();
  expect(pendingSignIn("openai", "work")).toBeUndefined();
  const home = await beginSignIn("claude_agent", "home", opener("home").start, removeFolder);
  expect([home.joined, home.pending.flow.state]).toEqual([false, "home-1"]);
  expect(work.started).toBe(1);
});

test("a sign-in that is still starting is joined, not started a second time", async () => {
  let open = () => {};
  const work = opener("work");
  const slow = () => new Promise<void>((resolve) => {
    open = resolve;
  }).then(work.start);
  const first = beginSignIn("claude_agent", "work", slow, removeFolder);
  const second = beginSignIn("claude_agent", "work", slow, removeFolder);
  await microtasks();
  open();
  const [a, b] = await Promise.all([first, second]);
  expect([a.joined, b.joined, work.started]).toEqual([false, true, 1]);
  expect(b.pending).toBe(a.pending);
});

test("at most four sign-ins wait for their codes at once, counting those still starting", async () => {
  for (const name of ["one", "two", "three"]) await beginSignIn("claude_agent", name, opener(name).start, removeFolder);
  let open = () => {};
  const fourth = opener("four");
  const starting = beginSignIn("claude_agent", "four", () => new Promise<void>((resolve) => {
    open = resolve;
  }).then(fourth.start), removeFolder);
  await microtasks();
  const full = "4 sign-ins are already waiting for their codes; finish or cancel one first";
  expect(await rejectionOf(beginSignIn("claude_agent", "five", opener("five").start, removeFolder))).toMatchObject({ message: full });
  open();
  await starting;
  expect(await rejectionOf(beginSignIn("claude_agent", "five", opener("five").start, removeFolder))).toMatchObject({ message: full });
  expect(cancelSignIn("claude_agent", "one")).toBe(true);
  expect((await beginSignIn("claude_agent", "five", opener("five").start, removeFolder)).joined).toBe(false);
});

test("a sign-in left waiting for 15 minutes is ended and what it left behind is cleaned up", async () => {
  jest.useFakeTimers();
  const work = opener("work");
  const { pending } = await beginSignIn("claude_agent", "work", work.start, removeFolder);
  jest.advanceTimersByTime(15 * MINUTE - 1);
  expect([pendingSignIn("claude_agent", "work"), work.closed, existsSync(pending.detail)]).toEqual([pending, [], true]);
  jest.advanceTimersByTime(1);
  expect([pendingSignIn("claude_agent", "work"), work.closed, existsSync(pending.detail)]).toEqual([undefined, ["work-1"], false]);
});

test("a sign-in taken to be finished stops its clock, so it can't end a later sign-in for the same login", async () => {
  jest.useFakeTimers();
  const work = opener("work");
  const { pending } = await beginSignIn("claude_agent", "work", work.start, removeFolder);
  const taken = takeSignIn<string>("claude_agent", "work");
  expect(taken?.flow).toBe(pending.flow);
  expect([pendingSignIn("claude_agent", "work"), takeSignIn("claude_agent", "work"), work.closed, existsSync(pending.detail)]).toEqual([undefined, undefined, [], true]);
  taken?.cleanup();
  expect(existsSync(pending.detail)).toBe(false);
  jest.advanceTimersByTime(10 * MINUTE);
  const later = await beginSignIn("claude_agent", "work", work.start, removeFolder);
  jest.advanceTimersByTime(6 * MINUTE);
  expect(pendingSignIn("claude_agent", "work")).toBe(later.pending);
  expect(work.closed).toEqual([]);
});

test("cancelling a sign-in ends it and cleans up, and says whether there was one; closing them all ends every one", async () => {
  const work = opener("work");
  const { pending } = await beginSignIn("claude_agent", "work", work.start, removeFolder);
  expect(cancelSignIn("claude_agent", "WORK")).toBe(true);
  expect([work.closed, existsSync(pending.detail), cancelSignIn("claude_agent", "work")]).toEqual([["work-1"], false, false]);
  const home = opener("home");
  const away = opener("away");
  const kept = [await beginSignIn("claude_agent", "home", home.start, removeFolder), await beginSignIn("claude_agent", "away", away.start, removeFolder)];
  closeSignIns();
  expect([home.closed, away.closed, kept.map(({ pending: { detail } }) => existsSync(detail)), pendingSignIn("claude_agent", "home")]).toEqual([["home-1"], ["away-1"], [false, false], undefined]);
});

test("a sign-in waiting for its code doesn't keep the daemon from exiting", async () => {
  const child = Bun.spawn([process.execPath, "-e", [
    `import { beginSignIn } from ${JSON.stringify(join(import.meta.dir, "../src/llm/sign_in.ts"))};`,
    "const flow = { url: \"https://claude.example\", state: \"s\", submit: () => Promise.resolve({}), close: () => {} };",
    "await beginSignIn(\"claude_agent\", \"work\", () => Promise.resolve({ flow, detail: null }), () => {});",
    "console.log(\"waiting\");",
  ].join("\n")], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000 });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect([code, child.signalCode, stdout]).toEqual([0, null, "waiting\n"]);
}, 20_000);

test("a pasted code is read from the address Claude sent back or as code#state, and anything else is refused", () => {
  expect(readPastedCode("  https://claude.example/callback?code=abc&state=xyz  ")).toEqual({ code: "abc", state: "xyz" });
  expect(readPastedCode("HTTP://claude.example/callback?state=xyz&code=abc")).toEqual({ code: "abc", state: "xyz" });
  expect(readPastedCode("https://claude.example/callback?code=abc")).toBeUndefined();
  expect(readPastedCode("https://claude.example/callback?state=xyz")).toBeUndefined();
  expect(readPastedCode("http://[::1#abc")).toBeUndefined();
  expect(readPastedCode(" abc#xyz\n")).toEqual({ code: "abc", state: "xyz" });
  for (const pasted of ["abc", "abc#", "#xyz", "abc#xyz#more", "abc#x yz", ""]) expect(readPastedCode(pasted), pasted).toBeUndefined();
});
