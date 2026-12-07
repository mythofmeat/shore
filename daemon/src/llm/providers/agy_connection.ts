import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { KeyedMutex } from "../../util/keyed_mutex.ts";
import { AcpClient, AcpError } from "../acp/client.ts";
import { spawnAcp } from "../acp/process.ts";
import type { AcpConfigOption, AcpStart, AcpWire, InitializeResult, SessionResult } from "../acp/types.ts";
import { describeError } from "../errors.ts";
import { shoreLog } from "../../log.ts";
import { AGY_LOGIN_FINISH_WITHIN_MS, agyLogin, type AgyLogin } from "./agy_login.ts";
import { AgyToolDesk, agyMcpConfig, agyToolsUrl, serveAgyTools, type AgyServe } from "./agy_mcp.ts";
import { AGY_AGENT, AGY_CLEAN_UNUSED, AGY_MIN_VERSION, AGY_USAGE, agentFile, agyCleanCommand, agyCommand, agyEnvironment, agyLoginCommand, agyPaths, agyRoot, readAgy, runAgy, versionAtLeast, type AgyPaths, type AgyRead, type AgyRun } from "./agy_profile.ts";
import { AGY_SIGNED_OUT, agyAccountOf, type AgyAccount } from "./agy_usage.ts";

const INITIALIZE = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "shore", version: "1" },
};
const AUTHENTICATION_REQUIRED = -32000;

export const AGY_ANSWER_WITHIN_MS = 30_000;
const AGENT_REFUSED = `Agent "${AGY_AGENT}" not found`;

export class AgyUnavailable extends Error {
  readonly kind = "launch_failed" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgyUnavailable";
  }
}

export interface AgyConnectionDeps {
  start?: AcpStart;
  root?: () => string;
  env?: () => Record<string, string | undefined>;
  answerWithinMs?: number;
  signInWithinMs?: number;
  run?: AgyRun;
  read?: AgyRead;
  serve?: AgyServe;
}

export interface AgySessionSpec {
  systemPrompt: string;
  tools: readonly string[];
  mcp?: boolean;
  cwd?: string | undefined;
}

export interface AgySession {
  client: AcpClient;
  session: SessionResult;
}

async function writtenSince(path: string, from: number): Promise<string> {
  try {
    return await Bun.file(path).slice(from).text();
  } catch {
    return "";
  }
}

export class AgyConnection {
  readonly #start: AcpStart;
  readonly #root: () => string;
  readonly #env: () => Record<string, string | undefined>;
  readonly #answerWithinMs: number;
  readonly #signInWithinMs: number;
  readonly #run: AgyRun;
  readonly #read: AgyRead;
  readonly #serve: AgyServe;
  readonly tools = new AgyToolDesk();
  #toolsUrl: string | undefined;
  readonly #creating = new KeyedMutex();
  readonly #held = new Map<string, AgySession>();
  #live: Promise<AcpClient> | undefined;
  #cleaning: Promise<void> = Promise.resolve();

  constructor(deps: AgyConnectionDeps = {}) {
    this.#start = deps.start ?? spawnAcp;
    this.#root = deps.root ?? agyRoot;
    this.#env = deps.env ?? agyEnvironment;
    this.#answerWithinMs = deps.answerWithinMs ?? AGY_ANSWER_WITHIN_MS;
    this.#signInWithinMs = deps.signInWithinMs ?? AGY_LOGIN_FINISH_WITHIN_MS;
    this.#run = deps.run ?? runAgy;
    this.#read = deps.read ?? readAgy;
    this.#serve = deps.serve ?? serveAgyTools;
  }

