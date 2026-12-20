import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AcpCommand } from "../../src/llm/acp/types.ts";
import { AgyConnection, type AgyConnectionDeps } from "../../src/llm/providers/agy_connection.ts";
import { agyPaths, type AgyOutput } from "../../src/llm/providers/agy_profile.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../../src/testing/fake_acp_agent.ts";
import { agyOnPath, fakeLogin, noAgyRuns, noAgyServe, type FakeLogin } from "./agy.ts";

export const AGY_TOKEN = join(".gemini", "antigravity-cli", "antigravity-oauth-token");
export const AGY_CACHE = join(".gemini", "antigravity-cli", "cache");
export const AGY_SIGN_IN_LINK = "https://accounts.google.test/o/oauth2/auth?client_id=stand-in";
export const IN_THE_KEYRING = "4/keyring";

export function signAgyIn(home: string, email?: string, beside: readonly string[] = []): void {
  mkdirSync(join(home, AGY_CACHE), { recursive: true });
  writeFileSync(join(home, AGY_TOKEN), JSON.stringify({ token: { access_token: `made up for ${email ?? "nobody"}` }, ...(email === undefined ? {} : { id_token_email: email }) }));
  for (const file of beside) writeFileSync(join(home, AGY_CACHE, file), `of ${email ?? "nobody"}`);
}

export function agyTokenIn(home: string): string | undefined {
  try {
    const { id_token_email: email, token } = JSON.parse(readFileSync(join(home, AGY_TOKEN), "utf8")) as { id_token_email?: string; token: { access_token: string } };
    return email ?? token.access_token;
  } catch {
    return undefined;
  }
}

export interface StandInAgy {
  connection: AgyConnection;
  agent: FakeAcp;
  home: string;
  signIns: { login: FakeLogin; command: AcpCommand }[];
  startedAs: (string | undefined)[];
  read: (string | undefined)[];
  usage: Map<string, AgyOutput>;
}

export function usageLeft(percent: number): AgyOutput {
  return { code: 0, out: `Gemini Models\tWeekly Limit Remaining\t${String(percent)}%\t2026-12-28T04:39:11Z\n`, err: "" };
}

const SIGNED_OUT: AgyOutput = { code: 1, out: "", err: "Error: Please sign in to view account usage.\n" };

function signingIn(folder: string): FakeLogin {
  const login = fakeLogin();
  login.say("Open this link in a browser to log in with Google:", AGY_SIGN_IN_LINK);
  login.wire.write = (code) => {
    login.wrote.push(code);
    const email = /^4\/(\S+@\S+)$/.exec(code)?.[1];
    if (email === undefined && code !== IN_THE_KEYRING && code !== "4/nameless") {
      login.say("login failed: invalid_grant");
      login.exit(1);
      return;
    }
    if (code !== IN_THE_KEYRING) signAgyIn(dirname(folder), email, ["onboarding.json"]);
    login.exit(0);
  };
  return login;
}

export function standInAgy(root: string, script: FakeAcpScript = {}, deps: Partial<AgyConnectionDeps> = {}): StandInAgy {
  const { home } = agyPaths(root);
  const agent = fakeAcp(script);
  const stand: StandInAgy = {
    agent, home, signIns: [], startedAs: [], read: [], usage: new Map(),
    connection: new AgyConnection({
      agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, env: () => ({ PATH: "/usr/bin", HOME: "/home/ada" }),
      start: (command) => {
        const at = command.command.indexOf("--login");
        if (at === -1) {
          stand.startedAs.push(agyTokenIn(home));
          return agent.start(command);
        }
        const login = signingIn(String(command.command[command.command.indexOf("--gemini-dir") + 1]));
        stand.signIns.push({ login, command });
        return login.wire;
      },
      read: (_command, env) => {
        const email = agyTokenIn(String(env["HOME"]));
        stand.read.push(email);
        return Promise.resolve(email === undefined ? SIGNED_OUT : stand.usage.get(email) ?? usageLeft(77));
      },
      ...deps,
    }),
  };
  return stand;
}
