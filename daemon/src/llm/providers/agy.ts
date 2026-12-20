import { resolveShoreDirs } from "../../config/dirs.ts";
import { shoreLog } from "../../log.ts";
import { Texts } from "../../texts/texts.ts";
import { noteFootprint, turnOf } from "../../storage/footprints.ts";
import { dirname } from "node:path";
import { AbortError } from "../abort.ts";
import { isAside } from "../aside.ts";
import { AcpError } from "../acp/client.ts";
import { recordContextSize } from "../context_sizes.ts";
import { describeError } from "../errors.ts";
import type { AcpContent, AcpUsage, PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { harnessToolsOf, servedByShore } from "../harness.ts";
import { retryToolStream } from "../tool_loop.ts";
import { ToolLoopStop } from "../tool_loop_control.ts";
import { streamErrorEvent, systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest, type StreamEvent, type ToolLoopOptions, type Usage, type WireMessage } from "../types.ts";
import { withResultCeiling } from "../../tools/dispatch.ts";
import type { NativeOutcome, NativeShell, NativeStart, ToolPhase } from "../../tools/execute.ts";
import { required } from "../../util/required.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { sharedAgyConnection, type AgyConnection, type AgySession, type AgySessionSpec } from "./agy_connection.ts";
import { agyBrain } from "./agy_profile.ts";
import { AGY_IMAGE_CEILING_BYTES, AGY_RESULT_CEILING_BYTES, agyAnswerOf, agyPromptWith } from "./agy_mcp.ts";
import { AGY_STALL_MS, AgyStalled, AgyStallWatch } from "./agy_stall.ts";
import { agyOpening, agyPrompt } from "./agy_prompt.ts";
import { agyAgentHash, agyChain, agyMessageHash, agyTurnFootprint, continuesThread, keptSnapshots, readAgyStore, samePoint, snapshotFor, writeAgyStore, type AgyStore, type AgyThread } from "./agy_sessions.ts";
import { AGY_COMMAND_TOOL, AGY_READ_TOOL, AGY_TOOLS, AGY_TURN_MEDIA_BYTES, AgyCall, agyAsk, agyMediaRefusal, agyOutcome, agyOutcomeOf, agyResult, agyToolNote, type AgyAsk } from "./agy_tools.ts";
import type { AgyAccount } from "./agy_usage.ts";
import { AgyWarningHold } from "./agy_warning.ts";
import type { SignInFlow } from "../claude_sign_in.ts";
import { BlockAssembler, conversationKey } from "./claude_agent.ts";
import { addUsage } from "./generic_loop.ts";

export const AGY_CANCEL_GRACE_MS = 10_000;
export const AGY_WORKING_TOKENS = 512_000;

export type AgyContextSize = (providerKey: string, model: string, size: number | undefined) => void;

export interface AgyProviderDeps {
  connection?: AgyConnection;
  cancelGraceMs?: number;
  stallMs?: number;
  now?: () => number;
  contextSize?: AgyContextSize;
}

class Mailbox {
  readonly #updates: SessionUpdate[] = [];
  #wake: (() => void) | undefined;
  #closed = false;

  put(update: SessionUpdate): void {
    this.#updates.push(update);
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SessionUpdate> {
    while (!this.#closed || this.#updates.length > 0) {
      const update = this.#updates.shift();
      if (update === undefined) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      } else yield update;
    }
  }
}

const CHUNKS: Record<string, "text" | "thinking"> = { agent_message_chunk: "text", agent_thought_chunk: "thinking" };
const RETRYING = "shore_agy_retrying";
const OVER = "shore_agy_call_over";
const NONE: ReadonlyMap<string, string> = new Map();
const NO_USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

function refuse(request: PermissionRequest): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === "reject_once");
  return option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId };
}

function chunkText(update: SessionUpdate): string {
  return (update.content as { text?: string } | undefined)?.text ?? "";
}

function usageOf(usage: AcpUsage | undefined): Usage {
  return {
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    cache_read_tokens: usage?.cachedReadTokens ?? 0,
    cache_creation_tokens: usage?.cachedWriteTokens ?? 0,
  };
}

