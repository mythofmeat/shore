import { shoreLog } from "../log.ts";
import { required } from "../util/required.ts";

import { CacheKeepalive, type KeepaliveSnapshot } from "./schedule.ts";
import { KEEPALIVE_REWRITE_TOKENS } from "./tracker.ts";
import { DEFAULT_KEEPALIVE_PINGS, keepaliveWindowSecs } from "../config/keepalive.ts";
import { budgetBlockFor } from "../ledger/gate.ts";
import type { CallBlock } from "../ledger/budget.ts";
import { MAIN_THREAD } from "../config/dirs.ts";
import {
  beginCallAttempt,
  prepareCallAccounting,
  recordGenerate,
  recordGenerateError,
  type CallAttempt,
} from "../ledger/record.ts";
import { createHash } from "node:crypto";

import type {
  GenerateResponse,
  Sdk,
  SidecarRequest,
  SystemContent,
  Usage,
  WireMessage,
} from "../llm/types.ts";

const KEEPALIVE_TICK_MS = 10_000;

export interface KeepalivePrefix extends SidecarRequest {
  keepalive_interval_ms?: number;
  keepalive_pings?: number;
  keepalive_cached_tokens?: number;
}

export interface KeepaliveEvent {
  character: string;
  outcome: "sent" | "cold" | "rewrote" | "failed" | "skipped" | "halted";
  detail: string;
  at: number;
}

export type KeepaliveEventSink = (event: KeepaliveEvent) => void;

function blockLabel(block: CallBlock): string {
  return `${block.scope === "plan" ? "plan limit" : "usage budget"} "${block.budget_name}"`;
}

export interface PingNowOutcome {
  status: "sent" | "skipped" | "failed";
  cold: boolean;
  usage?: Usage;
  reason?: "no_prefix" | "budget" | "halted" | "no_pings";
  detail?: string;
}

const HOLDS_ITS_OWN_SESSION: ReadonlySet<Sdk> = new Set<Sdk>(["agy"]);
const WAKES_IN_ANOTHER_SESSION: ReadonlySet<Sdk> = new Set<Sdk>(["claude_agent", "agy"]);

export const NO_PINGS_DETAIL = "this model's provider holds the conversation itself, so there is no cached request a ping could keep warm";

export function takesPings(sdk: Sdk): boolean {
  return !HOLDS_ITS_OWN_SESSION.has(sdk);
}

export type PingSender = (req: SidecarRequest) => Promise<GenerateResponse>;

interface KeptWarm {
  thread: string;
  prompt: string;
}

export type KeepaliveSchedule = KeepaliveSnapshot & KeptWarm;

interface Entry {
  keepalive: CacheKeepalive;
  kept: KeptWarm | undefined;
  prefix: KeepalivePrefix | undefined;
  inFlight: boolean;
  armedFingerprint: string | undefined;
  lastCallFingerprint: string | undefined;
  missedOn: string | undefined;
}

export interface KeepaliveHalt {
  character: string;
  model: string;
  reason: string;
  at: number;
}

function keepaliveModelKey(req: Pick<SidecarRequest, "sdk" | "model" | "provider_key">): string {
  return `${req.provider_key ?? req.sdk}:${req.model}`;
}

function haltKey(req: Pick<SidecarRequest, "sdk" | "model" | "provider_key">): string {
  return JSON.stringify([req.provider_key ?? req.sdk, req.sdk, req.model]);
}

function fingerprintOf(shape: unknown): string {
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}

export function prefixFingerprint(req: {
  system?: SystemContent | undefined;
  messages: readonly WireMessage[];
}): string {
  return fingerprintOf([
    (req.system ?? []).map((b) => b.text),
    req.messages.map((m) => [m.role, JSON.stringify(m.content)]),
  ]);
}

export function promptFingerprint({ system, tools }: Pick<SidecarRequest, "system" | "tools">): string {
  return fingerprintOf([(system ?? []).map((b) => b.text), tools ?? []]);
}

export function prefixIsStale(entry: {
  armedFingerprint: string | undefined;
  lastCallFingerprint: string | undefined;
}): boolean {
  if (entry.armedFingerprint === undefined) return false;
  if (entry.lastCallFingerprint === undefined) return false;
  return entry.armedFingerprint !== entry.lastCallFingerprint;
}

export function pingLandedCold(
  usage: {
    cache_read_tokens: number;
    cache_creation_tokens: number;
  },
  _sdk: Sdk,
): boolean {
  return usage.cache_read_tokens === 0;
}

