import { describeError } from "./errors.ts";
import type { AgyLogins } from "./providers/agy_connection.ts";
import type { AgyAccount } from "./providers/agy_usage.ts";

export interface AgyAccountReading {
  account: AgyAccount;
  checkedAt: number;
}

export const AGY_ACCOUNT_REFRESH_MS = 60 * 1000;
export const AGY_OTHER_ACCOUNTS_REFRESH_MS = 5 * 60 * 1000;

interface Readings {
  last?: AgyAccountReading;
  attemptedAt: number;
  underway?: Promise<void>;
}

const WHOEVER = "";

let reader: ((login?: string) => Promise<AgyAccount>) | undefined;
let logins: AgyLogins | undefined;
let readings = new Map<string, Readings>();

export function configureAgyAccount(read?: (login?: string) => Promise<AgyAccount>, known?: AgyLogins): void {
  reader = read;
  logins = known;
  readings = new Map();
}

export function agyLogins(): AgyLogins | undefined {
  return logins;
}

function loginInUse(): string {
  return logins?.logins.find((login) => login.inUse)?.id ?? WHOEVER;
}

export function agyLoginAmongSeveral(): string | undefined {
  const all = logins?.logins ?? [];
  return all.length > 1 ? all.find((login) => login.inUse)?.name : undefined;
}

export function agyAccount(login: string = loginInUse()): AgyAccountReading | undefined {
  return readings.get(login)?.last;
}

export function agyAccountReading(login: string = loginInUse()): boolean {
  return readings.get(login)?.underway !== undefined;
}

export function forgetAgyAccount(login: string = loginInUse()): void {
  readings.delete(login);
}

export function refreshAgyAccount(maxAgeMs: number, now: number = Date.now(), login: string = loginInUse()): Promise<void> {
  if (reader === undefined) return Promise.resolve();
  const known = readings.get(login) ?? { attemptedAt: Number.NEGATIVE_INFINITY };
  if (known.underway !== undefined) return known.underway;
  if (now - known.attemptedAt < maxAgeMs) return Promise.resolve();
  readings.set(login, known);
  known.attemptedAt = now;
  known.underway = reader(login === WHOEVER ? undefined : login).catch(
    (error: unknown): AgyAccount => ({ signedIn: undefined, detail: `could not run \`agy usage\`: ${describeError(error)}`, limits: [] }),
  ).then((account) => {
    known.last = { account, checkedAt: now };
    delete known.underway;
  });
  return known.underway;
}

export async function refreshAgyAccounts(maxAgeMs: number, othersMaxAgeMs: number, now: number): Promise<void> {
  const others = (logins?.logins ?? []).filter((login) => !login.inUse);
  await Promise.all([refreshAgyAccount(maxAgeMs, now), ...others.map((login) => refreshAgyAccount(othersMaxAgeMs, now, login.id))]);
}