async function between(phase: ToolPhase, req: SidecarRequest): Promise<{ stop: boolean; note: string }> {
  const before = req.messages.map((message) => message.content.length);
  try {
    await phase.beforeTurn?.(req);
  } catch (error) {
    if (!(error instanceof ToolLoopStop)) throw error;
    return { stop: true, note: "" };
  }
  const added = req.messages.flatMap((message, index) => message.content.slice(before[index] ?? 0));
  return { stop: false, note: added.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n") };
}

type Asked = Extract<AgyAsk, { name: string }>;

interface Round {
  use: { id: string; name: string; input: unknown };
  call: AgyCall;
  turn: GenerateResponse;
  recorded: boolean;
  start?: Extract<NativeStart, { finish: unknown }>;
  concluded?: Promise<string | undefined>;
  result?: ContentBlock;
}

function noteAgyTurn(req: SidecarRequest, turn: Pick<Turn, "key" | "hashes">): void {
  const context = req.context;
  if (context?.thread === undefined || context.ledger === undefined) return;
  noteFootprint(dirname(context.ledger), { character: context.character, thread: context.thread, turn: turnOf(context) }, "agy", agyTurnFootprint(turn.key, turn.hashes.length - 1));
}

interface Turn {
  key: string;
  ours: boolean;
  agent: string;
  hashes: string[];
  opened?: AgySession;
  continued: boolean;
  sent: boolean;
  said?: WireMessage[];
}

export class AgyProvider implements SidecarProvider {
  readonly #connection: AgyConnection;
  readonly #busy = new Set<string>();
  readonly #cancelGraceMs: number;
  readonly #stallMs: number;
  readonly #now: () => number;
  readonly #contextSize: AgyContextSize;

  constructor(deps: AgyProviderDeps = {}) {
    this.#connection = deps.connection ?? sharedAgyConnection();
    this.#cancelGraceMs = deps.cancelGraceMs ?? AGY_CANCEL_GRACE_MS;
    this.#stallMs = deps.stallMs ?? AGY_STALL_MS;
    this.#now = deps.now ?? Date.now;
    this.#contextSize = deps.contextSize ?? ((providerKey, model, size) => {
      recordContextSize(resolveShoreDirs().cache, providerKey, model, size);
    });
  }

  #sized(req: SidecarRequest, reported: number | undefined): void {
    this.#contextSize(req.provider_key ?? req.sdk, req.model, reported === undefined ? undefined : Math.min(reported, AGY_WORKING_TOKENS));
  }

  #watch(mailbox: Mailbox, stall: AgyStallWatch): () => void {
    return this.#connection.watch((notice) => {
      stall.heard();
      mailbox.put({ sessionUpdate: RETRYING, content: { type: "text", text: notice } });
    });
  }

  #stalled(): AgyStalled {
    return new AgyStalled(this.#stallMs, this.#connection.paths.stalledLog);
  }

  agyAccount(): Promise<AgyAccount> {
    return this.#connection.account();
  }

  async signIn(): Promise<SignInFlow> {
    const login = await this.#connection.login();
    return {
      url: login.url,
      state: "",
      close: login.close,
      submit: async (code) => {
        await login.submit(code);
        return {};
      },
    };
  }

  async *stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const startedAt = this.#now();
    let firstTokenAt = 0;
    let content = "";
    const hold = new AgyWarningHold();
    let size: number | undefined;
    yield { type: "start", model: req.model };
    const spec: AgySessionSpec = { systemPrompt: systemToText(req.system) };
    const key = conversationKey(req);
    const turn: Turn = { key, ours: !isAside(req) && !this.#busy.has(key), agent: agyAgentHash(spec), hashes: req.messages.map(agyMessageHash), continued: false, sent: false };
    if (turn.ours) this.#busy.add(key);
    try {
      const { opened, prompt } = await this.#openFor(req, turn, spec);
      noteAgyTurn(req, turn);
      const { client, session } = opened;
      await this.#connection.configure(opened, "model", req.model);
      await this.#connection.configure(opened, "thought_level", req.provider_options?.reasoning_effort);
      const stop = new AbortController();
      const mailbox = new Mailbox();
      const stall = new AgyStallWatch(this.#stallMs, () => false, stop, () => {
        this.#connection.halt(client);
      });
      const unwatch = this.#watch(mailbox, stall);
      turn.sent = true;
      const prompted = client.prompt(session.sessionId, prompt, {
        update: (update) => {
          stall.heard();
          mailbox.put(update);
        },
        permission: refuse,
      }, { signal: signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]), cancelGraceMs: this.#cancelGraceMs });
      const closed = (): void => {
        mailbox.close();
      };
      prompted.then(closed, closed);
      try {
        for await (const update of mailbox) {
          const type = CHUNKS[update.sessionUpdate];
          const text = chunkText(update);
          size = update.size ?? size;
          if (update.sessionUpdate === RETRYING) yield { type: "provider_warning", message: text };
          if (type === undefined || text === "") continue;
          if (firstTokenAt === 0) firstTokenAt = this.#now();
          const shown = type === "text" ? hold.take(text) : text;
          if (shown === "") continue;
          if (type === "text") content += shown;
          yield { type, text: shown };
        }
      } finally {
        stop.abort();
        unwatch();
      }
      const result = await prompted.catch((error: unknown) => {
        if (signal?.aborted === true) throw new AbortError();
        if (stall.stalled) throw this.#stalled();
        throw error;
      });
      if (result.stopReason === "cancelled") throw stall.stalled ? this.#stalled() : new AbortError();
      const failure = hold.failure(result.usage);
      if (failure !== undefined) throw failure;
      const held = hold.release();
      if (held !== "") {
        content += held;
        yield { type: "text", text: held };
      }
      turn.said = [{ role: "assistant", content: [{ type: "text", text: content }] }];
      const total = this.#now() - startedAt;
      yield {
        type: "done",
        content,
        finish_reason: result.stopReason,
        usage: usageOf(result.usage),
        timing: { total_ms: total, time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt },
      };
    } finally {
      this.#settle(turn);
      this.#sized(req, size);
    }
  }

  streamWithTools(req: SidecarRequest, phase: ToolPhase, signal?: AbortSignal, options: ToolLoopOptions = {}): AsyncIterable<StreamEvent> {
    return retryToolStream((tools, inner) => this.#withTools(req, tools, inner, options), phase, signal, options.retry);
  }

  async *#withTools(req: SidecarRequest, phase: ToolPhase, signal: AbortSignal, options: ToolLoopOptions): AsyncGenerator<StreamEvent> {
    const startedAt = this.#now();
    let firstTokenAt = 0;
    yield { type: "start", model: req.model };
    const texts = req.texts ?? new Texts();
    const abandoned: NativeOutcome = { output: texts.always("agy_call_abandoned"), isError: true };
    const offered = req.tools ?? [];
    const native = phase.native;
    const agyRuns = native === undefined ? NONE : AGY_TOOLS;
    const own = harnessToolsOf(agyRuns, offered);
    const served = servedByShore(agyRuns, offered);
    const runs = own.includes(AGY_COMMAND_TOOL);
    const limitMs = offered.find((def) => def.name === "bash")?.shell?.timeout_ms;
    const cwd = own.length === 0 ? undefined : req.context?.workspace_dir;
    const spec: AgySessionSpec = {
      systemPrompt: agyPromptWith(systemToText(req.system), served, agyToolNote(own, limitMs, texts), texts),
      tools: served.length > 0 && !own.includes(AGY_READ_TOOL) ? [...own, AGY_READ_TOOL] : own,
      mcp: served.length > 0,
      ...(cwd === undefined ? {} : { cwd }),
    };
    const key = conversationKey(req);
    const turn: Turn = { key, ours: !isAside(req) && !this.#busy.has(key), agent: agyAgentHash(spec), hashes: [], continued: false, sent: false };
    if (turn.ours) this.#busy.add(key);
    const cap = req.max_tool_rounds ?? Number.POSITIVE_INFINITY;
    const stopAtCap = options.capBehavior === "stop_after_dispatch";
    let usage: Usage = NO_USAGE;
    let used = 0;
    const media = { opened: 0 };
    let size: number | undefined;
    let assembler = new BlockAssembler();
    let text = "";
    let rounds = 0;
    let finish = "end_turn";
    let shell: NativeShell | undefined;
    const say = function* (type: "text" | "thinking", shown: string): Generator<StreamEvent> {
      if (shown === "") return;
      if (type === "text") text += shown;
      const event: StreamEvent = { type, text: shown };
      assembler.absorb(event);
      yield event;
    };
    const answer = (reason: string, blocks: ContentBlock[]): GenerateResponse => ({
      model: req.model, content: text, content_blocks: blocks, finish_reason: reason, usage: { ...NO_USAGE }, timing: { total_ms: 0, time_to_first_token_ms: 0 },
    });
    try {
      let prompt: AcpContent[] | undefined;
      let stopped = (await between(phase, req)).stop;
      turn.hashes = req.messages.map(agyMessageHash);
      if (!stopped) {
        const { opened, prompt: first } = await this.#openFor(req, turn, spec);
        noteAgyTurn(req, turn);
        this.#connection.tools.open(opened.session.sessionId, served, texts);
        await this.#connection.configure(opened, "model", req.model);
        await this.#connection.configure(opened, "thought_level", req.provider_options?.reasoning_effort);
        if (runs) shell = await native?.shell({ carried: true, limitMs });
        prompt = first;
      }
      let closing = false;
      const queue: Round[] = [];
      const open = async (round: Round): Promise<void> => {
        round.recorded = true;
        await phase.onTurn?.(round.turn);
        await phase.recordTurn("assistant", round.turn.content_blocks);
        req.messages.push({ role: "assistant", content: round.turn.content_blocks });
      };
      const close = async (round: Round, result: ContentBlock): Promise<void> => {
        req.messages.push({ role: "user", content: [result] });
        await phase.recordTurn("user", [result]);
        await phase.afterTurn?.(round.turn);
        rounds += 1;
      };
      const closeFinished = async (): Promise<boolean> => {
        let cut = false;
        for (let head = queue[0]; head !== undefined && !cut; head = queue[0]) {
          if (!head.recorded) await open(head);
          if (head.result === undefined || (!head.call.over && queue.length === 1)) break;
          queue.shift();
          await close(head, head.result);
          const next = stopAtCap && rounds >= cap ? { stop: true, note: "" } : await between(phase, req);
          stopped = next.stop;
          if (next.note !== "") prompt = [{ type: "text", text: next.note }];
          cut = stopped || next.note !== "";
        }
        return cut;
      };
      while (prompt !== undefined) {
        const { client, session } = required(turn.opened);
        const sessionId = session.sessionId;
        const desk = this.#connection.tools;
        const brain = agyBrain(this.#connection.paths, sessionId);
        const leg = new AbortController();
        const ending = AbortSignal.any([signal, leg.signal]);
        const mailbox = new Mailbox();
        const calls = new Map<string, AgyCall>();
        const asks = new Map<string, Asked>();
        const running = new Map<string, Round>();
        const lastWord = new Map<string, NativeOutcome>();
        const announced = (update: SessionUpdate): AgyCall => {
          const id = update.toolCallId ?? "";
          const known = calls.get(id);
          if (known !== undefined) return known;
          const ask = agyAsk(update, own, brain, texts);
          const call = new AgyCall(ask.kind === "own", () => {
            shoreLog.warn(`agy: agy asked to run ${String(update.name)} without asking Shore's hook first, so Shore refused the call`);
          });
          calls.set(id, call);
          if (ask.kind === "free") call.allow();
          else if (ask.kind === "refused") call.refuse(ask.reason);
          else {
            asks.set(id, ask);
            if (ask.kind === "shore") {
              desk.expect(sessionId, id, ask.name);
              void call.done.then(() => {
                desk.drop(sessionId, id);
              });
            }
            mailbox.put({ ...update, sessionUpdate: "tool_call" });
          }
          return call;
        };
        const conclude = (round: Round, outcome: NativeOutcome): Promise<string | undefined> => {
          const start = round.start;
          if (start === undefined) return Promise.resolve(undefined);
          round.concluded ??= (async () => {
            let note: string | undefined;
            try {
              note = await start.finish(outcome);
            } catch (error) {
              shoreLog.warn(`agy: Shore could not close its record of a ${round.use.name} call: ${describeError(error)}`);
            }
            round.result = agyResult(round.use.id, outcome, note);
            return note;
          })();
          return round.concluded;
        };
        const ended = (update: SessionUpdate): void => {
          const id = update.toolCallId ?? "";
          const outcome = agyOutcomeOf(update);
          lastWord.set(id, outcome);
          const round = running.get(id);
          const over = (): void => {
            calls.get(id)?.finished();
            mailbox.put({ sessionUpdate: OVER });
          };
          if (round === undefined) over();
          else void conclude(round, outcome).then(over);
        };
        const giveUp = (): void => {
          for (const call of calls.values()) call.abandon();
        };
        ending.addEventListener("abort", giveUp);
        const stall = new AgyStallWatch(this.#stallMs, () => [...calls.values()].some((call) => !call.over), leg, () => {
          this.#connection.halt(client);
        });
        const unwatch = this.#watch(mailbox, stall);
        const unhook = this.#connection.hooks.open(sessionId, async (event) => {
          if (event.before) return await announced({ sessionUpdate: "tool_call", toolCallId: event.id, name: event.name, rawInput: event.args }).verdict();
          const round = running.get(event.id);
          if (round === undefined) return {};
          const note = await conclude(round, agyOutcome(event.name, event.result, event.error));
          return note === undefined ? {} : { overwriteResult: `${(event.result ?? "").trimEnd()}\n\n${note}` };
        });
        turn.sent = true;
        const prompted = client.prompt(sessionId, prompt, {
          update: (update) => {
            stall.heard();
            if (update.sessionUpdate === "tool_call") announced(update);
            else mailbox.put(update);
            if (update.status === "completed" || update.status === "failed") ended(update);
          },
          permission: (request) => announced(request.toolCall).asked(request),
        }, { signal: ending, cancelGraceMs: this.#cancelGraceMs });
        const over = (): void => {
          mailbox.close();
        };
        prompted.then(over, over);
        prompt = undefined;
        let cut = false;
        const hold = new AgyWarningHold();
        const run = async (round: Round, ask: Asked): Promise<void> => {
          const { call, use } = round;
          if (ask.kind === "shore") {
            const result = await withResultCeiling(AGY_RESULT_CEILING_BYTES, () => phase.runTool(use), "bytes", AGY_IMAGE_CEILING_BYTES);
            desk.leave(sessionId, use.id, agyAnswerOf(result));
            round.result = result;
            call.allow();
            return;
          }
          const start = await required(native).begin(use);
          if ("refused" in start) {
            round.result = agyResult(use.id, { output: start.refused, isError: true });
            call.refuse(start.refused);
            return;
          }
          round.start = start;
          running.set(use.id, round);
          const bytes = start.media ?? 0;
          if (call.over) await conclude(round, lastWord.get(use.id) ?? abandoned);
          else if (media.opened + bytes > AGY_TURN_MEDIA_BYTES) {
            const refusal = agyMediaRefusal(bytes, media.opened, texts);
            await conclude(round, { output: refusal, isError: true });
            call.refuse(refusal);
          } else {
            media.opened += bytes;
            call.allow(start.command === undefined ? undefined : { CommandLine: start.command });
          }
        };
        try {
          for await (const update of mailbox) {
            const type = CHUNKS[update.sessionUpdate];
            const chunk = chunkText(update);
            if (type !== undefined && chunk !== "") {
              if (firstTokenAt === 0) firstTokenAt = this.#now();
              if (type === "thinking") yield* say("text", hold.release());
              yield* say(type, type === "text" ? hold.take(chunk) : chunk);
            }
            used = update.used ?? used;
            size = update.size ?? size;
            if (update.sessionUpdate === RETRYING) yield { type: "provider_warning", message: chunk };
            if (update.sessionUpdate === "tool_call") {
              yield* say("text", hold.release());
              if (rounds + queue.length >= cap) {
                if (!closing) prompt = [{ type: "text", text: texts.always("tool_budget_spent") }];
                closing = true;
                cut = true;
                break;
              }
              if (firstTokenAt === 0) firstTokenAt = this.#now();
              const id = update.toolCallId ?? "";
              const ask = required(asks.get(id));
              const use = { id, name: ask.name, input: ask.input };
              const event: StreamEvent = { type: "tool_use", ...use };
              assembler.absorb(event);
              yield event;
              const round: Round = { use, call: required(calls.get(id)), turn: answer("tool_use", assembler.finish()), recorded: false };
              assembler = new BlockAssembler();
              text = "";
              queue.push(round);
              cut = await closeFinished();
              if (cut) break;
              await run(round, ask);
            }
            cut = await closeFinished();
            if (cut) break;
          }
        } finally {
          leg.abort();
          unwatch();
          unhook();
          for (const round of queue.splice(0)) {
            if (!round.recorded) await open(round);
            await conclude(round, abandoned);
            await close(round, round.result ?? agyResult(round.use.id, abandoned));
          }
        }
        const result = await prompted.catch((error: unknown) => {
          if (signal.aborted) throw new AbortError();
          if (stall.stalled) throw this.#stalled();
          throw error;
        });
        usage = addUsage(usage, usageOf(result.usage));
        const failure = cut || result.stopReason === "cancelled" ? undefined : hold.failure(result.usage);
        if (failure !== undefined) {
          yield { ...streamErrorEvent(failure, usage, startedAt, firstTokenAt, this.#now), cause: failure };
          return;
        }
        yield* say("text", hold.release());
        if (cut) continue;
        if (result.stopReason === "cancelled") throw stall.stalled ? this.#stalled() : new AbortError();
        finish = result.stopReason;
      }
      if (stopped && stopAtCap) finish = "tool_use";
      const blocks = assembler.finish();
      const last = answer(finish, blocks);
      turn.hashes = req.messages.map(agyMessageHash);
      if (!stopped) {
        await phase.onTurn?.(last);
        await phase.afterTurn?.(last);
      }
      turn.said = text.trim() === "" ? [] : [{ role: "assistant", content: [{ type: "text", text }] }];
      const total = this.#now() - startedAt;
      yield {
        type: "done",
        content: text,
        finish_reason: finish,
        content_blocks: blocks,
        usage,
        ...(used === 0 ? {} : { context_usage: { ...NO_USAGE, input_tokens: used } }),
        timing: { total_ms: total, time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt },
      };
    } finally {
      shell?.close();
      this.#settle(turn);
      this.#sized(req, size);
    }
  }

  async #openFor(req: SidecarRequest, turn: Turn, spec: AgySessionSpec): Promise<{ opened: AgySession; prompt: AcpContent[] }> {
    const texts = req.texts ?? new Texts();
    return (isAside(req) ? await this.#openAside(turn, spec, req.messages, texts) : undefined) ?? await this.#open(turn, spec, req.messages, texts);
  }

  async #openAside(turn: Turn, spec: AgySessionSpec, messages: readonly WireMessage[], texts: Texts): Promise<{ opened: AgySession; prompt: AcpContent[] } | undefined> {
    const thread = readAgyStore(this.#connection.paths.sessions).threads[turn.key];
    if (thread === undefined || !continuesThread(thread, turn.agent, turn.hashes)) return undefined;
    const opened = await this.#connection.fork(thread.sessionId, spec).catch((error: unknown) => {
      if (!(error instanceof AcpError)) throw error;
      shoreLog.warn(`agy: could not copy this thread's session (${error.message}), so a new one reads the conversation instead`);
    });
    if (opened === undefined) return undefined;
    turn.opened = opened;
    return { opened, prompt: agyPrompt(messages.slice(thread.count), texts) };
  }

  async #open(turn: Turn, spec: AgySessionSpec, messages: readonly WireMessage[], texts: Texts): Promise<{ opened: AgySession; prompt: AcpContent[] }> {
    const path = this.#connection.paths.sessions;
    const store: AgyStore = turn.ours ? readAgyStore(path) : { threads: {}, snapshots: {} };
    const thread = store.threads[turn.key];
    if (thread !== undefined && continuesThread(thread, turn.agent, turn.hashes)) {
      const loaded = await this.#connection.load(thread.sessionId, spec).catch((error: unknown) => {
        if (!(error instanceof AcpError)) throw error;
        shoreLog.warn(`agy: could not load the session it had for this thread (${error.message}); starting a new one`);
      });
      if (loaded !== undefined) {
        turn.opened = loaded;
        turn.continued = true;
        await this.#keep(path, turn.key, spec, thread);
        return { opened: loaded, prompt: agyPrompt(messages.slice(thread.count), texts) };
      }
      this.#forget(path, turn.key, thread.sessionId);
    } else if (thread !== undefined) this.#shelve(path, turn.key, thread);
    const back = snapshotFor(store.snapshots[turn.key] ?? [], turn.agent, turn.hashes);
    if (back !== undefined) {
      const forked = await this.#connection.fork(back.sessionId, spec).catch((error: unknown) => {
        if (!(error instanceof AcpError)) throw error;
        shoreLog.warn(`agy: could not carry this thread on from the copy of its session Shore kept (${error.message}); starting a new one`);
        this.#unkeep(path, turn.key, back);
      });
      if (forked !== undefined) {
        turn.opened = forked;
        shoreLog.info(`agy: carried this thread on from a copy of its session kept when it held ${String(back.count)} messages`);
        return { opened: forked, prompt: agyPrompt(messages.slice(back.count), texts) };
      }
    }
    const opening = agyOpening(messages, texts);
    turn.opened = await this.#connection.session(opening.history === "" ? spec : { ...spec, systemPrompt: `${spec.systemPrompt}\n\n${opening.history}` });
    shoreLog.info(`agy: started a new session with ${String(opening.earlier)} earlier messages in its system prompt`);
    return { opened: turn.opened, prompt: opening.prompt };
  }

  async #keep(path: string, key: string, spec: AgySessionSpec, at: AgyThread): Promise<void> {
    if ((readAgyStore(path).snapshots[key] ?? []).some((snapshot) => samePoint(snapshot, at))) return;
    const copy = await this.#connection.fork(at.sessionId, spec).catch((error: unknown) => {
      if (!(error instanceof AcpError)) throw error;
      shoreLog.warn(`agy: could not keep a copy of this thread's session before its newest message (${error.message}), so regenerating the reply to it starts a new session`);
    });
    if (copy === undefined) return;
    this.#connection.unload(copy.session.sessionId);
    this.#snapshot(path, key, { ...at, sessionId: copy.session.sessionId });
  }

  #snapshot(path: string, key: string, at: AgyThread): void {
    const store = readAgyStore(path);
    const { kept, dropped } = keptSnapshots(store.snapshots[key] ?? [], at);
    this.#save(path, { ...store, snapshots: { ...store.snapshots, [key]: kept } });
    for (const snapshot of dropped) this.#connection.end(snapshot.sessionId);
  }

  #shelve(path: string, key: string, thread: AgyThread): void {
    const store = readAgyStore(path);
    delete store.threads[key];
    this.#save(path, store);
    this.#connection.unload(thread.sessionId);
    this.#snapshot(path, key, thread);
  }

  #unkeep(path: string, key: string, snapshot: AgyThread): void {
    this.#connection.end(snapshot.sessionId);
    const store = readAgyStore(path);
    this.#save(path, { ...store, snapshots: { ...store.snapshots, [key]: (store.snapshots[key] ?? []).filter((kept) => kept.sessionId !== snapshot.sessionId) } });
  }

  #forget(path: string, key: string, sessionId: string): void {
    this.#connection.end(sessionId);
    const store = readAgyStore(path);
    if (store.threads[key]?.sessionId !== sessionId) return;
    delete store.threads[key];
    this.#save(path, store);
  }

  #save(path: string, store: AgyStore): void {
    try {
      writeAgyStore(path, store);
    } catch (error) {
      shoreLog.warn(`agy: could not write down which session each thread has, so a thread may start a new one next time: ${describeError(error)}`);
    }
  }

  #settle(turn: Turn): void {
    if (turn.ours) this.#busy.delete(turn.key);
    if (turn.opened === undefined) return;
    const path = this.#connection.paths.sessions;
    const { sessionId } = turn.opened.session;
    this.#connection.tools.close(sessionId);
    if (turn.ours && turn.said !== undefined) {
      const hashes = [...turn.hashes, ...turn.said.map(agyMessageHash)];
      const store = readAgyStore(path);
      this.#save(path, { ...store, threads: { ...store.threads, [turn.key]: { sessionId, agent: turn.agent, count: hashes.length, chain: agyChain(hashes) } } });
      return;
    }
    if (turn.ours && !turn.sent && turn.continued) return;
    this.#forget(path, turn.key, sessionId);
  }

  async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    if (req.context?.call_type === "keepalive") throw new Error("agy holds each conversation itself, so it takes no keepalive ping: one would be a real turn in the conversation");
    let thinking = "";
    let last: StreamEvent | undefined;
    for await (const event of this.stream(req, signal)) {
      if (event.type === "thinking") thinking += event.text;
      last = event;
    }
    const done = required(last) as Extract<StreamEvent, { type: "done" }>;
    const blocks: ContentBlock[] = [];
    if (thinking !== "") blocks.push({ type: "thinking", thinking });
    if (done.content !== "") blocks.push({ type: "text", text: done.content });
    return { content: done.content, content_blocks: blocks, finish_reason: done.finish_reason, usage: done.usage, timing: done.timing, model: req.model };
  }
}
