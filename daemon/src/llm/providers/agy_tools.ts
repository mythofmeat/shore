import { isAbsolute, resolve as resolvePath, sep } from "node:path";

import type { ContentBlock } from "../../engine/types.ts";
import type { NativeOutcome } from "../../tools/execute.ts";
import { required } from "../../util/required.ts";
import type { PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { HARNESS_TOOLS } from "../harness.ts";
import { AGY_LIST_TOOL, agyMcpCall } from "./agy_mcp.ts";

export const AGY_TOOLS: ReadonlyMap<string, string> = required(HARNESS_TOOLS.agy);
export const AGY_COMMAND_TOOL = required(AGY_TOOLS.get("bash"));
export const AGY_READ_TOOL = required(AGY_TOOLS.get("read"));

export const AGY_CALL_ABANDONED = "agy stopped before this call finished, so Shore has no result for it.";
export const AGY_CALL_REFUSED = "Shore does not let this conversation make that call.";
export const AGY_READS_ONLY_ITS_OWN = `Here \`${AGY_READ_TOOL}\` opens only the files a tool result names for it.`;
export const AGY_TURN_MEDIA_BYTES = 10_000_000;

function megabytes(bytes: number): string {
  return `${String(Number((bytes / 1_000_000).toFixed(1)))} MB`;
}

export function agyMediaRefusal(bytes: number, opened: number): string {
  const already = opened === 0 ? "" : ` on top of the ${megabytes(opened)} this turn has opened already`;
  return `Shore did not open this ${megabytes(bytes)} file${already}: a turn may open at most ${megabytes(AGY_TURN_MEDIA_BYTES)} of pictures, sound, video and PDFs, since each one is sent again with every later step of the turn. Cut it down to the part you need, or re-encode it smaller, and open that instead.`;
}

export function agyToolNote(own: readonly string[], limitMs: number | undefined): string | undefined {
  const limit = limitMs === undefined ? "" : ` Shore stops a command that is still running after ${String(Math.ceil(limitMs / 1000))} seconds, and it then exits with code 124.`;
  const notes = [
    ...(own.includes(AGY_COMMAND_TOOL) ? [`Each result of \`${AGY_COMMAND_TOOL}\` starts by saying that a pre-tool hook changed the arguments of the call. That is Shore giving the command your shell's environment: the command that ran is the one you wrote.${limit}`] : []),
    ...(own.includes(AGY_READ_TOOL) ? [`Give \`${AGY_READ_TOOL}\` an absolute path: it refuses a relative one. A picture, sound file, video or PDF that \`${AGY_READ_TOOL}\` shows you is sent along again with every later step of the turn and slows each one down, so a turn may open at most ${megabytes(AGY_TURN_MEDIA_BYTES)} of them: cut a long recording down to the part you need, or re-encode it smaller, before you open it. Your next turn starts without them, so open one again if you still need it.`] : []),
  ];
  return notes.length === 0 ? undefined : notes.join("\n\n");
}

export function agyReadsItsOwn(update: SessionUpdate, brain: string | undefined): boolean {
  const path = (update.rawInput as Record<string, unknown> | null | undefined)?.["Path"];
  return brain !== undefined && update.name === AGY_READ_TOOL && typeof path === "string" && isAbsolute(path) && resolvePath(path).startsWith(`${resolvePath(brain)}${sep}`);
}

export type AgyAsk =
  | { kind: "own" | "shore"; name: string; input: unknown }
  | { kind: "free" }
  | { kind: "refused"; reason: string };

function ownCall(update: SessionUpdate): { name: string; input: Record<string, unknown> } {
  const raw = (update.rawInput ?? {}) as Record<string, unknown>;
  const text = (name: string): string | undefined => typeof raw[name] === "string" && raw[name] !== "" ? raw[name] : undefined;
  if (update.name === AGY_COMMAND_TOOL) {
    const workdir = text("Cwd");
    return { name: "bash", input: { command: text("CommandLine") ?? "", ...(workdir === undefined ? {} : { workdir }) } };
  }
  const first = typeof raw["StartLine"] === "number" ? raw["StartLine"] : undefined;
  const last = typeof raw["EndLine"] === "number" ? raw["EndLine"] : undefined;
  return {
    name: "read",
    input: {
      file_path: text("Path") ?? "",
      ...(first === undefined ? {} : { offset: first }),
      ...(last === undefined ? {} : { limit: last - (first ?? 1) + 1 }),
    },
  };
}

export function agyAsk(update: SessionUpdate, own: readonly string[], brain: string | undefined): AgyAsk {
  const served = agyMcpCall(update);
  if (served !== undefined) return served.name === AGY_LIST_TOOL ? { kind: "free" } : { kind: "shore", ...served };
  if (agyReadsItsOwn(update, brain)) return { kind: "free" };
  if (update.name !== undefined && own.includes(update.name)) return { kind: "own", ...ownCall(update) };
  return { kind: "refused", reason: update.name === AGY_READ_TOOL ? AGY_READS_ONLY_ITS_OWN : AGY_CALL_REFUSED };
}

const STAMP = /^(?:Created|Completed) At: [^\n]*\n/;
const EXIT = /^Command exited with code (-?\d+)\.\n\n(?:Command output:(?:\n|$)|No output from the command\.$)/m;
const SHOWN = /^Showing binary file of type (\S+)$/;
const HOOKED = /^A pre-tool hook changed the arguments of this tool call before it ran\. Changed: [^\n]*\n\n/;

export function agyOutcome(tool: string, result: string | undefined, error: string | undefined): NativeOutcome {
  if (error !== undefined && error !== "") return { output: error, isError: true };
  let said = (result ?? "").replaceAll("\r\n", "\n");
  while (STAMP.test(said)) said = said.replace(STAMP, "");
  const text = said.replace(/\n+$/, "");
  if (tool !== AGY_COMMAND_TOOL) {
    const shown = SHOWN.exec(text)?.[1];
    return { output: text, isError: false, ...(shown === undefined ? {} : { shown }) };
  }
  const exit = EXIT.exec(text);
  if (exit === null) return { output: text, isError: false };
  const printed = `${text.slice(0, exit.index)}${text.slice(exit.index + exit[0].length)}`;
  if (exit[1] === "0") return { output: printed, isError: false };
  return { output: [`Command exited with code ${String(exit[1])}.`, ...(printed === "" ? [] : [printed])].join("\n"), isError: true };
}

export function agyOutcomeOf(update: SessionUpdate): NativeOutcome {
  const raw = update.rawOutput;
  const output = typeof raw === "string" ? raw : (raw as Record<string, unknown> | null | undefined)?.["output"];
  const outcome = agyOutcome(update.name ?? "", typeof output === "string" ? output.replace(HOOKED, "") : undefined, undefined);
  return update.status === "failed" ? { ...outcome, isError: true } : outcome;
}

export function agyResult(id: string, outcome: NativeOutcome, note?: string): ContentBlock {
  return {
    type: "tool_result",
    tool_use_id: id,
    content: [outcome.output, ...(note === undefined ? [] : [note])].filter((part) => part !== "").join("\n"),
    ...(outcome.isError ? { is_error: true } : {}),
  };
}

export interface AgyVerdict {
  decision: "allow" | "deny";
  reason?: string;
  overwrite?: Record<string, unknown>;
}

type Decision = "allow_once" | "reject_once" | "cancelled";

function outcomeOf(request: PermissionRequest, decision: Decision): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === decision);
  return option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId };
}

