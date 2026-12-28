import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AgyAccounts, agyProfileIn, emailSignedIn, isSignedIn } from "../src/llm/providers/agy_accounts.ts";
import { sameName } from "../src/llm/sign_in.ts";
import { shoreLog } from "../src/log.ts";
import { AGY_CACHE, AGY_TOKEN, agyTokenIn, signAgyIn } from "./support/agy_logins.ts";
import { testTmp } from "./support/tmp.ts";

const BESIDE = ["acp-auth-state.json", "onboarding.json"];

let folders = 0;

function place() {
  folders += 1;
  const data = testTmp(`agy-accounts-${String(folders)}`);
  return { data, home: join(data, "home"), book: join(data, "accounts.json"), folder: (id: string) => join(data, "accounts", id) };
}

type Place = ReturnType<typeof place>;

function open({ home, data }: Place): AgyAccounts {
  return new AgyAccounts(home, data);
}

function signedInAs(accounts: AgyAccounts, email?: string): string {
  const staging = accounts.staging();
  signAgyIn(staging, email, BESIDE);
  return staging;
}

function shown(accounts: AgyAccounts): string[] {
  return accounts.logins.map(({ id, name, inUse, next, signedIn }) => [id, name, ...(inUse ? ["in use"] : []), ...(next ? ["next"] : []), ...(signedIn ? [] : ["signed out"])].join(" "));
}

function cached(home: string): string[] {
  return BESIDE.map((file) => join(home, AGY_CACHE, file)).map((path) => (existsSync(path) ? readFileSync(path, "utf8") : "nothing"));
}

function written({ book }: Place): unknown {
  return JSON.parse(readFileSync(book, "utf8"));
}

test("a home is signed in when agy's own sign-in file is in it, and that file says whose it is when it can", () => {
  const { home } = place();
  expect([isSignedIn(home), emailSignedIn(home)]).toStrictEqual([false, undefined]);
  signAgyIn(home, "ada@example.com");
  expect([isSignedIn(home), emailSignedIn(home)]).toStrictEqual([true, "ada@example.com"]);
  for (const text of ['{"id_token_email":""}', '{"id_token_email":7}', "{}", "not json"]) {
    writeFileSync(join(home, AGY_TOKEN), text);
    expect([isSignedIn(home), emailSignedIn(home)], text).toStrictEqual([true, undefined]);
  }
  expect(agyProfileIn("/srv/agy/home")).toBe("/srv/agy/home/.gemini");
  expect([sameName("Ada@Example.com", "ada@example.COM"), sameName("ada", "bea"), sameName("ada", undefined), sameName(undefined, undefined)]).toStrictEqual([true, false, false, false]);
});

test("with nobody signed in there are no logins, and looking writes nothing and has nothing to warn of", () => {
  const at = place();
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const accounts = open(at);
    expect([shown(accounts), accounts.using, accounts.waiting, existsSync(at.data)]).toStrictEqual([[], undefined, false, false]);
    accounts.switch();
    expect([existsSync(at.data), warned.mock.calls]).toStrictEqual([false, []]);
  } finally {
    warned.mockRestore();
  }
});

test("the sign-in agy already had is the first login and in use, called after its email address, or google when agy doesn't say whose it is", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  expect(accounts.logins).toStrictEqual([{ id: "login-1", name: "ada@example.com", email: "ada@example.com", inUse: true, next: false, signedIn: true }]);
  expect([accounts.using, accounts.waiting, accounts.homeOf("login-1"), existsSync(at.book)]).toStrictEqual(["login-1", false, at.home, false]);
  const nameless = place();
  signAgyIn(nameless.home);
  expect(open(nameless).logins).toStrictEqual([{ id: "login-1", name: "google", inUse: true, next: false, signedIn: true }]);
});

