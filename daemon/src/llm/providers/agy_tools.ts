import { isAbsolute, resolve as resolvePath, sep } from "node:path";

import type { ContentBlock } from "../../engine/types.ts";
import { shippedText } from "../../texts/registry.ts";
import { Texts } from "../../texts/texts.ts";
import type { NativeOutcome } from "../../tools/execute.ts";
import { required } from "../../util/required.ts";
import type { PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { HARNESS_TOOLS } from "../harness.ts";
import { AGY_LIST_TOOL, agyMcpCall } from "./agy_mcp.ts";

export const AGY_TOOLS: ReadonlyMap<string, string> = required(HARNESS_TOOLS.agy);
export const AGY_COMMAND_TOOL = required(AGY_TOOLS.get("bash"));
export const AGY_READ_TOOL = required(AGY_TOOLS.get("read"));

export const AGY_CALL_ABANDONED = shippedText("agy_call_abandoned");
export const AGY_CALL_REFUSED = shippedText("agy_call_refused");
export const AGY_READS_ONLY_ITS_OWN = new Texts().always("agy_reads_only_own", { tool: AGY_READ_TOOL });
export const AGY_TURN_MEDIA_BYTES = 10_000_000;

function megabytes(bytes: number): string {
  return `${String(Number((bytes / 1_000_000).toFixed(1)))} MB`;
}

export function agyMediaRefusal(bytes: number, opened: number, texts: Texts = new Texts()): string {
  return texts.always("agy_media_refusal", {
    size: megabytes(bytes),
    opened: opened === 0 ? undefined : megabytes(opened),
    limit: megabytes(AGY_TURN_MEDIA_BYTES),
  });
}

export function agyToolNote(own: readonly string[], limitMs: number | undefined, texts: Texts = new Texts()): string | undefined {
  const notes = [
    ...(own.includes(AGY_COMMAND_TOOL) ? [texts.render("agy_command_note", {
      tool: AGY_COMMAND_TOOL,
      limit: limitMs === undefined ? undefined : String(Math.ceil(limitMs / 1000)),
    })] : []),
    ...(own.includes(AGY_READ_TOOL) ? [texts.render("agy_read_note", {
      tool: AGY_READ_TOOL,
      limit: megabytes(AGY_TURN_MEDIA_BYTES),
    })] : []),
  ].filter((part): part is string => part !== undefined && part !== "");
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

export function agyAsk(update: SessionUpdate, own: readonly string[], brain: string | undefined, texts: Texts = new Texts()): AgyAsk {
  const served = agyMcpCall(update);
  if (served !== undefined) return served.name === AGY_LIST_TOOL ? { kind: "free" } : { kind: "shore", ...served };
  if (agyReadsItsOwn(update, brain)) return { kind: "free" };
  if (update.name !== undefined && own.includes(update.name)) return { kind: "own", ...ownCall(update) };
  return { kind: "refused", reason: update.name === AGY_READ_TOOL ? texts.always("agy_reads_only_own", { tool: AGY_READ_TOOL }) : texts.always("agy_call_refused") };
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