export function pingRewrotePrefix(usage: {
  cache_read_tokens: number;
  cache_creation_tokens: number;
}): boolean {
  return usage.cache_creation_tokens >= KEEPALIVE_REWRITE_TOKENS;
}

export function cachedPrefixTokens(usage: Pick<Usage, "cache_read_tokens" | "cache_creation_tokens">): number {
  return usage.cache_read_tokens + usage.cache_creation_tokens;
}

function wakeRefreshedPrefix(
  armed: KeepalivePrefix,
  wake: Pick<SidecarRequest, "sdk" | "model" | "provider_key" | "context">,
  usage: Pick<Usage, "cache_read_tokens">,
): boolean {
  if (WAKES_IN_ANOTHER_SESSION.has(wake.sdk) || haltKey(wake) !== haltKey(armed)) return false;
  if ((wake.context?.thread ?? MAIN_THREAD) !== (armed.context?.thread ?? MAIN_THREAD)) return false;
  const cached = armed.keepalive_cached_tokens ?? 0;
  return cached > 0 && usage.cache_read_tokens >= cached;
}

export interface KeepaliveCallLabels {
  ledgerPath?: string;
  windowSecs?: number;
}

export type RequestRebuild = (character: string, thread: string) => Promise<void>;

export interface KeepaliveServiceOptions {
  ledgerPath?: string;
  runActivity?: <T>(run: () => Promise<T>) => Promise<T>;
  paused?: () => boolean;
  rebuild?: RequestRebuild;
}

export function buildKeepalivePing(
  prefix: KeepalivePrefix,
  labels: KeepaliveCallLabels = {},
): SidecarRequest {
  const trailingUserTurn: WireMessage = {
    role: "user",
    content: [{ type: "text", text: "." }],
  };
  const {
    keepalive_interval_ms: _cadence,
    keepalive_pings: _pings,
    keepalive_cached_tokens: _cached,
    context,
    ...request
  } = prefix;
  const ping: SidecarRequest = {
    ...request,
    max_tokens: 1,
    messages: [...prefix.messages, trailingUserTurn],
  };
  if (context !== undefined) {
    const { rid: _stale, ...carried } = context;
    ping.context = {
      ...carried,
      call_type: "keepalive",
      ...(labels.ledgerPath === undefined ? {} : { ledger: labels.ledgerPath }),
      ...(labels.windowSecs === undefined ? {} : { keepalive_window_secs: labels.windowSecs }),
    };
  }
  return ping;
}

export class KeepaliveService {
  readonly #entries = new Map<string, Entry>();
  readonly #send: PingSender;
  readonly #now: () => number;
  readonly #ledgerPath: string | undefined;
  readonly #runActivity: <T>(run: () => Promise<T>) => Promise<T>;
  readonly #paused: () => boolean;
  readonly #rebuild: RequestRebuild;
  #sink: KeepaliveEventSink | undefined;
  readonly #halts = new Map<string, KeepaliveHalt>();
  #lastHalt: KeepaliveHalt | undefined;

  constructor(
    send: PingSender,
    now: () => number = () => Date.now(),
    opts: KeepaliveServiceOptions = {},
  ) {
    this.#send = send;
    this.#now = now;
    this.#ledgerPath = opts.ledgerPath;
    this.#runActivity = opts.runActivity ?? (async (run) => await run());
    this.#paused = opts.paused ?? (() => false);
    this.#rebuild = opts.rebuild ?? (async () => {});
  }

  #labels(entry: Entry): KeepaliveCallLabels {
    return {
      ...(this.#ledgerPath === undefined ? {} : { ledgerPath: this.#ledgerPath }),
      windowSecs: keepaliveWindowSecs(entry.keepalive.interval, entry.keepalive.maxPings),
    };
  }

  onEvent(sink: KeepaliveEventSink): void {
    this.#sink = sink;
  }

  get halted(): KeepaliveHalt | undefined {
    return this.#lastHalt;
  }

  haltFor(req: Pick<SidecarRequest, "sdk" | "model" | "provider_key">): KeepaliveHalt | undefined {
    return this.#halts.get(haltKey(req));
  }