test("the first login added is the one to use, and each later one waits in a folder of its own until it is picked", () => {
  const at = place();
  const accounts = open(at);
  const first = signedInAs(accounts, "ada@example.com");
  expect(dirname(first)).toBe(join(at.data, "accounts"));
  expect([statSync(dirname(first)).mode & 0o777, statSync(first).mode & 0o777]).toStrictEqual([0o700, 0o700]);
  expect(accounts.add(first)).toBe("login-1");
  expect([existsSync(first), accounts.waiting, shown(accounts), accounts.homeOf("login-1")]).toStrictEqual([false, true, ["login-1 ada@example.com next"], at.folder("login-1")]);
  accounts.switch();
  expect([accounts.waiting, shown(accounts), accounts.homeOf("login-1"), agyTokenIn(at.home), agyTokenIn(at.folder("login-1"))]).toStrictEqual([
    false, ["login-1 ada@example.com in use"], at.home, "ada@example.com", undefined,
  ]);
  expect(accounts.add(signedInAs(accounts, "bea@example.com"), "work")).toBe("login-2");
  expect([accounts.waiting, shown(accounts)]).toStrictEqual([false, ["login-1 ada@example.com in use", "login-2 work"]]);
  expect(accounts.logins[1]).toStrictEqual({ id: "login-2", name: "work", email: "bea@example.com", inUse: false, next: false, signedIn: true });
  expect([agyTokenIn(at.home), agyTokenIn(accounts.homeOf("login-2")), accounts.homeOf("login-2")]).toStrictEqual(["ada@example.com", "bea@example.com", at.folder("login-2")]);
  expect(written(at)).toStrictEqual({
    version: 1, accounts: [{ id: "login-1", name: "ada@example.com", email: "ada@example.com" }, { id: "login-2", name: "work", email: "bea@example.com" }], using: "login-1",
  });
  expect(statSync(at.book).mode & 0o777).toBe(0o600);
  expect(readdirSync(at.data).toSorted()).toStrictEqual(["accounts", "accounts.json", "home"]);
});

test("a login whose name is taken goes by its email address, then google, then its folder", () => {
  const accounts = open(place());
  const add = (email?: string, name?: string): string => {
    const id = accounts.add(signedInAs(accounts, email), name);
    return String(accounts.logins.find((login) => login.id === id)?.name);
  };
  expect([add("ada@example.com", "bea@example.com"), add("bea@example.com"), add("cy@example.com", "BEA@example.com"), add()]).toStrictEqual(["bea@example.com", "google", "cy@example.com", "login-4"]);
});

test("switching moves the sign-in and the files agy keeps with it, and leaves everything else in agy's home where it is", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com", BESIDE);
  const conversation = join(at.home, ".gemini", "antigravity-cli", "conversations", "one.db");
  mkdirSync(dirname(conversation));
  writeFileSync(conversation, "what was said");
  const accounts = open(at);
  const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
  accounts.choose(bea);
  expect([accounts.waiting, shown(accounts), agyTokenIn(at.home)]).toStrictEqual([true, ["login-1 ada@example.com in use", "login-2 bea@example.com next"], "ada@example.com"]);
  accounts.switch();
  expect([accounts.waiting, shown(accounts), accounts.using]).toStrictEqual([false, ["login-1 ada@example.com", "login-2 bea@example.com in use"], bea]);
  expect([agyTokenIn(at.home), cached(at.home)]).toStrictEqual(["bea@example.com", ["of bea@example.com", "of bea@example.com"]]);
  expect([agyTokenIn(at.folder("login-1")), cached(at.folder("login-1"))]).toStrictEqual(["ada@example.com", ["of ada@example.com", "of ada@example.com"]]);
  expect([agyTokenIn(at.folder(bea)), cached(at.folder(bea))]).toStrictEqual([undefined, ["nothing", "nothing"]]);
  expect(statSync(dirname(join(at.folder("login-1"), AGY_TOKEN))).mode & 0o777).toBe(0o700);
  accounts.choose("login-1");
  accounts.switch();
  expect([agyTokenIn(at.home), agyTokenIn(at.folder(bea)), readFileSync(conversation, "utf8")]).toStrictEqual(["ada@example.com", "bea@example.com", "what was said"]);
});

test("a login takes over nothing agy kept with the one before it, also when that one was signed in again in the meantime", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com", BESIDE);
  const accounts = open(at);
  const bare = accounts.staging();
  signAgyIn(bare, "bea@example.com");
  const bea = accounts.add(bare);
  accounts.renew("login-1", signedInAs(accounts, "ada@example.com"));
  accounts.choose(bea);
  accounts.switch();
  expect([agyTokenIn(at.home), cached(at.home), agyTokenIn(at.folder("login-1")), cached(at.folder("login-1"))]).toStrictEqual([
    "bea@example.com", ["nothing", "nothing"], "ada@example.com", ["of ada@example.com", "of ada@example.com"],
  ]);
});

test("a login whose address agy didn't give at first is still that login once agy does", () => {
  const at = place();
  signAgyIn(at.home);
  const accounts = open(at);
  accounts.rename("login-1", "home");
  signAgyIn(at.home, "ada@example.com");
  expect(open(at).logins).toStrictEqual([{ id: "login-1", name: "home", email: "ada@example.com", inUse: true, next: false, signedIn: true }]);
});

test("picking the login in use again takes back a switch that hasn't been made yet", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
  accounts.choose(bea);
  accounts.add(signedInAs(accounts, "cy@example.com"));
  expect(shown(accounts)).toStrictEqual(["login-1 ada@example.com in use", "login-2 bea@example.com next", "login-3 cy@example.com"]);
  accounts.choose("login-1");
  expect([accounts.waiting, shown(accounts)]).toStrictEqual([false, ["login-1 ada@example.com in use", "login-2 bea@example.com", "login-3 cy@example.com"]]);
});

