import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCli } from "../../src/cli/main.ts";
import type { CommandSpec } from "../../src/cli/spec.ts";
import type { Env, Terminal } from "../../src/cli/terminal.ts";
import { startDaemon, type RunningDaemon } from "../../src/daemon/run.ts";
import { required } from "../../src/util/required.ts";
import { PROMPT_LIST_TOML } from "./prompt_list.ts";
import { signedInCli } from "./signed_in.ts";
import { testRunRoot } from "./tmp.ts";

export interface Captured extends Terminal {
  stdout: string;
  stderr: string;
}

export interface Typing {
  readonly input?: string;
  readonly secrets?: readonly string[];
  readonly inTerminal?: boolean;
  readonly outTerminal?: boolean;
  readonly errTerminal?: boolean;
  readonly interrupt?: boolean;
}

export function cliHome(): Record<string, string> {
  const root = mkdtempSync(join(testRunRoot(), "cli-home-"));
  return {
    HOME: root,
    SHORE_CONFIG_DIR: join(root, "config"),
    SHORE_DATA_DIR: join(root, "data"),
    SHORE_RUNTIME_DIR: join(root, "run"),
    SHORE_CACHE_DIR: join(root, "cache"),
  };
}

export function captured(env: Env, typing: Typing = {}): Captured {
  const secrets = [...(typing.secrets ?? [])];
  const terminal: Captured = {
    env,
    outIsTerminal: typing.outTerminal ?? false,
    errIsTerminal: typing.errTerminal ?? false,
    inIsTerminal: typing.inTerminal ?? false,
    stdout: "",
    stderr: "",
    out: (text) => {
      terminal.stdout += text;
    },
    err: (text) => {
      terminal.stderr += text;
    },
    readInput: async () => typing.input ?? "",
    readLine: async () => (typing.input ?? "").split("\n")[0] ?? "",
    readInterruptible: async () => (typing.interrupt === true ? undefined : ((typing.input ?? "").split("\n")[0] ?? "")),
    readSecret: async (prompt) => {
      terminal.stderr += prompt;
      const next = secrets.shift();
      if (next === undefined) throw new Error("nothing more was typed");
      return next;
    },
  };
  return terminal;
}

export async function shore(argv: readonly string[], env: Env, typing: Typing = {}, root?: CommandSpec): Promise<{ code: number; stdout: string; stderr: string }> {
  const terminal = captured(env, typing);
  const code = await runCli(argv, terminal, root);
  return { code, stdout: terminal.stdout, stderr: terminal.stderr };
}

export interface CliDaemon {
  readonly origin: string;
  readonly token: string;
  readonly env: Record<string, string>;
  readonly daemon: RunningDaemon;
  stop(): Promise<void>;
}

export function signInFile(env: Readonly<Record<string, string>>, origin: string, token: string): void {
  const config = required(env["SHORE_CONFIG_DIR"]);
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "sign-ins.toml"), `${JSON.stringify(origin)} = ${JSON.stringify(token)}\n`);
}

export async function cliDaemon(options: { signedIn?: boolean } = {}): Promise<CliDaemon> {
  const root = mkdtempSync(join(testRunRoot(), "cli-daemon-"));
  const configDir = join(root, "config");
  for (const name of ["ada", "bo"]) {
    const workspace = join(configDir, "characters", name, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "SOUL.md"), `# ${name}\n`);
  }
  const configPath = join(configDir, "shore.toml");
  writeFileSync(configPath, `[chat]\nmodel = "anthropic:claude-opus-4-8"\nmax_retries = 0\n[providers.anthropic]\napi_key_env = "SHORE_TEST_KEY"\n${PROMPT_LIST_TOML}[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
  const daemon = await startDaemon({
    argv: ["--config", configPath, "--addr", "127.0.0.1:0"],
    env: {
      XDG_CONFIG_HOME: join(root, "xdg-config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"),
      XDG_RUNTIME_DIR: join(root, "runtime"), HOME: root, SHORE_TEST_KEY: "sk-test",
    },
    providers: {},
    instancesPath: join(root, "instances.json"), watchConfig: false, autoDiscovery: false,
  });
  const origin = required(daemon.web).origin;
  const token = options.signedIn === false ? "" : await signedInCli(origin);
  const env = { ...cliHome(), SHORE_ADDR: origin };
  if (token !== "") signInFile(env, origin, token);
  return {
    origin, token, env, daemon,
    stop: async () => {
      daemon.stop();
      await daemon.done;
    },
  };
}
