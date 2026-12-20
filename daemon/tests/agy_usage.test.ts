import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGY_ACCOUNT_REFRESH_MS, AGY_OTHER_ACCOUNTS_REFRESH_MS, agyAccount, agyAccountReading, agyLoginAmongSeveral, agyLogins, configureAgyAccount, forgetAgyAccount, refreshAgyAccount, refreshAgyAccounts,
} from "../src/llm/agy_account.ts";
import type { AgyLoginState } from "../src/llm/providers/agy_accounts.ts";
import { AgyConnection, type AgyLogins } from "../src/llm/providers/agy_connection.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { agyPaths, agyUsageCommand, readAgy } from "../src/llm/providers/agy_profile.ts";
import { AGY_SIGNED_OUT, agyAccountOf, parseAgyUsage, type AgyAccount } from "../src/llm/providers/agy_usage.ts";
import { agyOnPath, noAgyRuns } from "./support/agy.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  configureAgyAccount();
});

function refreshWith(read: () => Promise<AgyAccount>, now: number): Promise<void> {
  configureAgyAccount(read);
  return refreshAgyAccount(0, now);
}

const WEEKLY = "Gemini Models\tWeekly Limit Remaining\t77%\t2026-12-14T04:39:11Z\n";
const SIGNED_IN: AgyAccount = { signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 77, resetsAt: "2026-12-14T04:39:11Z" }] };

test("each line of agy's usage is a limit: what it covers, its name, the share left and when it resets, and a line without a share is not one", () => {
  expect(parseAgyUsage(WEEKLY)).toStrictEqual(SIGNED_IN.limits);
  expect(parseAgyUsage("Gemini Models\t5-Hour Limit Remaining\t 12.5% \tsoon\r\nClaude Models\tWeekly Limit Remaining\t0%\n\nUpgrade for more\nA\tB\tmost of it\t2026-12-14T04:39:11Z\nA\tB\tx7%\n")).toStrictEqual([
    { group: "Gemini Models", label: "5-Hour Limit Remaining", percentLeft: 12.5, resetsAt: undefined },
    { group: "Claude Models", label: "Weekly Limit Remaining", percentLeft: 0, resetsAt: undefined },
  ]);
  expect(parseAgyUsage("")).toStrictEqual([]);
});

test("agy's usage command says whether agy is signed in: its limits when it worked, signed out when it asks for a sign-in, and otherwise that Shore could not tell and why", () => {
  expect(agyAccountOf({ code: 0, out: WEEKLY, err: "" })).toStrictEqual(SIGNED_IN);
  expect(agyAccountOf({ code: 0, out: "", err: "Please sign in" })).toStrictEqual({ signedIn: true, detail: "", limits: [] });
  expect(agyAccountOf({ code: 1, out: "", err: "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n" })).toStrictEqual({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] });
  expect(agyAccountOf({ code: 1, out: "Please Sign In first\n", err: "" })).toStrictEqual({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] });
  expect(agyAccountOf({ code: 2, out: WEEKLY, err: "\nError: quota service unavailable\nsecond line\n" })).toStrictEqual({ signedIn: undefined, detail: "`agy usage` failed: Error: quota service unavailable", limits: [] });
  expect(agyAccountOf({ code: 143, out: "", err: " \n" })).toStrictEqual({ signedIn: undefined, detail: "`agy usage` failed: exit code 143", limits: [] });
  expect(AGY_SIGNED_OUT).toBe("agy is not signed in to a Google account");
});

test("a command of agy's is read with the environment it is given: what it printed, what it complained of and its exit code, and it is stopped when it takes too long", async () => {
  const folder = testTmp("agy-read");
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "agy");
  writeFileSync(program, '#!/bin/sh\nif [ "$1" = wait ]; then exec sleep 30; fi\nprintf "%s|%s\\n" "$HOME" "$*"\nprintf "a complaint\\n" >&2\nexit 3\n');
  chmodSync(program, 0o755);
  expect(await readAgy([program, "usage", "--json"], { PATH: process.env["PATH"], HOME: "/home/ada" })).toStrictEqual({ code: 3, out: "/home/ada|usage --json\n", err: "a complaint\n" });
  const from = performance.now();
  const stopped = await readAgy([program, "wait"], { PATH: process.env["PATH"] }, 100);
  expect(performance.now() - from).toBeLessThan(15_000);
  expect([stopped.out, stopped.code === 0]).toStrictEqual(["", false]);
  expect(await rejectionOf(readAgy([join(folder, "no-such-agy")], {}))).toBeInstanceOf(Error);
});

