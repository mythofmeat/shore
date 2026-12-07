import type { PermissionOutcome, PermissionRequest } from "../acp/types.ts";

type Decision = "allow_once" | "reject_once" | "cancelled";

function outcomeOf(request: PermissionRequest, decision: Decision): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === decision);
  return option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId };
}

export class AgyCall {
  readonly done: Promise<void>;
  #over = false;
  #finish: () => void = () => {};
  #answer: ((decision: Decision) => void) | undefined;
  #decision: Decision | undefined;

  constructor() {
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

  asked(request: PermissionRequest): Promise<PermissionOutcome> {
    return new Promise((resolve) => {
      this.#answer = (decision) => {
        resolve(outcomeOf(request, decision));
      };
      if (this.#decision !== undefined) this.#answer(this.#decision);
    });
  }

  allow(): void {
    this.#decide("allow_once");
  }

  refuse(): void {
    this.#decide("reject_once");
  }

  abandon(): void {
    this.#decide("cancelled");
    this.finished();
  }

  #decide(decision: Decision): void {
    this.#decision ??= decision;
    this.#answer?.(this.#decision);
  }
}
