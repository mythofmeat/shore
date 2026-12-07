import type { HarnessRun } from "../../engine/tool_loop.ts";
import type { PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import type { ToolDefinition } from "../types.ts";

const AGY_TOOL = new Map([["bash", "run_command"], ["read", "read_file"]]);
const CANCELLED: PermissionOutcome = { outcome: "cancelled" };

export const AGY_CALL_ABANDONED = "agy stopped before this call finished, so Shore has no result for it.";

export function agyRunsItself(tool: string): boolean {
  return AGY_TOOL.has(tool);
}

export function agyToolsFor(tools: readonly ToolDefinition[] | undefined): string[] {
  return (tools ?? []).flatMap((tool) => AGY_TOOL.get(tool.name) ?? []);
}

function field(raw: unknown, name: string): unknown {
  return (raw as Record<string, unknown> | null | undefined)?.[name];
}

function textField(raw: unknown, name: string): string {
  const value = field(raw, name);
  return typeof value === "string" ? value : "";
}

export interface ShoreCall {
  name: string;
  input: unknown;
}

export function shoreCall(update: SessionUpdate): ShoreCall {
  const raw = update.rawInput;
  if (update.name === "run_command") return { name: "bash", input: { command: textField(raw, "CommandLine") } };
  if (update.name === "read_file") {
    const start = field(raw, "StartLine");
    const end = field(raw, "EndLine");
    return {
      name: "read",
      input: {
        file_path: textField(raw, "Path"),
        ...(typeof start === "number" ? { offset: start } : {}),
        ...(typeof end === "number" ? { limit: end - (typeof start === "number" ? start : 1) + 1 } : {}),
      },
    };
  }
  return { name: update.name ?? "tool", input: raw ?? {} };
}

export function harnessRun(update: SessionUpdate): HarnessRun {
  const raw = update.rawOutput;
  const said = typeof raw === "string" ? raw : field(raw, "output");
  const code = field(raw, "exit_code");
  return {
    output: (typeof said === "string" ? said : JSON.stringify(raw ?? null)).replaceAll("\r\n", "\n"),
    failed: update.status === "failed" || (typeof code === "number" && code !== 0),
  };
}

function allow(request: PermissionRequest): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === "allow_once");
  return option === undefined ? CANCELLED : { outcome: "selected", optionId: option.optionId };
}

export class AgyCall {
  readonly done: Promise<HarnessRun>;
  #finish: (run: HarnessRun) => void = () => {};
  #answer: ((allowed: boolean) => void) | undefined;
  #decided: boolean | undefined;

  constructor() {
    this.done = new Promise((resolve) => {
      this.#finish = resolve;
    });
  }

  finished(run: HarnessRun): void {
    this.#finish(run);
  }

  asked(request: PermissionRequest): Promise<PermissionOutcome> {
    return new Promise((resolve) => {
      this.#answer = (allowed) => {
        resolve(allowed ? allow(request) : CANCELLED);
      };
      if (this.#decided !== undefined) this.#answer(this.#decided);
    });
  }

  run(): Promise<HarnessRun> {
    this.#decide(true);
    return this.done;
  }

  abandon(): void {
    this.#decide(false);
    this.#finish({ output: AGY_CALL_ABANDONED, failed: true });
  }

  #decide(allowed: boolean): void {
    this.#decided ??= allowed;
    this.#answer?.(this.#decided);
  }
}
