import { describeError } from "./errors.ts";
import type { AgyAccount } from "./providers/agy_usage.ts";

export interface AgyAccountReading {
  account: AgyAccount;
  checkedAt: number;
}

export const AGY_ACCOUNT_REFRESH_MS = 60 * 1000;

let reader: (() => Promise<AgyAccount>) | undefined;
let last: AgyAccountReading | undefined;
let attemptedAt = Number.NEGATIVE_INFINITY;
let reading: Promise<void> | undefined;

export function configureAgyAccount(read?: () => Promise<AgyAccount>): void {
  reader = read;
  last = undefined;
  attemptedAt = Number.NEGATIVE_INFINITY;
  reading = undefined;
}

export function agyAccount(): AgyAccountReading | undefined {
  return last;
}

export function refreshAgyAccount(maxAgeMs: number, now: number = Date.now()): Promise<void> {
  const read = reader;
  if (read === undefined) return Promise.resolve();
  if (reading !== undefined) return reading;
  if (now - attemptedAt < maxAgeMs) return Promise.resolve();
  attemptedAt = now;
  const done = read().then(
    (account) => account,
    (error: unknown): AgyAccount => ({ signedIn: undefined, detail: `could not run \`agy usage\`: ${describeError(error)}`, limits: [] }),
  ).then((account) => {
    if (reading !== done) return;
    last = { account, checkedAt: now };
    reading = undefined;
  });
  reading = done;
  return done;
}
