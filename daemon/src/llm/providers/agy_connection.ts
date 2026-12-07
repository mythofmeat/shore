import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { KeyedMutex } from "../../util/keyed_mutex.ts";
import { AcpClient, AcpError } from "../acp/client.ts";
import { spawnAcp } from "../acp/process.ts";
import type { AcpConfigOption, AcpStart, AcpWire, InitializeResult, SessionResult } from "../acp/types.ts";
import { describeError } from "../errors.ts";
import { shoreLog } from "../../log.ts";
import { hasAmbientCapabilities } from "../../tools/character_user.ts";
import { AGY_PATH_ENV, agyExecutable, agyVersionReader, installedAgy, withoutCapabilities, type AgyLocation } from "./agy_executable.ts";
import { AGY_LOGIN_FINISH_WITHIN_MS, agyLogin, type AgyLogin } from "./agy_login.ts";
import { AgyToolDesk, agyMcpConfig, agyToolServer, serveAgyTools, type AgyServe, type AgyToolServer } from "./agy_mcp.ts";
import { AGY_AGENT, AGY_MIN_VERSION, agentFile, agyCleanCommand, agyCleanUnusedCommand, agyCommand, agyDataRoot, agyEnvironment, agyLoginCommand, agyPaths, agyRoot, agyUsageCommand, moveAgyState, readAgy, runAgy, versionAtLeast, type AgyPaths, type AgyRead, type AgyRun } from "./agy_profile.ts";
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

export interface AgyLocator {
  installed: () => Promise<string | undefined>;
  executable: () => Promise<string>;
}

export interface AgyConnectionDeps {
  agy?: AgyLocator;
  ambient?: () => boolean;
  start?: AcpStart;
  root?: () => string;
  data?: () => string;
  env?: () => Record<string, string | undefined>;
  answerWithinMs?: number;
  signInWithinMs?: number;
  run?: AgyRun;
  read?: AgyRead;
  serve?: AgyServe;
}

export interface AgySessionSpec {
  systemPrompt: string;
  mcp?: boolean;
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
  readonly #data: () => string;
  #moved = false;
  readonly #env: () => Record<string, string | undefined>;
  readonly #answerWithinMs: number;
  readonly #signInWithinMs: number;
  readonly #run: AgyRun;
  readonly #read: AgyRead;
  readonly #serve: AgyServe;
  readonly #locator: AgyLocator;
  readonly #ambient: () => boolean;
  #agy: Promise<string> | undefined;
  readonly tools = new AgyToolDesk();
  #served: AgyToolServer | undefined;
  readonly #creating = new KeyedMutex();
  readonly #held = new Map<string, AgySession>();
  #live: Promise<AcpClient> | undefined;
  #cleaning: Promise<void> = Promise.resolve();

