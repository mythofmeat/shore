import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";

import {
  CharacterUserError,
  canSwitchUser,
  capabilitySets,
  characterEnv,
  characterPath,
  characterRuntimeDir,
  characterUser,
  findPasswdEntry,
  hasAmbientCapabilities,
  missingCapabilities,
  parseToolsUser,
  resolveCharacterUser,
  setprivFor,
  switchUserProblem,
  systemPasswd,
  type CharacterUser,
  type PasswdEntry,
  type ToolsUserSpec,
} from "../src/tools/character_user.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const LINUX = process.platform === "linux";
const NOBODY = 4_000_000_123;
const SETUID = 1n << 7n;
const SETGID = 1n << 6n;
const KILL = 1n << 5n;

afterEach(() => {
  restoreTestEnv();
});

async function folder(name: string): Promise<string> {
  const dir = testTmp(`${name}-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function withProgram(name: string, script: string): Promise<string> {
  const dir = await folder(name);
  await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, name), 0o755);
  return dir;
}

function user(fields: Partial<CharacterUser> = {}): CharacterUser {
  return { spec: `${String(NOBODY)}:${String(NOBODY)}`, uid: NOBODY, gid: NOBODY, name: undefined, home: undefined, shell: undefined, ...fields };
}

describe("tools.user", () => {
  test("is a user name, a uid, or uid:gid, with ids up to 4294967294", () => {
    expect(["ada", "ada$", "_x.y-z", "1000", "1000:100", "4294967294", "0:0"].map(parseToolsUser)).toEqual([
      { name: "ada" }, { name: "ada$" }, { name: "_x.y-z" }, { uid: 1000 }, { uid: 1000, gid: 100 }, { uid: 4_294_967_294 }, { uid: 0, gid: 0 },
    ]);
    for (const value of ["4294967295", "1:2:3", "1:x", "x:1", "", "0x10", "-1", "1e3", " 12", "1:4294967295"]) {
      expect(parseToolsUser(value)).toEqual({ err: `\`${value}\` is not a user: give a user name, a numeric uid, or uid:gid` });
    }
  });

  test("is found in passwd by name or by uid, skipping lines that aren't whole entries", () => {
    const passwd = [
      "root:x:0:0:root:/root:/bin/bash",
      "short:x:7:7::/home/short",
      ":x:8:8::/home/nameless:/bin/sh",
      "baduid:x:abc:9::/home/b:/bin/sh",
      "badgid:x:10:abc::/home/g:/bin/sh",
      "ada:x:1000:100:Ada:/home/ada:/bin/zsh",
      "extra:x:11:12::/home/e:/bin/sh:more",
      "",
    ].join("\n");
    const ada: PasswdEntry = { name: "ada", uid: 1000, gid: 100, home: "/home/ada", shell: "/bin/zsh" };
    const specs: ToolsUserSpec[] = [{ name: "ada" }, { uid: 1000 }, { uid: 0 }, { name: "extra" }, { name: "short" }, { uid: 7 }, { uid: 8 }, { name: "baduid" }, { name: "badgid" }, { uid: 9 }];
    expect(specs.map((spec) => findPasswdEntry(passwd, spec))).toEqual([
      ada, ada, { name: "root", uid: 0, gid: 0, home: "/root", shell: "/bin/bash" }, { name: "extra", uid: 11, gid: 12, home: "/home/e", shell: "/bin/sh" },
      undefined, undefined, undefined, undefined, undefined, undefined,
    ]);
  });

  test("resolves to the entry it names, with its group overridden when given and empty fields left out", async () => {
    const asked: ToolsUserSpec[] = [];
    const entries: Record<string, PasswdEntry> = {
      ada: { name: "ada", uid: 1000, gid: 100, home: "/home/ada", shell: "/bin/zsh" },
      "1000": { name: "ada", uid: 1000, gid: 100, home: "", shell: "" },
    };
    const lookup = async (spec: ToolsUserSpec) => {
      asked.push(spec);
      return entries[spec.name ?? String(spec.uid)];
    };
    expect(await resolveCharacterUser("ada", lookup)).toStrictEqual({ spec: "ada", uid: 1000, gid: 100, name: "ada", home: "/home/ada", shell: "/bin/zsh" });
    expect(await resolveCharacterUser("1000:5", lookup)).toStrictEqual({ spec: "1000:5", uid: 1000, gid: 5, name: "ada", home: undefined, shell: undefined });
    expect(await resolveCharacterUser("4321:99", lookup)).toStrictEqual({ spec: "4321:99", uid: 4321, gid: 99, name: undefined, home: undefined, shell: undefined });
    expect(asked).toEqual([{ name: "ada" }, { uid: 1000, gid: 5 }, { uid: 4321, gid: 99 }]);
  });

  test("that can't be resolved says why", async () => {
    const none = () => Promise.resolve(undefined);
    const failures = await Promise.all([
      rejectionOf(resolveCharacterUser("a:b:c", none)),
      rejectionOf(resolveCharacterUser("ghost", none)),
      rejectionOf(resolveCharacterUser("4321", none)),
      rejectionOf(resolveCharacterUser("ada", async () => { throw new Error("ldap down"); })),
    ]);
    expect(failures.every((failure) => failure instanceof CharacterUserError)).toBe(true);
    expect(failures.map((failure) => (failure as Error).message)).toEqual([
      "tools.user: `a:b:c` is not a user: give a user name, a numeric uid, or uid:gid",
      "tools.user names ghost, but this system has no user by that name",
      "tools.user: uid 4321 has no passwd entry, so give its group too, as 4321:<gid>",
      "could not look up tools.user: ldap down",
    ]);
  });
});

