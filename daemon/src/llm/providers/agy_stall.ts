export const AGY_STALL_MS = 600_000;

function span(ms: number): string {
  const secs = Math.max(1, Math.round(ms / 1000));
  const [count, unit] = secs % 60 === 0 ? [secs / 60, "minute"] : [secs, "second"];
  return `${String(count)} ${unit}${count === 1 ? "" : "s"}`;
}

export class AgyStalled extends Error {
  constructor(limitMs: number, log: string) {
    super(`agy sent nothing for ${span(limitMs)} while no tool was running, so Shore stopped the turn, and starts agy afresh once no other reply is running on it. agy's log up to then is at ${log}`);
    this.name = "AgyStalled";
  }
}

export class AgyStallWatch {
  readonly #limitMs: number;
  readonly #busy: () => boolean;
  readonly #turn: AbortController;
  readonly #onStall: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stalled = false;
  #stopped = false;

  constructor(limitMs: number, busy: () => boolean, turn: AbortController, onStall: () => void) {
    this.#limitMs = limitMs;
    this.#busy = busy;
    this.#turn = turn;
    this.#onStall = onStall;
    turn.signal.addEventListener("abort", () => {
      this.#stop();
    });
    this.heard();
  }

  get stalled(): boolean {
    return this.#stalled;
  }

  heard(): void {
    clearTimeout(this.#timer);
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      if (this.#busy()) {
        this.heard();
        return;
      }
      this.#stalled = true;
      this.#turn.abort();
      this.#onStall();
    }, this.#limitMs);
  }

  #stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }
}
