import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { isLoginFolderName, type ProviderEntry } from "../config/providers.ts";
import { appendTomlArrayTable, removeTomlArrayTable, setTomlArrayTableValue, unsetTomlArrayTableValue } from "../config/toml_edit.ts";
import {
  claudeAccountRemoved,
  claudeLogins,
  claudeLoginSettings,
  claudeLoginsRoot,
  refreshClaudeAccount,
  renameClaudeAccount,
  rescanClaudeAccounts,
  startClaudeLoginFlow,
  useClaudeAccount,
  type ClaudeLoginReport,
} from "../ledger/plan_limits.ts";
import { toRfc3339 } from "../ledger/zoned.ts";
import { claudeLoginCommand, CREDENTIALS, DEFAULT_CLAUDE_ACCOUNT, isDirectory, renewClaudeSignIn } from "../llm/claude_accounts.ts";
import type { SignedIn, SignInFlow } from "../llm/claude_sign_in.ts";
import { beginSignIn, cancelSignIn, otherAccountText, pendingSignIn, readPastedCode, sameName, takeSignIn } from "../llm/sign_in.ts";
import type { CredentialStanding } from "../protocol/operations.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import { commitConfigEdits, type ConfigContext } from "./config.ts";
import { busy, invalidRequest, notFound, providerError } from "./errors.ts";
import { required } from "../util/required.ts";

export interface LoginContext {
  config: ConfigContext;
  now?: () => number;
}

export interface LoginTarget {
  provider: string;
  entry: ProviderEntry;
  file: string;
}

export interface LoginChange {
  file: string;
  message: string;
}

interface StagedSignIn {
  kind: "again" | "add" | "add_named";
  folder: string;
  staging: string;
  replacesOwn: boolean;
}

type SignInDetail = StagedSignIn | { kind: "own"; name: string };

const STAGING = ".signing-in";
const REMOVED = ".removed";

const toml = (value: string): string => JSON.stringify(value);
const providerPath = (name: string): string[] => ["providers", name];
const keysPath = (name: string): string[] => ["providers", name, "keys"];

function clock(ctx: LoginContext): number {
  return ctx.now?.() ?? Date.now();
}

export function refuseOtherLoginProvider(provider: string): void {
  const owner = claudeLoginSettings().provider;
  if (owner !== provider) throw invalidRequest(`Claude logins are managed under provider ${owner}; specify ${owner} instead (e.g. \`shore provider auth add ${owner}\`)`);
}

export function loginStanding(login: Pick<ClaudeLoginReport, "signed_out" | "state">): CredentialStanding {
  if (login.signed_out) return "signed_out";
  if (login.state === "ok") return "works";
  if (login.state === "limited") return "over_quota";
  return login.state === "out" ? "invalid" : "not_checked";
}

function findLogin(logins: readonly ClaudeLoginReport[], raw: string): ClaudeLoginReport | undefined {
  const wanted = raw.trim();
  const folded = wanted.toLowerCase();
  return logins.find((login) => login.account.name === wanted)
    ?? logins.find((login) => login.email === wanted)
    ?? logins.find((login) => login.account.name.toLowerCase() === folded)
    ?? logins.find((login) => login.email?.toLowerCase() === folded)
    ?? logins.find((login) => login.account.folder === wanted);
}

function requireLogin(ctx: LoginContext, target: LoginTarget, raw: string): ClaudeLoginReport {
  const logins = claudeLogins(clock(ctx));
  const login = findLogin(logins, raw);
  if (login === undefined) throw notFound(`${target.provider} has no login named ${JSON.stringify(raw)} (available: ${logins.map((l) => l.account.name).join(", ")})`);
  return login;
}

function requireNewName(logins: readonly ClaudeLoginReport[], name: string, target: LoginTarget): void {
  if (!isLoginFolderName(name)) throw invalidRequest(`Invalid login name ${JSON.stringify(name)}: must start with a letter or digit and contain only letters, digits, ., _, @, and -`);
  if (name.toLowerCase() === DEFAULT_CLAUDE_ACCOUNT) throw invalidRequest(`"${DEFAULT_CLAUDE_ACCOUNT}" is reserved for the daemon's default Claude login on ${target.provider}; choose another name`);
  const taken = findLogin(logins, name);
  if (taken !== undefined) throw invalidRequest(`${target.provider} already has a login named ${JSON.stringify(taken.account.name)}${taken.email === null ? "" : ` (${taken.email})`}; choose another name or re-authenticate with \`${claudeLoginCommand(taken.account, target.provider)}\``);
}

