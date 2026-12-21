import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ClaudePlanReading } from "../ledger/plan_limits.ts";
import { shoreLog } from "../log.ts";

export const DEFAULT_CLAUDE_ACCOUNT = "subscription";

export interface ClaudeAccount {
  name: string;
  configDir?: string;
  email?: string;
  folder?: string;
  missing?: boolean;
}

export interface ClaudeLoginEntry {
  name: string;
  dir?: string;
}

export interface ClaudeLoginSettings {
  provider: string;
  logins: readonly ClaudeLoginEntry[];
}

export function claudeAccountsRoot(home: string = process.env.HOME ?? homedir()): string {
  return join(home, ".claude-accounts");
}

function signedInEmail(configDir: string): string | undefined {
  try {
    const config = JSON.parse(readFileSync(join(configDir, ".claude.json"), "utf8")) as { oauthAccount?: { emailAddress?: unknown } };
    const email = config.oauthAccount?.emailAddress;
    return typeof email === "string" && email !== "" ? email : undefined;
  } catch {
    return undefined;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function byName(a: ClaudeAccount, b: ClaudeAccount): number {
  return Number(a.name > b.name) - Number(a.name < b.name);
}

function loginFolderOf(entry: ClaudeLoginEntry): string | undefined {
  return entry.dir ?? (entry.name === DEFAULT_CLAUDE_ACCOUNT ? undefined : entry.name);
}

export function discoverClaudeAccounts(
  home?: string,
  known: ReadonlyMap<string, string> = new Map(),
  entries: readonly ClaudeLoginEntry[] = [],
): ClaudeAccount[] {
  const root = claudeAccountsRoot(home);
  let folders: string[];
  try {
    folders = readdirSync(root).filter((folder) => !folder.startsWith(".")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") shoreLog.warn(`shore: could not list Claude accounts in ${root}: ${String(e)}`);
    folders = [];
  }
  const bound = new Map(entries.flatMap((entry) => {
    const folder = loginFolderOf(entry);
    return folder === undefined ? [] : [[folder, entry.name] as const];
  }));
  const found = new Map<string, ClaudeAccount>();
  for (const folder of folders) {
    const configDir = join(root, folder);
    if (!isDirectory(configDir)) continue;
    const email = signedInEmail(configDir);
    const name = bound.get(folder) ?? email ?? known.get(configDir) ?? folder;
    const twin = found.get(name);
    if (twin !== undefined) {
      shoreLog.warn(`shore: ${configDir} and ${String(twin.configDir)} are both signed in as ${name}; using the first`);
      continue;
    }
    found.set(name, { name, configDir, folder, ...(email === undefined ? {} : { email }) });
  }
  const signedIn = found.size;
  for (const entry of entries) {
    const folder = loginFolderOf(entry);
    if (folder === undefined || found.has(entry.name) || [...found.values()].some((account) => account.folder === folder)) continue;
    found.set(entry.name, { name: entry.name, configDir: join(root, folder), folder, missing: true });
  }
  const accounts = [...found.values()];
  if (signedIn === 0) accounts.push({ name: DEFAULT_CLAUDE_ACCOUNT });
  return accounts.sort(byName);
}

export function shellWord(word: string): string {
  return /^[A-Za-z0-9_.@+%=:,/-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

export function claudeLoginCommand(account: ClaudeAccount, provider = "claude_agent"): string {
  return `shore provider auth login ${provider} ${shellWord(account.name)}`;
}

export type ClaudeLogin = "ok" | "logged_out" | "unavailable" | "unchecked" | { error: string };

export interface ClaudeAccountStanding {
  account: ClaudeAccount;
  login: ClaudeLogin;
  five_hour: ClaudePlanReading | null;
  seven_day: ClaudePlanReading | null;
}

export interface Standing {
  state: "ok" | "limited" | "unknown" | "out";
  reason: string;
}

export function usedFraction(reading: ClaudePlanReading, now: number): number {
  if (reading.resets_at !== null && Date.parse(reading.resets_at) <= now) return 0;
  return Math.min(Math.max(reading.percent_used, 0), 1);
}

const WINDOW_LABELS = [["five_hour", "session"], ["seven_day", "weekly"]] as const;

export function claudeLoginStanding(standing: ClaudeAccountStanding, now: number): Standing {
  const { account, login } = standing;
  if (account.missing === true) return { state: "out", reason: "not signed in yet" };
  if (login === "logged_out") return { state: "out", reason: "not logged in" };
  if (login === "unavailable") return { state: "out", reason: "its login has no Claude plan limits" };
  const read = WINDOW_LABELS.flatMap(([window, label]) => {
    const reading = standing[window];
    return reading === null ? [] : [{ label, used: usedFraction(reading, now) }];
  });
  if (read.length === 0) return { state: "unknown", reason: typeof login === "object" ? `couldn't check: ${login.error}` : "not checked yet" };
  return {
    state: read.some(({ used }) => used >= 1) ? "limited" : "ok",
    reason: read.map(({ label, used }) => `${label} ${String(Math.round(used * 100))}%`).join(" · "),
  };
}
