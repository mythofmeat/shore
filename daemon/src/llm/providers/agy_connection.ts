import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveShoreDirs } from "../../config/dirs.ts";
import { selfLauncherDir } from "../../tools/self_desk.ts";

import { KeyedMutex } from "../../util/keyed_mutex.ts";
import { AcpClient, AcpError } from "../acp/client.ts";
import { spawnAcp } from "../acp/process.ts";
import type { AcpConfigOption, AcpStart, AcpWire, InitializeResult, SessionResult } from "../acp/types.ts";
import { describeError } from "../errors.ts";
import { shoreLog } from "../../log.ts";
import { hasAmbientCapabilities } from "../../tools/character_user.ts";
import { agyProfileIn, AgyAccounts, isSignedIn, type AgyLoginState } from "./agy_accounts.ts";
import { AGY_PATH_ENV, agyExecutable, agyVersionReader, downloadedAgyPath, installedAgy, updatedAgy, withoutCapabilities, type AgyLocation } from "./agy_executable.ts";
import { agyRetryNotice } from "./agy_log.ts";
import { AGY_LOGIN_FINISH_WITHIN_MS, agyLogin, type AgyLogin } from "./agy_login.ts";
import { AGY_HOOK_PATH, AgyHookDesk, agyHookCommand, agyHooksFile } from "./agy_hooks.ts";
import { AgyToolDesk, agyMcpConfig, agyToolServer, serveAgyTools, type AgyServe, type AgyToolServer } from "./agy_mcp.ts";
import { AGY_TOOLS } from "./agy_tools.ts";
import { AGY_AGENT, AGY_MIN_VERSION, agentFile, agyBrain, agyCleanCommand, agyCleanUnusedCommand, agyCommand, agyDataRoot, agyEnvironment, agyLoginCommand, agyPaths, agyRoot, agyStrayBrains, agyUsageCommand, moveAgyState, readAgy, runAgy, versionAtLeast, type AgyPaths, type AgyRead, type AgyRun } from "./agy_profile.ts";
import { AGY_SIGNED_OUT, agyAccountOf, type AgyAccount } from "./agy_usage.ts";

const INITIALIZE = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "shore", version: "1" },
};
const AUTHENTICATION_REQUIRED = -32000;
const SERVER = "server";
const COMMAND = "command";

export const AGY_ANSWER_WITHIN_MS = 30_000;
export const AGY_IDLE_STOP_MS = 600_000;
export const AGY_LOG_READ_EVERY_MS = 1000;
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
  updated: (stop?: AbortSignal) => Promise<string | undefined>;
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
  idleStopMs?: number;
  logReadEveryMs?: number;
  run?: AgyRun;
  read?: AgyRead;
  serve?: AgyServe;
  shore?: () => string;
}

export interface AgySessionSpec {
  systemPrompt: string;
  tools?: readonly string[];
  mcp?: boolean;
  cwd?: string;
}

export interface AgySession {
  client: AcpClient;
  session: SessionResult;
}

export interface AgySigningIn extends AgyLogin {
  staging: string;
}

export interface AgyLogins {
  readonly logins: readonly AgyLoginState[];
  readonly running: number;
  signIn: () => Promise<AgySigningIn>;
  add: (staging: string, name?: string) => Promise<string>;
  renew: (id: string, staging: string) => Promise<void>;
  use: (id: string) => number;
  rename: (id: string, name: string) => void;
  remove: (id: string, instead?: string) => Promise<void>;
  restart: () => void;
}

async function writtenSince(path: string, from: number): Promise<string> {
  try {
    return await Bun.file(path).slice(from).text();
  } catch {
    return "";
  }
}

export class AgyConnection implements AgyLogins {
  readonly #start: AcpStart;
  readonly #root: () => string;
  readonly #data: () => string;
  #moved = false;
  readonly #env: () => Record<string, string | undefined>;
  readonly #answerWithinMs: number;
  readonly #signInWithinMs: number;
  readonly #idleStopMs: number;
  readonly #logReadEveryMs: number;
  readonly #run: AgyRun;
  readonly #read: AgyRead;
  readonly #serve: AgyServe;
  readonly #locator: AgyLocator;
  readonly #ambient: () => boolean;
  readonly #shore: () => string;
  #agy: Promise<string> | undefined;
  readonly tools = new AgyToolDesk();
  readonly hooks = new AgyHookDesk();
  #served: AgyToolServer | undefined;
  readonly #creating = new KeyedMutex();
  readonly #profile = new KeyedMutex();
  readonly #held = new Map<string, AgySession>();
  #live: Promise<AcpClient> | undefined;
  #accounts: AgyAccounts | undefined;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #turns = 0;
  #faulty = false;
  #cleaning: Promise<void> = Promise.resolve();
  readonly #watchers = new Set<(notice: string) => void>();
  #reading: ReturnType<typeof setInterval> | undefined;
  #logged = Number.POSITIVE_INFINITY;
  #relayed: Promise<void> = Promise.resolve();