test("the connection reads the account with agy's usage command, in the environment agy runs in but with Shore's profile as its home, which is there by then", async () => {
  const root = testTmp("agy-account");
  const home = agyPaths(root).home;
  const seen: unknown[] = [];
  const connection = new AgyConnection({
    agy: agyOnPath,
    run: noAgyRuns, root: () => root, env: () => ({ HOME: "/home/ada", TZ: "UTC" }),
    read: (command, env) => {
      seen.push([command, env, existsSync(home)]);
      return Promise.resolve({ code: 0, out: WEEKLY, err: "" });
    },
  });
  expect(existsSync(home)).toBe(false);
  expect(await connection.account()).toStrictEqual(SIGNED_IN);
  expect(await new AgyProvider({ connection }).agyAccount()).toStrictEqual(SIGNED_IN);
  expect(seen).toStrictEqual([[["agy", "usage"], { HOME: home, TZ: "UTC" }, true], [["agy", "usage"], { HOME: home, TZ: "UTC" }, true]]);
  expect(agyUsageCommand("/opt/agy/bin/agy")).toStrictEqual(["/opt/agy/bin/agy", "usage"]);
});

test("Shore keeps the last reading of agy's account, reads again only when that is older than asked, and reads once however many ask at the same moment", async () => {
  const answers: (AgyAccount | Error)[] = [SIGNED_IN, { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] }, new Error("spawn agy ENOENT"), SIGNED_IN];
  let reads = 0;
  let release = (): void => {};
  let gate: Promise<void> = Promise.resolve();
  configureAgyAccount(async () => {
    const answer = answers[reads] ?? SIGNED_IN;
    reads += 1;
    await gate;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  expect(agyAccount()).toBeUndefined();
  await refreshAgyAccount(AGY_ACCOUNT_REFRESH_MS, 1_000_000);
  expect([reads, agyAccount()]).toStrictEqual([1, { account: SIGNED_IN, checkedAt: 1_000_000 }]);
  await refreshAgyAccount(60_000, 1_059_999);
  expect([reads, agyAccount()?.checkedAt]).toStrictEqual([1, 1_000_000]);
  gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = refreshAgyAccount(60_000, 1_060_000);
  const second = refreshAgyAccount(0, 1_060_001);
  expect([reads, agyAccount()?.checkedAt]).toStrictEqual([2, 1_000_000]);
  release();
  await Promise.all([first, second]);
  expect([reads, agyAccount()]).toStrictEqual([2, { account: { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] }, checkedAt: 1_060_000 }]);
  gate = Promise.resolve();
  await refreshAgyAccount(0, 1_060_002);
  expect([reads, agyAccount()]).toStrictEqual([3, { account: { signedIn: undefined, detail: "could not run `agy usage`: spawn agy ENOENT", limits: [] }, checkedAt: 1_060_002 }]);
  await refreshAgyAccount(0, 1_060_003);
  expect([reads, agyAccount()?.account]).toStrictEqual([4, SIGNED_IN]);
  expect(AGY_ACCOUNT_REFRESH_MS).toBe(60_000);
});

test("a reading still under way when Shore is set up again is dropped, and the next one asks the new agy", async () => {
  let release = (): void => {};
  const old = refreshWith(() => new Promise<AgyAccount>((resolve) => {
    release = () => {
      resolve({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] });
    };
  }), 7);
  let reads = 0;
  configureAgyAccount(() => {
    reads += 1;
    return Promise.resolve(SIGNED_IN);
  });
  const next = refreshAgyAccount(0, 8);
  expect(reads).toBe(1);
  release();
  await Promise.all([old, next]);
  expect(agyAccount()).toStrictEqual({ account: SIGNED_IN, checkedAt: 8 });

  let letGo = (): void => {};
  const waiting = refreshWith(() => new Promise<AgyAccount>((resolve) => {
    letGo = () => {
      resolve(SIGNED_IN);
    };
  }), 9);
  configureAgyAccount();
  letGo();
  await waiting;
  expect(agyAccount()).toBeUndefined();
});

