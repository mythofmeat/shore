import { spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

import * as users from "../../src/tools/character_user.ts";
import type { CharacterUser } from "../../src/tools/character_user.ts";
import { setTestEnv } from "./env.ts";

const CAP_KILL = 1n << 5n;
const CAP_SETGID = 1n << 6n;
const CAP_SETUID = 1n << 7n;

export const CAN_SWITCH_USERS = { effective: CAP_SETUID | CAP_SETGID | CAP_KILL, ambient: 0n };

export const CANNOT_KILL = { effective: CAP_SETUID | CAP_SETGID, ambient: 0n };

export const WITH_AMBIENT = { effective: 0n, ambient: CAP_KILL };

export const NO_CAPABILITIES = { effective: 0n, ambient: 0n };

export function daemonCapabilities(sets: users.CapabilitySets | undefined): void {
  spyOn(users, "capabilitySets").mockReturnValue(sets);
}

export function ownUserAs(spec: string, home: string | undefined): CharacterUser {
  const user: CharacterUser = { spec, uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, name: userInfo().username, home, shell: undefined };
  spyOn(users, "characterUser").mockImplementation((asked) => asked === spec ? Promise.resolve(user) : Promise.reject(new users.CharacterUserError(`no user ${asked}`)));
  return user;
}

export interface Setpriv {
  path: string;
  runs: () => { pid: number; args: string[] }[];
  breaks: () => void;
}

export function standInSetpriv(dir: string): Setpriv {
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "setpriv.log");
  const path = join(dir, "setpriv");
  writeFileSync(path, [
    "#!/bin/sh",
    `printf '%s\\0' "$$" "$@" >> '${log}'`,
    `printf '\\1' >> '${log}'`,
    "while [ \"$#\" -gt 0 ] && [ \"$1\" != \"--\" ]; do shift; done",
    "shift",
    "exec \"$@\"",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  setTestEnv("PATH", `${dir}:${process.env["PATH"] ?? ""}`);
  return {
    path,
    breaks: () => {
      writeFileSync(path, "#!/nonexistent/sh\n");
    },
    runs: () => existsSync(log)
      ? readFileSync(log, "utf8").split("\u0001").filter((run) => run !== "").map((run) => {
        const [pid = "", ...args] = run.split("\0").slice(0, -1);
        return { pid: Number(pid), args };
      })
      : [],
  };
}