  constructor(deps: AgyConnectionDeps = {}) {
    this.#start = deps.start ?? spawnAcp;
    this.#root = deps.root ?? agyRoot;
    this.#data = deps.data ?? deps.root ?? agyDataRoot;
    this.#env = deps.env ?? agyEnvironment;
    this.#answerWithinMs = deps.answerWithinMs ?? AGY_ANSWER_WITHIN_MS;
    this.#signInWithinMs = deps.signInWithinMs ?? AGY_LOGIN_FINISH_WITHIN_MS;
    this.#idleStopMs = deps.idleStopMs ?? AGY_IDLE_STOP_MS;
    this.#logReadEveryMs = deps.logReadEveryMs ?? AGY_LOG_READ_EVERY_MS;
    this.#run = deps.run ?? runAgy;
    this.#read = deps.read ?? readAgy;
    this.#serve = deps.serve ?? serveAgyTools;
    this.#ambient = deps.ambient ?? hasAmbientCapabilities;
    this.#shore = deps.shore ?? (() => join(selfLauncherDir(resolveShoreDirs().cache), "shore"));
    const location = (): AgyLocation => {
      const home = this.paths.home;
      mkdirSync(home, { recursive: true });
      return { root: this.#root(), version: agyVersionReader({ ...this.#env(), HOME: home }, this.#read, this.#ambient) };
    };
    this.#locator = deps.agy ?? { installed: () => installedAgy(location()), executable: () => agyExecutable(location()), updated: (stop) => updatedAgy(location(), stop) };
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

  #spawn(command: string[], env = this.#env(), started = command): AcpWire {
    try {
      return this.#start({ command: started, cwd: this.paths.cwd, env });
    } catch (error) {
      this.#agy = undefined;
      throw new AgyUnavailable(`agy could not be started from ${String(command[0])} (${describeError(error)}). Set ${AGY_PATH_ENV} to run an agy you installed yourself`, { cause: error });
    }
  }

  get accounts(): AgyAccounts {
    const { home } = this.paths;
    this.#accounts ??= new AgyAccounts(home, this.#data());
    return this.#accounts;
  }

  get logins(): readonly AgyLoginState[] {
    const { logins } = this.accounts;
    if (this.#turns > 0 || !logins.some((login) => login.next)) return logins;
    return logins.map((login) => ({ ...login, inUse: login.next, next: false }));
  }

  async signIn(): Promise<AgySigningIn> {
    const staging = this.accounts.staging();
    const profile = agyProfileIn(staging);
    mkdirSync(profile);
    mkdirSync(this.paths.cwd, { recursive: true });
    try {
      const command = agyLoginCommand(await this.#located(), profile);
      const wire = this.#spawn(command, { ...this.#env(), HOME: staging }, this.#bare(command));
      return { ...(await agyLogin(wire, this.#answerWithinMs, this.#signInWithinMs)), staging };
    } catch (error) {
      rmSync(staging, { recursive: true });
      throw error;
    }
  }

  async add(staging: string, name?: string): Promise<string> {
    const id = await this.#profile.withKey(COMMAND, () => Promise.resolve(this.accounts.add(staging, name)));
    this.#restartIfDue();
    return id;
  }

  async renew(id: string, staging: string): Promise<void> {
    await this.#profile.withKey(COMMAND, () => Promise.resolve(this.accounts.renew(id, staging)));
    this.#restartIfDue();
  }

  get running(): number {
    return this.#turns;
  }

  use(id: string): number {
    this.accounts.choose(id);
    this.#restartIfDue();
    return this.accounts.waiting ? this.#turns : 0;
  }

  rename(id: string, name: string): void {
    this.accounts.rename(id, name);
  }

  async remove(id: string, instead?: string): Promise<void> {
    const removed = (): Promise<void> => this.#profile.withKey(COMMAND, () => Promise.resolve(this.accounts.remove(id, instead)));
    if (id !== this.accounts.using) return await removed();
    this.restart();
    await this.#profile.withKey(SERVER, removed);
  }

  begin(): void {
    this.#turns += 1;
  }

  over(): void {
    this.#turns -= 1;
    this.#restartIfDue();
  }

  #restartIfDue(): void {
    if (this.#turns === 0 && (this.#faulty || this.accounts.waiting)) this.restart();
  }

  #restartWhenFree(): void {
    this.#faulty = true;
    this.#restartIfDue();
  }

  async account(id?: string): Promise<AgyAccount> {
    const command = this.#bare(agyUsageCommand(await this.#located()));
    return await this.#profile.withKey(COMMAND, async () => {
      const home = id === undefined ? this.paths.home : this.accounts.homeOf(id);
      if (id !== undefined && !isSignedIn(home)) return { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] };
      mkdirSync(home, { recursive: true });
      return agyAccountOf(await this.#read(command, { ...this.#env(), HOME: home }));
    });
  }

  client(): Promise<AcpClient> {
    if (this.#live === undefined) {
      const opening = this.#open();
      const forget = (): void => {
        if (this.#live === opening) this.#live = undefined;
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
    const paths = this.paths;
    if (!existsSync(paths.profile)) return Promise.resolve();
    return this.#clean(agyCleanUnusedCommand, Promise.resolve(), () => {
      for (const sessionId of agyStrayBrains(paths)) if (!this.#held.has(sessionId)) this.#forgetBrain(paths, sessionId);
    });
  }

  async update(stop?: AbortSignal): Promise<void> {
    if (!existsSync(downloadedAgyPath(this.#root()))) return;
    try {
      const version = await this.#locator.updated(stop);
      if (version !== undefined) shoreLog.info(`agy: downloaded agy ${version}; Shore runs it the next time it starts agy`);
    } catch (error) {
      shoreLog.warn(`agy: could not look for a newer agy, so Shore keeps the one it has: ${describeError(error)}`);
    }
  }

  watch(report: (notice: string) => void): () => void {
    this.#watchers.add(report);
    if (this.#reading === undefined) {
      this.#logged = Bun.file(this.paths.log).size;
      this.#reading = setInterval(() => {
        void this.relay();
      }, this.#logReadEveryMs);
      this.#reading.unref();
    }
    return () => {
      this.#watchers.delete(report);
      if (this.#watchers.size > 0) return;
      clearInterval(this.#reading);
      this.#reading = undefined;
    };
  }

  relay(): Promise<void> {
    this.#relayed = this.#relayed.then(() => this.#relay());
    return this.#relayed;
  }

  async #relay(): Promise<void> {
    const path = this.paths.log;
    this.#logged = Math.min(this.#logged, Bun.file(path).size);
    const written = await writtenSince(path, this.#logged);
    const lines = written.split("\n");
    this.#logged += Buffer.byteLength(written) - Buffer.byteLength(lines.pop() ?? "");
    for (const line of lines) {
      const notice = agyRetryNotice(line);
      if (notice !== undefined) for (const report of this.#watchers) report(notice);
    }
  }

  stalled(): void {
    const paths = this.paths;
    try {
      copyFileSync(paths.log, paths.stalledLog);
    } catch (error) {
      shoreLog.warn(`agy: could not keep agy's log as ${paths.stalledLog} before stopping it: ${describeError(error)}`);
    }
    this.#restartWhenFree();
  }

  restart(): void {
    clearTimeout(this.#idle);
    const live = this.#live;
    this.#live = undefined;
    void live?.then((client) => {
      client.close();
    }, () => undefined);
  }

  close(): void {
    this.#served?.close();
    this.#served = undefined;
    this.restart();
  }

  async load(sessionId: string, spec: AgySessionSpec): Promise<AgySession> {
    const client = await this.client();
    const held = this.#held.get(sessionId);
    if (held?.client === client) return held;
    const paths = this.paths;
    return await this.#creating.withKey(AGY_AGENT, async () => {
      writeFileSync(paths.agentFile, agentFile(spec.systemPrompt, spec.tools, spec.mcp));
      const session = await this.request<SessionResult>(client, "session/load", { sessionId, cwd: spec.cwd ?? paths.cwd, mcpServers: [] });
      const loaded: AgySession = { client, session: { ...session, sessionId } };
      this.#held.set(sessionId, loaded);
      return loaded;
    });
  }

  async fork(sessionId: string, spec: AgySessionSpec): Promise<AgySession> {
    const client = await this.client();
    const paths = this.paths;
    return await this.#creating.withKey(AGY_AGENT, async () => {
      writeFileSync(paths.agentFile, agentFile(spec.systemPrompt, spec.tools, spec.mcp));
      const session = await this.request<SessionResult>(client, "session/fork", { sessionId, cwd: spec.cwd ?? paths.cwd, mcpServers: [] });
      const forked: AgySession = { client, session };
      this.#held.set(session.sessionId, forked);
      return forked;
    });
  }

  async configure(opened: AgySession, configId: string, value: string | undefined): Promise<void> {
    const { client, session } = opened;
    const current = session.configOptions?.find((option) => option.id === configId)?.currentValue;
    if (value === undefined || value === current) return;
    const changed = await this.request<{ configOptions?: AcpConfigOption[] }>(client, "session/set_config_option", { sessionId: session.sessionId, configId, value });
    if (changed.configOptions !== undefined) session.configOptions = changed.configOptions;
  }

  unload(sessionId: string): void {
    const held = this.#held.get(sessionId);
    this.#held.delete(sessionId);
    if (held !== undefined) void this.request(held.client, "session/close", { sessionId }).catch(() => undefined);
  }

  end(sessionId: string): void {
    const held = this.#held.get(sessionId);
    this.#held.delete(sessionId);
    const closed = held === undefined ? Promise.resolve() : this.request(held.client, "session/close", { sessionId }).then(() => undefined, () => undefined);
    const paths = this.paths;
    void this.#clean((agy) => agyCleanCommand(agy, sessionId), closed, () => {
      this.#forgetBrain(paths, sessionId);
    });
  }

  #forgetBrain(paths: AgyPaths, sessionId: string): void {
    const brain = agyBrain(paths, sessionId);
    if (brain !== undefined) rmSync(brain, { recursive: true, force: true });
  }

  #clean(cleaning: (agy: string) => string[] | undefined, after: Promise<void>, leftovers: () => void): Promise<void> {
    const env = { ...this.#env(), HOME: this.paths.home };
    this.#cleaning = Promise.all([after, this.#cleaning]).then(async () => {
      const agy = await (this.#agy ?? this.#locator.installed());
      const command = agy === undefined ? undefined : cleaning(agy);
      if (command !== undefined) await this.#profile.withKey(COMMAND, () => this.#run(this.#bare(command), env));
      leftovers();
    }).catch((error: unknown) => {
      shoreLog.warn(`agy: could not have agy remove conversations it has stored (${describeError(error)}); they stay in ${this.paths.profile}`);
    });
    return this.#cleaning;
  }

  async request<T>(client: AcpClient, method: string, params: unknown): Promise<T> {
    let late: ReturnType<typeof setTimeout> | undefined;
    const { latest } = client;
    const live = this.#live;
    const silence = new Promise<never>((_resolve, reject) => {
      late = setTimeout(() => {
        if (this.#live === live) {
          if (client.latest === latest) this.restart();
          else this.#restartWhenFree();
        }
        reject(new AgyUnavailable(`agy did not answer Shore's ${method} request, so Shore starts it afresh. agy's log is at ${this.paths.log}`));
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

  #started(wire: AcpWire): AcpClient {
    const client: AcpClient = new AcpClient(wire, (quiet) => {
      clearTimeout(this.#idle);
      if (!quiet) return;
      this.#idle = setTimeout(() => {
        shoreLog.info("agy: stopped it after a while with nothing to do; Shore starts it again when it is next needed");
        this.#live = undefined;
        client.close();
      }, this.#idleStopMs);
      this.#idle.unref();
    });
    void client.finished.then(() => {
      clearTimeout(this.#idle);
      this.#faulty = false;
      this.#held.clear();
    });
    return client;
  }

  #open(): Promise<AcpClient> {
    const opened = Promise.withResolvers<AcpClient>();
    void this.#profile.withKey(SERVER, async () => {
      const client = await this.#startServer();
      this.#greet(client).then(() => {
        opened.resolve(client);
      }, (error: unknown) => {
        client.close();
        opened.reject(error);
      });
      await client.finished;
    }).catch(opened.reject);
    return opened.promise;
  }

  async #startServer(): Promise<AcpClient> {
    const paths = this.paths;
    const agy = await this.#located();
    mkdirSync(dirname(paths.agentFile), { recursive: true });
    mkdirSync(paths.cwd, { recursive: true });
    rmSync(paths.log, { force: true });
    this.#served ??= agyToolServer(this.tools, this.#serve, this.hooks);
    writeFileSync(paths.mcpConfig, agyMcpConfig(this.#served.url));
    writeFileSync(paths.hooksFile, agyHooksFile(agyHookCommand(this.#shore(), `${this.#served.url}/${AGY_HOOK_PATH}`), [...AGY_TOOLS.values()]));
    const started = (): AcpClient => this.#started(this.#spawn(agyCommand(agy, paths)));
    if (!this.accounts.waiting) return started();
    return await this.#profile.withKey(COMMAND, () => {
      this.accounts.switch();
      return Promise.resolve(started());
    });
  }

  async #greet(client: AcpClient): Promise<void> {
    const hello = await this.request<InitializeResult>(client, "initialize", INITIALIZE);
    const version = hello.agentInfo?.version ?? "0";
    if (versionAtLeast(version, AGY_MIN_VERSION)) return;
    throw new AgyUnavailable(`agy ${version} is older than ${AGY_MIN_VERSION}, the oldest version Shore works with. Update agy`);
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