describe.skipIf(!LINUX)("this system's users", () => {
  test("are looked up with getent", async () => {
    const me = userInfo();
    const entry = await systemPasswd({ uid: me.uid });
    expect([entry?.name, entry?.uid, entry?.gid, entry?.home]).toEqual([me.username, me.uid, me.gid, me.homedir]);
    expect(await systemPasswd({ name: "shore-nobody-here" })).toBeUndefined();
  });

  test("are read from /etc/passwd when getent isn't installed", async () => {
    setTestEnv("PATH", await folder("no-getent"));
    const root = await systemPasswd({ uid: 0 });
    expect([root?.name, root?.uid, root?.gid]).toEqual(["root", 0, 0]);
  });

  test("can't be looked up by a name getent can't be given", async () => {
    expect(((await rejectionOf(systemPasswd({ name: "a\u0000b" }))) as NodeJS.ErrnoException).code).toBe("ERR_INVALID_ARG_VALUE");
  });

  test("a character's user is looked up once, and again after a failed lookup", async () => {
    const name = `shore-${randomUUID().slice(0, 8)}`;
    const missing = await withProgram("getent", "exit 2");
    const present = await withProgram("getent", `echo '${name}:x:4100:4101::/home/${name}:/bin/sh'`);
    setTestEnv("PATH", missing);
    expect(String(await rejectionOf(characterUser(name)))).toBe(`CharacterUserError: tools.user names ${name}, but this system has no user by that name`);
    setTestEnv("PATH", present);
    const found = await characterUser(name);
    expect(found).toStrictEqual({ spec: name, uid: 4100, gid: 4101, name, home: `/home/${name}`, shell: "/bin/sh" });
    setTestEnv("PATH", missing);
    expect(await characterUser(name)).toBe(found);
  });
});