export class AgyCall {
  readonly done: Promise<void>;
  readonly #hooked: boolean;
  readonly #unhooked: () => void;
  readonly #verdict = Promise.withResolvers<AgyVerdict>();
  #heard = false;
  #over = false;
  #finish: () => void = () => {};
  #answer: ((decision: Decision) => void) | undefined;
  #decision: Decision | undefined;

  constructor(hooked = false, unhooked: () => void = () => {}) {
    this.#hooked = hooked;
    this.#unhooked = unhooked;
    this.done = new Promise((resolve) => {
      this.#finish = resolve;
    });
  }

  get over(): boolean {
    return this.#over;
  }

  finished(): void {
    this.#over = true;
    this.#finish();
  }

  verdict(): Promise<AgyVerdict> {
    this.#heard = true;
    return this.#verdict.promise;
  }

  asked(request: PermissionRequest): Promise<PermissionOutcome> {
    if (this.#hooked && (this.#decision === undefined || (this.#decision === "allow_once" && !this.#heard))) {
      this.#unhooked();
      this.#decision = "reject_once";
      this.#verdict.resolve({ decision: "deny", reason: AGY_CALL_REFUSED });
    }
    return new Promise((resolve) => {
      this.#answer = (decision) => {
        resolve(outcomeOf(request, decision));
      };
      if (this.#decision !== undefined) this.#answer(this.#decision);
    });
  }

  allow(overwrite?: Record<string, unknown>): void {
    this.#verdict.resolve({ decision: "allow", ...(overwrite === undefined ? {} : { overwrite }) });
    this.#decide("allow_once");
  }

  refuse(reason: string = AGY_CALL_REFUSED): void {
    this.#verdict.resolve({ decision: "deny", reason });
    this.#decide("reject_once");
  }

  abandon(): void {
    this.#verdict.resolve({ decision: "deny", reason: AGY_CALL_ABANDONED });
    this.#decide("cancelled");
    this.finished();
  }

  #decide(decision: Decision): void {
    this.#decision ??= decision;
    this.#answer?.(this.#decision);
  }
}