function indexOf(target: LoginTarget, name: string): number {
  return target.entry.keys.findIndex((key) => key.name === name);
}

function commit(ctx: LoginContext, target: LoginTarget, edit: (text: string) => string, rejection: string): void {
  commitConfigEdits(ctx.config, [{ file: target.file, edit }], rejection);
}

export function updateLogin(ctx: LoginContext, target: LoginTarget, args: OperationInput<"update_credential">): LoginChange {
  const { provider } = target;
  const login = requireLogin(ctx, target, args.credential);
  const name = login.account.name;
  const to = args.rename?.trim();
  if (to === undefined || args.secret !== undefined || args.enabled !== undefined || args.warn_on_fallback !== undefined) {
    throw invalidRequest(`Logins of ${provider} can be renamed, and have nothing else to change; to sign "${name}" in again, use \`${claudeLoginCommand(login.account, provider)}\``);
  }
  if (to === name) throw invalidRequest("No changes specified");
  if (login.account.configDir === undefined) throw invalidRequest(`"${name}" is the daemon's default Claude login and cannot be renamed`);
  requireNewName(claudeLogins(clock(ctx)).filter((other) => other.account.name !== name), to, target);
  const folder = login.account.folder;
  commit(ctx, target, (before) => {
    const index = indexOf(target, name);
    if (index < 0) {
      const fields: [string, string][] = [["name", toml(to)], ...(folder === undefined || folder === to ? [] : [["dir", toml(folder)] as [string, string]])];
      return appendTomlArrayTable(before, keysPath(provider), fields, providerPath(provider));
    }
    const named = setTomlArrayTableValue(before, keysPath(provider), index, "name", toml(to));
    return folder === undefined || folder === to
      ? unsetTomlArrayTableValue(named, keysPath(provider), index, "dir")
      : setTomlArrayTableValue(named, keysPath(provider), index, "dir", toml(folder));
  }, `changing login ${name} of ${provider}`);
  renameClaudeAccount(name, to);
  rescanClaudeAccounts(clock(ctx), true);
  return { file: target.file, message: `${provider} login "${name}": renamed to "${to}" (earlier usage stays under "${name}")` };
}

export function removeLogin(ctx: LoginContext, target: LoginTarget, credential: string): LoginChange {
  const { provider } = target;
  const login = requireLogin(ctx, target, credential);
  const name = login.account.name;
  const { configDir, folder } = login.account;
  if (configDir === undefined || folder === undefined) {
    throw invalidRequest(`"${name}" is the daemon's default Claude login (stored outside ${claudeLoginsRoot()}) and cannot be removed by Shore; run \`claude auth logout\` on the daemon host to sign out`);
  }
  if (login.busy) throw busy(`"${name}" is currently in use; wait for active requests to finish`);
  cancelSignIn(provider, name);
  const now = clock(ctx);
  const aside = join(claudeLoginsRoot(), REMOVED, `${folder}-${new Date(now).toISOString().replace(/[:.]/g, "-")}`);
  const moved = isDirectory(configDir);
  if (moved) {
    mkdirSync(dirname(aside), { recursive: true, mode: 0o700 });
    renameSync(configDir, aside);
  }
  const index = indexOf(target, name);
  try {
    commit(ctx, target, (before) => (index < 0 ? before : removeTomlArrayTable(before, keysPath(provider), index)), `removing login ${name} from ${provider}`);
  } catch (e) {
    if (moved) renameSync(aside, configDir);
    throw e;
  }
  if (moved) rmSync(join(aside, CREDENTIALS), { force: true });
  const next = claudeAccountRemoved(name, now);
  const isLast = claudeLogins(now).every((other) => other.account.configDir === undefined);
  const switched = next === undefined || !login.in_use ? "" : `; active login switched to "${next}"`;
  const after = isLast ? `; no managed logins remain in ${claudeLoginsRoot()}, falling back to the daemon's default Claude login` : switched;
  const kept = moved ? `, remaining files archived to ${aside}` : "";
  return { file: target.file, message: `Removed ${provider} login "${name}" (credentials deleted${kept})${after}` };
}