test("signing the login in use in again keeps the new sign-in in its folder until agy is started, and then it replaces the old one", () => {
  const at = place();
  signAgyIn(at.home, undefined, BESIDE);
  const accounts = open(at);
  const staging = signedInAs(accounts, "ada@example.com");
  accounts.renew("login-1", staging);
  expect([existsSync(staging), accounts.waiting, accounts.homeOf("login-1"), accounts.logins]).toStrictEqual([
    false, true, at.folder("login-1"), [{ id: "login-1", name: "google", email: "ada@example.com", inUse: true, next: false, signedIn: true }],
  ]);
  expect(agyTokenIn(at.home)).toBe("made up for nobody");
  accounts.switch();
  expect([agyTokenIn(at.home), cached(at.home), accounts.waiting, accounts.homeOf("login-1"), isSignedIn(at.folder("login-1"))]).toStrictEqual([
    "ada@example.com", ["of ada@example.com", "of ada@example.com"], false, at.home, false,
  ]);
});

test("signing another login in again changes nothing about the one in use, and a sign-in that doesn't say whose it is leaves the address Shore knew", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
  rmSync(join(at.folder(bea), AGY_TOKEN));
  expect(shown(accounts)).toStrictEqual(["login-1 ada@example.com in use", "login-2 bea@example.com signed out"]);
  accounts.renew(bea, signedInAs(accounts));
  expect([shown(accounts), accounts.logins[1]?.email, accounts.waiting]).toStrictEqual([["login-1 ada@example.com in use", "login-2 bea@example.com"], "bea@example.com", false]);
  accounts.choose(bea);
  accounts.renew("login-1", signedInAs(accounts, "ada@example.com"));
  expect(shown(accounts)).toStrictEqual(["login-1 ada@example.com in use", "login-2 bea@example.com next"]);
  accounts.switch();
  expect([agyTokenIn(at.home), agyTokenIn(at.folder("login-1")), cached(at.home)]).toStrictEqual(["made up for nobody", "ada@example.com", ["of nobody", "of nobody"]]);
});

test("a login signed in again while nobody is in use is the one to use", () => {
  const at = place();
  const accounts = open(at);
  accounts.add(signedInAs(accounts, "ada@example.com"));
  accounts.add(signedInAs(accounts, "bea@example.com"));
  accounts.remove("login-1");
  expect([shown(accounts), accounts.waiting]).toStrictEqual([["login-2 bea@example.com"], false]);
  accounts.renew("login-2", signedInAs(accounts, "bea@example.com"));
  expect(shown(accounts)).toStrictEqual(["login-2 bea@example.com next"]);
});

test("a login that isn't in use is removed with its folder, and one that was picked but not switched to is no longer waited for", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  const [bea, cy] = [accounts.add(signedInAs(accounts, "bea@example.com")), accounts.add(signedInAs(accounts, "cy@example.com"))];
  accounts.choose(cy);
  accounts.remove(bea);
  expect([shown(accounts), existsSync(at.folder(bea))]).toStrictEqual([["login-1 ada@example.com in use", "login-3 cy@example.com next"], false]);
  accounts.remove(cy);
  expect([shown(accounts), accounts.waiting, agyTokenIn(at.home)]).toStrictEqual([["login-1 ada@example.com in use"], false, "ada@example.com"]);
  expect(accounts.add(signedInAs(accounts, "dee@example.com"))).toBe("login-2");
  expect(written(at)).toStrictEqual({
    version: 1, accounts: [{ id: "login-1", name: "ada@example.com", email: "ada@example.com" }, { id: "login-2", name: "dee@example.com", email: "dee@example.com" }], using: "login-1",
  });
});

test("removing the login in use signs agy out, with another to take over or none", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com", BESIDE);
  const accounts = open(at);
  const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
  accounts.remove("login-1", bea);
  expect([shown(accounts), accounts.using, agyTokenIn(at.home), cached(at.home)]).toStrictEqual([["login-2 bea@example.com next"], undefined, undefined, ["nothing", "nothing"]]);
  accounts.switch();
  expect([shown(accounts), agyTokenIn(at.home)]).toStrictEqual([["login-2 bea@example.com in use"], "bea@example.com"]);
  accounts.remove(bea);
  expect([shown(accounts), accounts.using, accounts.waiting, isSignedIn(at.home), existsSync(at.folder(bea))]).toStrictEqual([[], undefined, false, false, false]);
  expect(open(at).logins).toStrictEqual([]);
});