  haltsFor(character: string): KeepaliveHalt[] {
    const armed = this.#entries.get(character)?.prefix;
    const own = armed === undefined ? undefined : this.haltFor(armed);
    const others = [...this.#halts.values()].filter((halt) => halt !== own).reverse();
    return own === undefined ? others : [own, ...others];
  }

  #haltModel(character: string, prefix: KeepalivePrefix, usage: Usage): void {
    const sdk = prefix.sdk;
    const model = keepaliveModelKey(prefix);
    const evidence = `Neither read any cached tokens on ${sdk}; the latest wrote ` +
      `${usage.cache_creation_tokens} tokens. There is no evidence that the prefix is being reused`;
    const reason =
      `two keepalive pings in a row missed with nothing in between. ${evidence}, so every ` +
      `further ping would pay full price for nothing. Keepalives for ${model} are stopped for the ` +
      `life of this daemon; nothing resumes them, because nothing that causes this is fixable at runtime`;
    const halt = { character, model, reason, at: this.#now() };
    const key = haltKey(prefix);
    this.#halts.set(key, halt);
    this.#lastHalt = halt;
    shoreLog.error(`shore: KEEPALIVE HALTED (${character}) — ${reason}`);
    this.#push({
      character,
      outcome: "halted",
      detail: `Cache keepalive HALTED: ${reason}`,
      at: this.#now(),
    });
    for (const [, other] of this.#entries) {
      if (other.prefix !== undefined && haltKey(other.prefix) === key) other.keepalive.onCacheInvalidated();
    }
  }

  arm(prefix: KeepalivePrefix, warm = false): void {
    const character = prefix.context?.character;
    if (character === undefined) return;
    const entry = this.#entryFor(character);
    entry.kept = { thread: prefix.context?.thread ?? MAIN_THREAD, prompt: promptFingerprint(prefix) };
    entry.prefix = prefix;
    entry.armedFingerprint = prefixFingerprint(prefix);
    entry.lastCallFingerprint = undefined;
    const interval = this.haltFor(prefix) === undefined && takesPings(prefix.sdk) ? prefix.keepalive_interval_ms : undefined;
    entry.keepalive.setMaxPings(prefix.keepalive_pings ?? DEFAULT_KEEPALIVE_PINGS);
    entry.keepalive.setInterval(interval, prefix.model, this.#now(), haltKey(prefix));
    if (warm) entry.keepalive.onPrefixWarmed(this.#now());
  }

  disarm(character: string): void {
    const entry = this.#entries.get(character);
    if (entry === undefined) return;
    entry.kept = undefined;
    entry.prefix = undefined;
    entry.keepalive.onCacheInvalidated();
  }

  disarmAll(): void {
    for (const character of this.#entries.keys()) this.disarm(character);
  }

  observe(
    character: string,
    model: string,
    callType: string,
    fingerprint?: string,
    usage?: Pick<Usage, "cache_read_tokens">,
    identity?: Pick<SidecarRequest, "sdk" | "model" | "provider_key" | "context">,
  ): void {
    if (callType === "wake") {
      this.#observeWake(character, usage, identity);
      return;
    }
    if (callType === "keepalive" || callType === "wake_tool_loop") return;
    const entry = this.#entryFor(character);
    if (usage !== undefined && usage.cache_read_tokens > 0 && readsFromMissedModel(entry, model, identity)) {
      entry.missedOn = undefined;
    }
    if (callType !== "message" && callType !== "tool_loop") return;
    const armed = entry.prefix;
    if (identity !== undefined && armed !== undefined && haltKey(identity) !== haltKey(armed)) return;
    if (fingerprint !== undefined && armed?.model === model) entry.lastCallFingerprint = fingerprint;
    entry.keepalive.onCacheWarmed(model, this.#now());
  }

  #observeWake(
    character: string,
    usage: Pick<Usage, "cache_read_tokens"> | undefined,
    identity: Pick<SidecarRequest, "sdk" | "model" | "provider_key" | "context"> | undefined,
  ): void {
    const entry = this.#entries.get(character);
    const armed = entry?.prefix;
    if (entry === undefined || armed === undefined || usage === undefined || identity === undefined) return;
    if (entry.keepalive.nextPingAt === undefined || !wakeRefreshedPrefix(armed, identity, usage)) return;
    entry.keepalive.onPrefixWarmed(this.#now());
  }

  forgetMisses(character: string): void {
    const entry = this.#entries.get(character);
    if (entry !== undefined) entry.missedOn = undefined;
  }

  nextPingAt(character: string): number | undefined {
    return this.#entries.get(character)?.keepalive.nextPingAt;
  }

  warmThread(character: string): string | undefined {
    return this.#entries.get(character)?.kept?.thread;
  }

  warmedAt(character: string, thread: string): number | undefined {
    return this.warmThread(character) === thread ? this.scheduleFor(character)?.last_warm_at : undefined;
  }

  intervalFor(character: string): number | undefined {
    return this.#entries.get(character)?.keepalive.interval;
  }

  async primeNow(character: string): Promise<PingNowOutcome> {
    const outcome = await this.pingNow(character);
    if (outcome.status !== "sent") return outcome;
    const entry = this.#entries.get(character);
    if (entry?.prefix === undefined) return outcome;
    const usage = required(outcome.usage);
    if (usage.cache_read_tokens > 0 || usage.cache_creation_tokens > 0) {
      entry.keepalive.onCacheWarmed(entry.prefix.model, this.#now());
    } else {
      entry.keepalive.onCacheInvalidated();
    }
    return outcome;
  }

  async pingNow(character: string): Promise<PingNowOutcome> {
    return await this.#runActivity(async () => await this.#pingNow(character));
  }

  async #pingNow(character: string): Promise<PingNowOutcome> {
    const entry = this.#entries.get(character);
    const prefix = entry?.prefix;
    if (entry === undefined || prefix === undefined) {
      return { status: "skipped", cold: false, reason: "no_prefix", detail: "no cached request" };
    }
    const halt = this.haltFor(prefix);
    if (halt !== undefined) {
      return { status: "skipped", cold: false, reason: "halted", detail: halt.reason };
    }
    if (!takesPings(prefix.sdk)) return { status: "skipped", cold: false, reason: "no_pings", detail: NO_PINGS_DETAIL };
    const ping = buildKeepalivePing(prefix, this.#labels(entry));
    await prepareCallAccounting(ping, fetch, this.#now());
    const blocked = budgetBlockFor(ping, this.#now());
    if (blocked !== undefined) {
      return {
        status: "skipped",
        cold: false,
        reason: "budget",
        detail: blockLabel(blocked),
      };
    }
    const startedAt = this.#now();
    let attempt: CallAttempt | undefined;
    try {
      attempt = ping.context?.ledger === undefined ? undefined : beginCallAttempt(ping.context, ping);
      const response = await this.#send(ping);
      await attempt?.pricingReady;
      recordGenerate(ping.context, ping, response, attempt);
      return {
        status: "sent",
        cold: pingLandedCold(response.usage, prefix.sdk),
        usage: response.usage,
      };
    } catch (e) {
      await attempt?.pricingReady;
      recordGenerateError(ping.context, ping, startedAt, this.#now, attempt);
      return { status: "failed", cold: false, detail: truncate(String(e), 160) };
    }
  }

  async tick(): Promise<void> {
    if (this.#paused()) return;
    const due: [string, Entry][] = [];
    for (const [character, entry] of this.#entries) {
      if (entry.inFlight) continue;
      if (entry.keepalive.tick(this.#now()) !== "ping") continue;
      entry.inFlight = true;
      due.push([character, entry]);
    }
    await Promise.all(
      due.map(async ([character, entry]) => {
        try {
          await this.#ping(character, entry);
        } catch (e) {
          shoreLog.error(`shore: keepalive ping failed for ${character}: ${String(e)}`);
        }
      }),
    );
  }

  restore(character: string, { thread, prompt, ...snapshot }: KeepaliveSchedule): boolean {
    if (this.#paused()) return false;
    const entry = this.#entryFor(character);
    if (!entry.keepalive.restore(snapshot, this.#now())) return false;
    entry.kept = { thread, prompt };
    return true;
  }

  scheduleFor(character: string): KeepaliveSchedule | undefined {
    const entry = this.#entries.get(character);
    const snapshot = entry?.keepalive.snapshot();
    return snapshot === undefined || entry?.kept === undefined ? undefined : { ...snapshot, ...entry.kept };
  }

  #entryFor(character: string): Entry {
    const existing = this.#entries.get(character);
    if (existing !== undefined) return existing;
    const entry: Entry = {
      keepalive: new CacheKeepalive(DEFAULT_KEEPALIVE_PINGS),
      kept: undefined,
      prefix: undefined,
      inFlight: false,
      armedFingerprint: undefined,
      lastCallFingerprint: undefined,
      missedOn: undefined,
    };
    this.#entries.set(character, entry);
    return entry;
  }

  #push(event: KeepaliveEvent): void {
    this.#sink?.(event);
  }

  async #ping(character: string, entry: Entry): Promise<void> {
    try {
      await this.#runActivity(async () => await this.#pingInner(character, entry));
    } finally {
      entry.inFlight = false;
    }
  }

  async #pingInner(character: string, entry: Entry): Promise<void> {
    const { kept } = entry;
    if (entry.prefix === undefined && kept !== undefined) {
      try {
        await this.#rebuild(character, kept.thread);
      } catch (e) {
        shoreLog.warn(`shore: could not rebuild the cached request for ${character}: ${String(e)}`);
      }
    }
    if (entry.keepalive.tick(this.#now()) !== "ping") return;
    if (entry.kept?.prompt !== kept?.prompt) {
      shoreLog.info(`shore: no keepalive ping for ${character} until the next reply, because the prompt or tools have changed since the last one`);
      entry.keepalive.onCacheInvalidated();
      return;
    }
    const prefix = entry.prefix;
    if (prefix === undefined) return this.#skip(character, entry, "no cached request");

    if (this.haltFor(prefix) !== undefined || !takesPings(prefix.sdk)) {
      entry.keepalive.onCacheInvalidated();
      return;
    }

    if (prefixIsStale(entry)) {
      this.#skip(
        character,
        entry,
        "the last real call sent a different prefix, so this ping would write a fresh entry " +
          "for one already superseded; the next real turn re-arms it",
      );
      return;
    }

    const ping = buildKeepalivePing(prefix, this.#labels(entry));

    await prepareCallAccounting(ping, fetch, this.#now());
    const blocked = budgetBlockFor(ping, this.#now());
    if (blocked !== undefined) {
      this.#skip(character, entry, blockLabel(blocked));
      return;
    }

    const startedAt = this.#now();
    const epoch = entry.keepalive.epoch;
    let attempt: CallAttempt | undefined;
    let response: GenerateResponse;
    try {
      attempt = ping.context?.ledger === undefined ? undefined : beginCallAttempt(ping.context, ping);
      response = await this.#send(ping);
    } catch (e) {
      await attempt?.pricingReady;
      recordGenerateError(ping.context, ping, startedAt, this.#now, attempt);
      if (entry.keepalive.epoch !== epoch) return;
      entry.keepalive.onPingFailed(this.#now());
      this.#push({
        character,
        outcome: "failed",
        detail: `Cache keepalive ping failed: ${truncate(String(e), 160)}`,
        at: this.#now(),
      });
      return;
    }

    await attempt?.pricingReady;
    recordGenerate(ping.context, ping, response, attempt);
    if (entry.keepalive.epoch !== epoch) return;

    const usage = response.usage;
    if (pingLandedCold(usage, prefix.sdk)) {
      const missKey = haltKey(prefix);
      if (entry.missedOn === missKey) {
        this.#haltModel(character, prefix, usage);
        return;
      }
      entry.missedOn = missKey;
      entry.keepalive.onCacheInvalidated();
      this.#push({
        character,
        outcome: "cold",
        detail:
          `Cache refresh ping (COLD — ${usage.cache_creation_tokens > 0 ? "wrote cache" : "read nothing"}, ` +
          `disarmed; cache_read: ${usage.cache_read_tokens}, input: ${usage.input_tokens})`,
        at: this.#now(),
      });
      return;
    }
    entry.missedOn = undefined;

    if (pingRewrotePrefix(usage)) {
      entry.keepalive.onPingSucceeded(this.#now());
      this.#push({
        character,
        outcome: "rewrote",
        detail:
          `Cache refresh ping rewrote the prefix — it had moved under the ping ` +
          `(cache_read: ${usage.cache_read_tokens}, cache_write: ${usage.cache_creation_tokens}); ` +
          `the entry it just wrote is what the next ping reads`,
        at: this.#now(),
      });
      return;
    }

    entry.keepalive.onPingSucceeded(this.#now());
    this.#push({
      character,
      outcome: "sent",
      detail:
        `Cache refresh ping (cache_read: ${usage.cache_read_tokens}, ` +
        `input: ${usage.input_tokens})`,
      at: this.#now(),
    });
  }

  #skip(character: string, entry: Entry, why: string): void {
    entry.keepalive.onPingFailed(this.#now());
    this.#push({
      character,
      outcome: "skipped",
      detail: `Cache keepalive ping skipped: ${truncate(why, 160)}`,
      at: this.#now(),
    });
  }
}

function readsFromMissedModel(
  entry: Entry,
  model: string,
  identity: Pick<SidecarRequest, "sdk" | "model" | "provider_key"> | undefined,
): boolean {
  const call = identity ?? (entry.prefix === undefined ? undefined : { ...entry.prefix, model });
  return call !== undefined && haltKey(call) === entry.missedOn;
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

export function startKeepaliveTimer(
  service: KeepaliveService,
  everyMs: number = KEEPALIVE_TICK_MS,
): { stop: () => void } {
  const timer = setInterval(() => {
    void service.tick();
  }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