  constructor(deps: AgyConnectionDeps = {}) {
    this.#start = deps.start ?? spawnAcp;
    this.#root = deps.root ?? agyRoot;
    this.#data = deps.data ?? deps.root ?? agyDataRoot;
    this.#env = deps.env ?? agyEnvironment;
    this.#answerWithinMs = deps.answerWithinMs ?? AGY_ANSWER_WITHIN_MS;
    this.#signInWithinMs = deps.signInWithinMs ?? AGY_LOGIN_FINISH_WITHIN_MS;
    this.#run = deps.run ?? runAgy;
    this.#read = deps.read ?? readAgy;
    this.#serve = deps.serve ?? serveAgyTools;
    this.#ambient = deps.ambient ?? hasAmbientCapabilities;
    const location = (): AgyLocation => {
      const home = this.paths.home;
      mkdirSync(home, { recursive: true });
      return { root: this.#root(), version: agyVersionReader({ ...this.#env(), HOME: home }, this.#read, this.#ambient) };
    };
    this.#locator = deps.agy ?? { installed: () => installedAgy(location()), executable: () => agyExecutable(location()) };
  }

  #located(): Promise<string> {
    if (this.#agy === undefined) {
      this.#agy = this.#locator.executable().catch((error: unknown) => {
        this.#agy = undefined;
        throw new AgyUnavailable(describeError(error), { cause: error });
      });
    }
    return this.#agy;
  }

  #bare(command: string[]): string[] {
    try {
      return withoutCapabilities(command, this.#env()["PATH"], this.#ambient());
    } catch (error) {
      throw new AgyUnavailable(describeError(error), { cause: error });
    }
  }

  #spawn(command: string[], paths: AgyPaths): AcpWire {
    const bare = this.#bare(command);
    try {
      return this.#start({ command: bare, cwd: paths.cwd, env: this.#env() });
    } catch (error) {
      this.#agy = undefined;
      throw new AgyUnavailable(`agy could not be started from ${String(command[0])} (${describeError(error)}). Set ${AGY_PATH_ENV} to run an agy you installed yourself`, { cause: error });
    }
  }

  async login(): Promise<AgyLogin> {
    const paths = this.paths;
    mkdirSync(paths.profile, { recursive: true });
    mkdirSync(paths.cwd, { recursive: true });
    const login = await agyLogin(this.#spawn(agyLoginCommand(await this.#located(), paths), paths), this.#answerWithinMs, this.#signInWithinMs);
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
    return agyAccountOf(await this.#read(this.#bare(agyUsageCommand(await this.#located())), { ...this.#env(), HOME: home }));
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
    const root = this.#root();
    const data = this.#data();
    if (!this.#moved) {
      this.#moved = true;
      try {
        moveAgyState(root, data);
      } catch (error) {
        shoreLog.warn(`agy: could not move agy's sign-in and its sessions from ${root} to ${data} (${describeError(error)}); agy starts afresh in ${data}, so sign it in again`);
      }
    }
    return agyPaths(root, data);
  }

  tidy(): Promise<void> {
    return existsSync(this.paths.profile) ? this.#clean(agyCleanUnusedCommand) : Promise.resolve();
  }

  close(): void {
    this.#served?.close();
    this.#served = undefined;
    void this.#live?.then((client) => {
      client.close();
    }, () => undefined);
  }

  async load(sessionId: string, spec: AgySessionSpec): Promise<AgySession> {
    const client = await this.client();
    const held = this.#held.get(sessionId);
    if (held?.client === client) return held;
    const paths = this.paths;
    return await this.#creating.withKey(AGY_AGENT, async () => {
      writeFileSync(paths.agentFile, agentFile(spec.systemPrompt, spec.mcp));
      const session = await this.request<SessionResult>(client, "session/load", { sessionId, cwd: paths.cwd, mcpServers: [] });
      const loaded: AgySession = { client, session: { ...session, sessionId } };
      this.#held.set(sessionId, loaded);
      return loaded;
    });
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
    void this.#clean((agy) => agyCleanCommand(agy, sessionId), closed);
  }

  #clean(cleaning: (agy: string) => string[] | undefined, after: Promise<void> = Promise.resolve()): Promise<void> {
    const env = { ...this.#env(), HOME: this.paths.home };
    this.#cleaning = Promise.all([after, this.#cleaning]).then(async () => {
      const agy = await (this.#agy ?? this.#locator.installed());
      const command = agy === undefined ? undefined : cleaning(agy);
      if (command !== undefined) await this.#run(this.#bare(command), env);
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
    const paths = this.paths;
    return await this.#creating.withKey(AGY_AGENT, async () => {
      writeFileSync(paths.agentFile, agentFile(spec.systemPrompt, spec.mcp));
      const logged = Bun.file(paths.log).size;
      const session = await this.request<SessionResult>(client, "session/new", { cwd: paths.cwd, mcpServers: [] }).catch((error: unknown) => {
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
    const paths = this.paths;
    mkdirSync(dirname(paths.agentFile), { recursive: true });
    mkdirSync(paths.cwd, { recursive: true });
    rmSync(paths.log, { force: true });
    this.#served ??= agyToolServer(this.tools, this.#serve);
    writeFileSync(paths.mcpConfig, agyMcpConfig(this.#served.url));
    const client = new AcpClient(this.#spawn(agyCommand(await this.#located(), paths), paths));
    const hello = await this.request<InitializeResult>(client, "initialize", INITIALIZE);
    const version = hello.agentInfo?.version ?? "0";
    if (!versionAtLeast(version, AGY_MIN_VERSION)) {
      client.close();
      throw new AgyUnavailable(`agy ${version} is older than ${AGY_MIN_VERSION}, the oldest version Shore works with. Update agy`);
    }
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