test("names, the login in use and the one to switch to are remembered", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
  accounts.choose(bea);
  accounts.rename("login-1", "home");
  const again = open(at);
  expect([shown(again), again.waiting]).toStrictEqual([["login-1 home in use", "login-2 bea@example.com next"], true]);
  again.switch();
  expect(written(at)).toStrictEqual({ version: 1, accounts: [{ id: "login-1", name: "home", email: "ada@example.com" }, { id: bea, name: "bea@example.com", email: "bea@example.com" }], using: bea });
  expect([shown(open(at)), open(at).waiting, agyTokenIn(at.home)]).toStrictEqual([["login-1 home", "login-2 bea@example.com in use"], false, "bea@example.com"]);
});

test("a switch that was cut short is finished at the next start, wherever it stopped", () => {
  const cut = (stop: (at: Place, bea: string) => void): unknown[] => {
    const at = place();
    signAgyIn(at.home, "ada@example.com", BESIDE);
    const accounts = open(at);
    const bea = accounts.add(signedInAs(accounts, "bea@example.com"));
    accounts.choose(bea);
    stop(at, bea);
    const again = open(at);
    const waited = again.waiting;
    again.switch();
    return [waited, shown(again), agyTokenIn(at.home), cached(at.home), agyTokenIn(at.folder("login-1")), agyTokenIn(at.folder(bea))];
  };
  const moved = (from: string, to: string): void => {
    mkdirSync(dirname(join(to, AGY_TOKEN)), { recursive: true });
    renameSync(join(from, AGY_TOKEN), join(to, AGY_TOKEN));
  };
  const finished = [true, ["login-1 ada@example.com", "login-2 bea@example.com in use"], "bea@example.com", ["of bea@example.com", "of bea@example.com"], "ada@example.com", undefined];
  expect(cut(() => {})).toStrictEqual(finished);
  expect(cut((at) => {
    moved(at.home, at.folder("login-1"));
  })).toStrictEqual(finished);
  expect(cut((at) => {
    moved(at.home, at.folder("login-1"));
    writeFileSync(at.book, JSON.stringify({ ...(written(at) as object), using: "login-2", next: undefined }));
  })).toStrictEqual(finished);
});

test("what an unfinished sign-in left behind is cleared away, and a signed-in folder Shore has no note of is a login all the same", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  const left = signedInAs(accounts, "zoe@example.com");
  signAgyIn(at.folder("login-7"), "bea@example.com");
  mkdirSync(at.folder("login-2"), { recursive: true });
  const again = open(at);
  expect([shown(again), existsSync(left)]).toStrictEqual([["login-7 bea@example.com", "login-1 ada@example.com in use"], false]);
  expect(again.add(signedInAs(again, "cy@example.com"))).toBe("login-3");
});

test("a sign-in made in agy's home by an older Shore is recognised by its address: one Shore knows is in use from then on, and a new one is added", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  const accounts = open(at);
  accounts.add(signedInAs(accounts, "bea@example.com"), "work");
  signAgyIn(at.home, "BEA@example.com");
  const known = open(at);
  expect([shown(known), known.waiting]).toStrictEqual([["login-1 ada@example.com signed out", "login-2 work in use"], true]);
  signAgyIn(at.home, "cy@example.com");
  expect(shown(open(at))).toStrictEqual(["login-1 ada@example.com signed out", "login-2 work", "login-3 cy@example.com in use"]);
  signAgyIn(at.home);
  expect(shown(open(at))).toStrictEqual(["login-1 ada@example.com in use", "login-2 work"]);
});

test("notes Shore can't read are named in the log and made afresh from the sign-ins, and a login they point to but don't list is ignored", () => {
  const at = place();
  signAgyIn(at.home, "ada@example.com");
  signAgyIn(at.folder("login-2"), "bea@example.com");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const reasons = ["not json", JSON.stringify({ version: 2, accounts: [] }), JSON.stringify({ version: 1 })].map((text) => {
      writeFileSync(at.book, text);
      expect(shown(open(at)), text).toStrictEqual(["login-2 bea@example.com", "login-1 ada@example.com in use"]);
      return String(warned.mock.calls.at(-1)?.[0]);
    });
    const other = "it was written by another version of Shore";
    expect(reasons[0]).toStartWith(`agy: could not read ${at.book} (`);
    expect(reasons.slice(1)).toStrictEqual([other, other].map((reason) => `agy: could not read ${at.book} (${reason}), so agy's logins are called after their email addresses again`));
    writeFileSync(at.book, JSON.stringify({ version: 1, accounts: [{ id: "login-2", name: "work" }], using: "login-8", next: "login-9" }));
    const accounts = open(at);
    expect([shown(accounts), accounts.waiting, warned.mock.calls.length]).toStrictEqual([["login-2 work", "login-1 ada@example.com in use"], false, 3]);
  } finally {
    warned.mockRestore();
  }
});