export function useLogin(ctx: LoginContext, target: LoginTarget, credential: string | null): LoginChange {
  const { provider } = target;
  if (credential === null) throw invalidRequest(`${provider} uses the login you choose; specify one with \`shore provider auth use ${provider} <name>\``);
  const login = requireLogin(ctx, target, credential);
  const name = login.account.name;
  if (login.signed_out) throw invalidRequest(`"${name}" is signed out; sign in first with \`${claudeLoginCommand(login.account, provider)}\``);
  useClaudeAccount(name, "chosen by hand");
  void refreshClaudeAccount(name, clock(ctx));
  return { file: target.file, message: `${provider} now uses "${name}"` };
}

export async function testLogin(ctx: LoginContext, target: LoginTarget, credential: string): Promise<OperationResult<"test_credential">> {
  const login = requireLogin(ctx, target, credential);
  const name = login.account.name;
  await refreshClaudeAccount(name, clock(ctx));
  const fresh = requireLogin(ctx, target, name);
  const standing = loginStanding(fresh);
  return { provider: target.provider, credential: name, ok: standing === "works", standing, detail: fresh.detail, model_count: null };
}

function nextFolder(logins: readonly ClaudeLoginReport[], provider: string): string {
  const root = claudeLoginsRoot();
  for (let n = 1; ; n += 1) {
    const folder = `login-${String(n)}`;
    if (!existsSync(join(root, folder)) && !existsSync(join(root, STAGING, folder)) && findLogin(logins, folder) === undefined && pendingSignIn(provider, folder) === undefined) return folder;
  }
}

function stagingFor(folder: string): string {
  const root = claudeLoginsRoot();
  const parent = join(root, STAGING);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = join(parent, folder);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });
  return staging;
}

function dropStaging(detail: SignInDetail): void {
  if (detail.kind !== "own") rmSync(detail.staging, { recursive: true, force: true });
}

