import { shoreLog } from "../log.ts";

import { localWallClock } from "./activity.ts";
import { hostZone } from "../ledger/zoned.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { AutonomyService, RegisterCharacter } from "./service.ts";

export function registrationFor(character: string, config: LoadedConfig): RegisterCharacter {
  return {
    character,
    data_dir: `${config.dirs.data}/${character}`,
  };
}

type ServiceSlice = Pick<
  AutonomyService,
  | "register"
  | "backfillActivity"
  | "onUserMessage"
>;

export class TurnAutonomyBridge {
  readonly #service: ServiceSlice;
  readonly #now: () => number;
  readonly #zone: string;
  readonly #registered = new Map<string, Promise<void>>();
  readonly #activityBackfilled = new Set<string>();

  constructor(
    service: ServiceSlice,
    now: () => number = () => Date.now(),
    zone: string = hostZone(),
  ) {
    this.#service = service;
    this.#now = now;
    this.#zone = zone;
  }

  ensureState(character: string, config: LoadedConfig): boolean {
    if (this.#registered.has(character)) return false;

    const pending = this.#service.register(registrationFor(character, config)).catch((e: unknown) => {
      shoreLog.warn(`shore: autonomy registration failed for ${character}: ${String(e)}`);
    });
    this.#registered.set(character, pending);
    return true;
  }

  needsActivityBackfill(character: string): boolean {
    return !this.#activityBackfilled.has(character);
  }

  backfillActivity(character: string, timestamps: readonly Date[]): void {
    this.#activityBackfilled.add(character);
    const localStamps = timestamps.map((t) => localWallClock(t.getTime(), this.#zone));
    this.#after(character, () => {
      this.#service.backfillActivity(character, localStamps);
    });
  }

  onUserMessage(character: string): void {
    const localAt = localWallClock(this.#now(), this.#zone);
    this.#after(character, () => {
      this.#service.onUserMessage(character, localAt);
    });
  }

  forget(character: string): void {
    this.#registered.delete(character);
    this.#activityBackfilled.delete(character);
  }

  #after(character: string, fn: () => void): void {
    const pending = this.#registered.get(character);
    if (pending === undefined) {
      return;
    }
    this.#registered.set(
      character,
      pending.then(fn).catch((e: unknown) => {
        shoreLog.warn(`shore: autonomy update failed for ${character}: ${String(e)}`);
      }),
    );
  }

  async settled(character: string): Promise<void> {
    await this.#registered.get(character);
  }
}