function withLogins(...names: string[]): { logins: AgyLogins; use: (name: string) => void } {
  let used = names[0];
  const logins = {
    get logins(): AgyLoginState[] {
      return names.map((name) => ({ id: `id of ${name}`, name, inUse: name === used, next: false, signedIn: true }));
    },
  } as unknown as AgyLogins;
  return {
    logins,
    use: (name) => {
      used = name;
    },
  };
}

test("Shore keeps a reading for each of agy's logins, and means the one in use when none is named", async () => {
  const asked: unknown[] = [];
  const { logins, use } = withLogins("ada", "bea");
  expect(agyLogins()).toBeUndefined();
  configureAgyAccount((login) => {
    asked.push(login);
    return Promise.resolve({ ...SIGNED_IN, detail: `read for ${String(login)}` });
  }, logins);
  expect([agyLogins() === logins, agyLoginAmongSeveral()]).toStrictEqual([true, "ada"]);
  await refreshAgyAccount(60_000, 1000);
  await refreshAgyAccount(60_000, 2000, "id of bea");
  await refreshAgyAccount(60_000, 3000, "id of ada");
  expect(asked).toStrictEqual(["id of ada", "id of bea"]);
  expect([agyAccount()?.account.detail, agyAccount("id of ada")?.checkedAt, agyAccount("id of bea")?.checkedAt]).toStrictEqual(["read for id of ada", 1000, 2000]);
  use("bea");
  expect([agyAccount()?.account.detail, agyLoginAmongSeveral()]).toStrictEqual(["read for id of bea", "bea"]);
  forgetAgyAccount();
  expect([agyAccount(), agyAccount("id of ada")?.checkedAt]).toStrictEqual([undefined, 1000]);
  forgetAgyAccount("id of ada");
  expect(agyAccount("id of ada")).toBeUndefined();

  configureAgyAccount(() => Promise.resolve(SIGNED_IN), withLogins("ada").logins);
  expect(agyLoginAmongSeveral()).toBeUndefined();
});

test("all of agy's logins are read together, the ones not in use less often, and each can be seen to be under way", async () => {
  const asked: unknown[] = [];
  const gate = Promise.withResolvers<AgyAccount>();
  configureAgyAccount((login) => {
    asked.push(login);
    return gate.promise;
  }, withLogins("ada", "bea", "cy").logins);
  const reading = refreshAgyAccounts(60_000, 300_000, 1000);
  expect([agyAccountReading(), agyAccountReading("id of bea"), agyAccountReading("id of nobody")]).toStrictEqual([true, true, false]);
  gate.resolve(SIGNED_IN);
  await reading;
  expect([agyAccountReading(), agyAccountReading("id of bea"), asked]).toStrictEqual([false, false, ["id of ada", "id of bea", "id of cy"]]);
  await refreshAgyAccounts(60_000, 300_000, 61_000);
  expect(asked.slice(3)).toStrictEqual(["id of ada"]);
  await refreshAgyAccounts(60_000, 300_000, 301_000);
  expect(asked.slice(4)).toStrictEqual(["id of ada", "id of bea", "id of cy"]);
  expect([AGY_ACCOUNT_REFRESH_MS, AGY_OTHER_ACCOUNTS_REFRESH_MS]).toStrictEqual([60_000, 300_000]);
});

test("with no logins to name, agy is asked about whoever is signed in", async () => {
  const asked: unknown[] = [];
  configureAgyAccount((...given) => {
    asked.push(given);
    return Promise.resolve(SIGNED_IN);
  }, withLogins().logins);
  await refreshAgyAccounts(0, 0, 5);
  expect([asked, agyAccount()?.checkedAt, agyLoginAmongSeveral()]).toStrictEqual([[[undefined]], 5, undefined]);
});

test("a daemon with no agy to ask reads nothing and has no reading, and setting it up again forgets the last one", async () => {
  await refreshAgyAccount(0, 5);
  expect(agyAccount()).toBeUndefined();
  let reads = 0;
  configureAgyAccount(() => {
    reads += 1;
    return Promise.resolve(SIGNED_IN);
  });
  await refreshAgyAccount(1000, 5);
  expect([reads, agyAccount()?.checkedAt]).toStrictEqual([1, 5]);
  configureAgyAccount(() => Promise.resolve(SIGNED_IN));
  expect(agyAccount()).toBeUndefined();
  await refreshAgyAccount(1000, 6);
  expect(agyAccount()?.checkedAt).toBe(6);
});