describe("the daemon's capabilities", () => {
  test("are read from its status, and unknown when it doesn't give both sets", () => {
    const status = "Name:\tbun\nCapInh:\t0000000000000000\nCapPrm:\t00000000000000e0\nCapEff:\t00000000000000c0\nCapBnd:\t000001ffffffffff\nCapAmb:\t0000000000000020\n";
    expect(capabilitySets(status)).toEqual({ effective: SETUID | SETGID, ambient: KILL });
    expect([capabilitySets("CapEff:\t00000000000000c0\n"), capabilitySets("CapAmb:\t0000000000000000\n"), capabilitySets("")]).toEqual([null, null, null]);
  });

  test.skipIf(!LINUX)("are this process's own by default", () => {
    const own = capabilitySets();
    expect(own).not.toBeNull();
    expect(own).toEqual(capabilitySets(readFileSync("/proc/self/status", "utf8")));
  });

  test("decide whether it can switch users, what it lacks for that, and whether it hands any on", () => {
    const sets = [null, { effective: SETUID | SETGID | KILL, ambient: 0n }, { effective: SETUID | KILL, ambient: 0n }, { effective: SETGID, ambient: KILL }];
    expect(sets.map((set) => missingCapabilities(set))).toEqual([["CAP_SETUID", "CAP_SETGID", "CAP_KILL"], [], ["CAP_SETGID"], ["CAP_SETUID", "CAP_KILL"]]);
    expect(sets.map((set) => canSwitchUser(set))).toEqual([false, true, false, false]);
    expect(sets.map((set) => hasAmbientCapabilities(set))).toEqual([false, false, false, true]);
  });

  test("that can't switch users are explained, on Linux and elsewhere", () => {
    expect(switchUserProblem(user(), { effective: SETUID | SETGID, ambient: 0n })).toBeUndefined();
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    try {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      expect(switchUserProblem(user({ spec: "ada" }), { effective: KILL, ambient: 0n })).toBe(
        "tools.user is ada, but the daemon cannot switch users: it needs CAP_SETUID and CAP_SETGID (and CAP_KILL to stop the character's commands), " +
          "and has CAP_SETUID, CAP_SETGID missing. In Docker, start the container as root with cap_add SETUID, SETGID and KILL; the image drops to its own user.",
      );
      Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
      expect(switchUserProblem(user({ spec: "ada" }), null)).toBe("tools.user (ada) needs Linux; this daemon runs on darwin");
    } finally {
      Object.defineProperty(process, "platform", required(platform));
    }
  });
});

describe("running as a character's user", () => {
  test("uses the setpriv on the PATH it is given, and says so when there is none", async () => {
    const tools = await withProgram("setpriv", "exit 0");
    expect(setprivFor(tools)).toBe(join(tools, "setpriv"));
    const failure = (() => {
      try {
        return setprivFor(join(tools, "nothing"));
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(CharacterUserError);
    expect((failure as Error).message).toBe("starting tools as another user, or without the daemon's capabilities, needs setpriv from util-linux, and it is not on PATH");
  });

  test("puts the user's own bin folders first on PATH, without repeats or empty entries", () => {
    expect(characterPath({ home: "/home/ada" }, "/usr/bin:/home/ada/.local/bin::/bin")).toBe("/home/ada/.local/bin:/home/ada/.bun/bin:/home/ada/.cargo/bin:/usr/bin:/bin");
    expect([characterPath({ home: undefined }, "/bin"), characterPath({ home: undefined }, ":"), characterPath({ home: undefined }, undefined)]).toEqual(["/bin", undefined, undefined]);
  });

  test("gets the runtime folder that belongs to it, and none that doesn't", async () => {
    const root = await folder("run-user");
    const me = userInfo().uid;
    await mkdir(join(root, String(me)));
    await mkdir(join(root, String(NOBODY)));
    expect(characterRuntimeDir({ uid: me }, root)).toBe(join(root, String(me)));
    expect([characterRuntimeDir({ uid: NOBODY }, root), characterRuntimeDir({ uid: NOBODY + 1 }, root), characterRuntimeDir({ uid: NOBODY + 1 })]).toEqual([undefined, undefined, undefined]);
    const files = await folder("run-user-file");
    await writeFile(join(files, String(me)), "");
    expect(characterRuntimeDir({ uid: me }, files)).toBeUndefined();
  });

  test("its environment has its own identity and only the daemon's locale and the variables it is given", () => {
    const daemonEnv = { PATH: "/usr/bin", HOME: "/root", USER: "root", LANG: "C.UTF-8", LANGUAGE: "en", TZ: "UTC", LC_ALL: "C", LC_TIME: "C", SECRET: "s", KEEP: "k", MISSING: undefined };
    expect(characterEnv(user({ spec: "ada", name: "ada", home: "/home/ada", shell: "/bin/zsh" }), daemonEnv, ["KEEP", "MISSING"])).toStrictEqual({
      LANG: "C.UTF-8", LANGUAGE: "en", TZ: "UTC", LC_ALL: "C", LC_TIME: "C", KEEP: "k",
      PATH: "/home/ada/.local/bin:/home/ada/.bun/bin:/home/ada/.cargo/bin:/usr/bin", HOME: "/home/ada", USER: "ada", LOGNAME: "ada", SHELL: "/bin/zsh",
    });
    expect(characterEnv(user(), {}, [])).toStrictEqual({});
  });
});