  #spawn(command: string[], paths: AgyPaths): AcpWire {
    try {
      return this.#start({ command, cwd: paths.cwd, env: this.#env() });
    } catch (error) {
      throw new AgyUnavailable(`agy could not be started (${describeError(error)}). Install the Antigravity CLI and put agy on the daemon's PATH`, { cause: error });
    }
  }

  async login(): Promise<AgyLogin> {
    const paths = this.paths;
    mkdirSync(paths.profile, { recursive: true });
    mkdirSync(paths.cwd, { recursive: true });
    const login = await agyLogin(this.#spawn(agyLoginCommand(paths), paths), this.#answerWithinMs, this.#signInWithinMs);
    return {
      url: login.url,
      close: login.close,
      submit: async (code) => {
        await login.submit(code);
        this.close();
      },
    };
  }

  async account(): Promise<AgyAccount> {
    const home = this.paths.home;
    mkdirSync(home, { recursive: true });
    return agyAccountOf(await this.#read(AGY_USAGE, { ...this.#env(), HOME: home }));
  }

  client(): Promise<AcpClient> {
    if (this.#live === undefined) {
      const opening = this.#open();
      const forget = (): void => {
        this.#live = undefined;
      };
      this.#live = opening;
      opening.then((client) => client.finished).then(forget, forget);
    }
    return this.#live;
  }

  get paths(): AgyPaths {
    return agyPaths(this.#root());
  }

  close(): void {
    void this.#live?.then((client) => {
      client.close();
    }, () => undefined);
  }

  async load(sessionId: string, cwd?: string): Promise<AgySession> {
    const client = await this.client();
    const held = this.#held.get(sessionId);
    if (held?.client === client) return held;
    const session = await this.request<SessionResult>(client, "session/load", { sessionId, cwd: cwd ?? this.paths.cwd, mcpServers: [] });
    const loaded: AgySession = { client, session: { ...session, sessionId } };
    this.#held.set(sessionId, loaded);
    return loaded;
  }

  async configure(opened: AgySession, configId: string, value: string | undefined): Promise<void> {
    const { client, session } = opened;
    const current = session.configOptions?.find((option) => option.id === configId)?.currentValue;
    if (value === undefined || value === current) return;
    const changed = await this.request<{ configOptions?: AcpConfigOption[] }>(client, "session/set_config_option", { sessionId: session.sessionId, configId, value });
    if (changed.configOptions !== undefined) session.configOptions = changed.configOptions;
  }

  end(sessionId: string): void {
    const held = this.#held.get(sessionId);
    this.#held.delete(sessionId);
    const closed = held === undefined ? Promise.resolve() : this.request(held.client, "session/close", { sessionId }).then(() => undefined, () => undefined);
    void this.#clean(agyCleanCommand(sessionId), closed);
  }

  #clean(command: string[] | undefined, after: Promise<void> = Promise.resolve()): Promise<void> {
    if (command === undefined) return this.#cleaning;
    const env = { ...this.#env(), HOME: this.paths.home };
    this.#cleaning = Promise.all([after, this.#cleaning]).then(async () => {
      await this.#run(command, env);
    }).catch((error: unknown) => {
      shoreLog.warn(`agy: could not have agy remove conversations it has stored (${describeError(error)}); they stay in ${this.paths.profile}`);
    });
    return this.#cleaning;
  }

  async request<T>(client: AcpClient, method: string, params: unknown): Promise<T> {
    let late: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<never>((_resolve, reject) => {
      late = setTimeout(() => {
        client.close();
        reject(new AgyUnavailable(`agy did not answer Shore's ${method} request, so Shore stopped it and will start it again when it is next needed. agy's log is at ${this.paths.log}`));
      }, this.#answerWithinMs);
    });
    try {
      return await Promise.race([client.request<T>(method, params), silence]);
    } finally {
      clearTimeout(late);
    }
  }

  async session(spec: AgySessionSpec): Promise<AgySession> {
    const client = await this.client();
    const paths = agyPaths(this.#root());
    return await this.#creating.withKey(AGY_AGENT, async () => {
      writeFileSync(paths.agentFile, agentFile(spec.systemPrompt, spec.tools, spec.mcp));
      const logged = Bun.file(paths.log).size;
      const session = await this.request<SessionResult>(client, "session/new", { cwd: spec.cwd ?? paths.cwd, mcpServers: [] }).catch((error: unknown) => {
        if (error instanceof AcpError && error.code === AUTHENTICATION_REQUIRED) {
          throw new AgyUnavailable(`${AGY_SIGNED_OUT}. Sign in with \`shore provider auth login agy\``, { cause: error });
        }
        throw error;
      });
      if ((await writtenSince(paths.log, logged)).includes(AGENT_REFUSED)) {
        throw new AgyUnavailable("agy did not accept the agent file Shore wrote for it, so the turn was not sent. This agy version may be one Shore does not work with yet");
      }
      const opened: AgySession = { client, session };
      this.#held.set(session.sessionId, opened);
      return opened;
    });
  }

  async #open(): Promise<AcpClient> {
    const paths = agyPaths(this.#root());
    mkdirSync(dirname(paths.agentFile), { recursive: true });
    mkdirSync(paths.cwd, { recursive: true });
    rmSync(paths.log, { force: true });
    this.#toolsUrl ??= agyToolsUrl(this.tools, this.#serve);
    writeFileSync(paths.mcpConfig, agyMcpConfig(this.#toolsUrl));
    const client = new AcpClient(this.#spawn(agyCommand(paths), paths));
    const hello = await this.request<InitializeResult>(client, "initialize", INITIALIZE);
    const version = hello.agentInfo?.version ?? "0";
    if (!versionAtLeast(version, AGY_MIN_VERSION)) {
      client.close();
      throw new AgyUnavailable(`agy ${version} is older than ${AGY_MIN_VERSION}, the oldest version Shore works with. Update agy`);
    }
    await this.#clean(AGY_CLEAN_UNUSED);
    return client;
  }
}

let shared: AgyConnection | undefined;

export function sharedAgyConnection(): AgyConnection {
  shared ??= new AgyConnection();
  return shared;
}

export function closeAgy(): void {
  shared?.close();
}