async function stagedFlow(signIn: Omit<StagedSignIn, "staging">): Promise<{ flow: SignInFlow; detail: SignInDetail }> {
  const staging = stagingFor(signIn.folder);
  try {
    return { flow: await startClaudeLoginFlow(staging), detail: { ...signIn, staging } };
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

function startFailure(e: unknown): Error {
  return providerError(`Failed to start sign-in: ${e instanceof Error ? e.message : String(e)}`);
}

export async function startLoginSignIn(ctx: LoginContext, target: LoginTarget, args: OperationInput<"start_sign_in">): Promise<OperationResult<"start_sign_in">> {
  const { provider } = target;
  const now = clock(ctx);
  const logins = claudeLogins(now);
  const requested = args.credential?.trim() ?? "";
  const replacesOwn = logins.some((login) => login.account.configDir === undefined && !login.signed_out);
  let credential: string;
  let whose: string | null = null;
  let start: () => ReturnType<typeof stagedFlow>;
  if (args.add === true) {
    if (requested !== "" && pendingSignIn(provider, requested) === undefined) {
      requireNewName(logins, requested, target);
      if (existsSync(join(claudeLoginsRoot(), requested))) throw invalidRequest(`Directory ${join(claudeLoginsRoot(), requested)} already exists; choose another login name`);
    }
    credential = requested === "" ? nextFolder(logins, provider) : requested;
    start = () => stagedFlow({ kind: requested === "" ? "add" : "add_named", folder: credential, replacesOwn });
  } else {
    if (requested === "") throw invalidRequest(`Specify a login name to sign in, or add a new one with \`shore provider auth add ${provider}\``);
    const login = findLogin(logins, requested);
    if (login === undefined) throw notFound(`${provider} has no login named ${JSON.stringify(requested)}; add it with \`shore provider auth add ${provider} ${requested}\``);
    credential = login.account.name;
    const { folder } = login.account;
    if (folder !== undefined) whose = login.email;
    start = folder === undefined
      ? async () => ({ flow: await startClaudeLoginFlow(undefined), detail: { kind: "own", name: credential } })
      : () => stagedFlow({ kind: "again", folder, replacesOwn });
  }
  const { pending } = await beginSignIn(provider, credential, start, dropStaging, now).catch((e: unknown) => {
    throw startFailure(e);
  });
  return {
    provider,
    credential,
    url: pending.flow.url,
    expires_at: toRfc3339(pending.expiresAt),
    message: `Open this URL, sign in to ${whose ?? `the Claude account for "${credential}"`}, and paste the authorization code`,
  };
}

function describeSignedIn(name: string, signedIn: SignedIn): string {
  const who = [signedIn.email === name ? undefined : signedIn.email, signedIn.plan].filter((part) => part !== undefined).join(", ");
  return `Signed in "${name}"${who === "" ? "" : ` (${who})`}`;
}

function loginIn(folder: string, now: number): ClaudeLoginReport | undefined {
  return claudeLogins(now).find((login) => login.account.folder === folder);
}

function refuseTwin(email: string, now: number): void {
  const twin = claudeLogins(now).find((login) => login.account.configDir !== undefined && sameName(email, login.email));
  if (twin !== undefined) throw invalidRequest(`Account ${email} is already configured as "${twin.account.name}"; no login added. Sign in with a different Claude account (use a private browser window if auto-signed in).`);
}

function refuseOther(email: string, login: ClaudeLoginReport | undefined): void {
  if (login === undefined || login.email === null || sameName(email, login.email)) return;
  throw invalidRequest(otherAccountText(email, { name: login.account.name, email: login.email }, "Claude"));
}

function keepSignIn({ kind, folder, staging }: StagedSignIn, email: string | undefined, now: number): void {
  if (email !== undefined) {
    if (kind === "again") refuseOther(email, loginIn(folder, now));
    else refuseTwin(email, now);
  }
  const final = join(claudeLoginsRoot(), folder);
  if (kind === "again" && isDirectory(final)) renewClaudeSignIn(staging, final);
  else if (existsSync(final)) throw invalidRequest(`Directory ${final} was created concurrently; no login added. Choose another name.`);
  else renameSync(staging, final);
}

export async function finishLoginSignIn(ctx: LoginContext, target: LoginTarget, args: OperationInput<"finish_sign_in">): Promise<LoginChange> {
  const { provider } = target;
  const credential = args.credential.trim();
  const waiting = pendingSignIn<SignInDetail>(provider, credential);
  if (waiting === undefined) throw notFound(`No pending sign-in for "${credential}"; it may have timed out. Run \`shore provider auth login ${provider} ${credential}\` (or \`shore provider auth add ${provider}\` for a new login) to start again.`);
  const pasted = readPastedCode(args.code);
  if (pasted === undefined) throw invalidRequest("Incomplete authorization code: paste the full code including the # separator");
  if (pasted.state !== waiting.flow.state) throw invalidRequest("Authorization code state mismatch: use the code from the current sign-in URL");
  const taken = required(takeSignIn<SignInDetail>(provider, credential));
  let signedIn: SignedIn;
  try {
    signedIn = await taken.flow.submit(pasted.code, pasted.state);
  } catch (e) {
    taken.cleanup();
    throw providerError(`Claude rejected the authorization code (${e instanceof Error ? e.message : String(e)}); no changes made. Codes are single-use and expire quickly; start sign-in again.`);
  }
  const now = clock(ctx);
  const detail = taken.detail;
  const notes: string[] = [];
  let name: string;
  if (detail.kind === "own") {
    name = detail.name;
  } else {
    try {
      keepSignIn(detail, signedIn.email, now);
    } finally {
      taken.cleanup();
    }
    if (detail.kind === "add_named") {
      const fields: [string, string][] = [["name", toml(detail.folder)]];
      try {
        commit(ctx, target, (before) => appendTomlArrayTable(before, keysPath(provider), fields, providerPath(provider)), `naming login ${detail.folder}`);
      } catch (e) {
        notes.push(`using email as name because saving the custom name failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (detail.replacesOwn) notes.push(`${provider} now uses managed logins in ${claudeLoginsRoot()} instead of the daemon's default login`);
    name = loginIn(detail.folder, now)?.account.name ?? signedIn.email ?? detail.folder;
  }
  await refreshClaudeAccount(name, now);
  const used = claudeLogins(now).find((login) => login.in_use);
  if (used?.signed_out === true) useClaudeAccount(name, `"${used.account.name}" is signed out`);
  else if (used !== undefined && used.account.name !== name) notes.push(`${provider} still uses "${used.account.name}"`);
  return { file: target.file, message: `${describeSignedIn(name, signedIn)}${notes.length === 0 ? "" : `; ${notes.join("; ")}`}` };
}

export function cancelLoginSignIn(target: LoginTarget, credential: string): OperationResult<"cancel_sign_in"> {
  const ended = cancelSignIn(target.provider, credential.trim());
  return { provider: target.provider, credential, message: ended ? `Cancelled sign-in for "${credential}"; no changes made` : `No pending sign-in for "${credential}"` };
}
