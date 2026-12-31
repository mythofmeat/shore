import { rmSync } from "node:fs";

import { isLoginFolderName } from "../config/providers.ts";
import { agyLimitName, agyPlanWindow } from "../ledger/agy_plan_limits.ts";
import { toRfc3339 } from "../ledger/zoned.ts";
import { AGY_ACCOUNT_REFRESH_MS, agyAccount, agyAccountReading, agyLogins, forgetAgyAccount, refreshAgyAccount } from "../llm/agy_account.ts";
import { shellWord } from "../llm/claude_accounts.ts";
import { OWN_SIGN_IN_PROVIDER } from "../llm/credentials.ts";
import type { SignInFlow } from "../llm/claude_sign_in.ts";
import { describeError } from "../llm/errors.ts";
import { beginSignIn, cancelSignIn, otherAccountText, pendingSignIn, sameName, takeSignIn } from "../llm/sign_in.ts";
import { AGY_UNNAMED_LOGIN, emailSignedIn, isSignedIn, type AgyLoginState } from "../llm/providers/agy_accounts.ts";
import type { AgyLogins } from "../llm/providers/agy_connection.ts";
import { AGY_SIGNED_OUT, type AgyAccount, type AgyLimit } from "../llm/providers/agy_usage.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { CredentialStanding, CredentialStatus, CredentialWindow } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { busy, invalidRequest, notFound, providerError } from "./errors.ts";

interface SignInDetail {
  staging: string;
  name: string | undefined;
  renews: AgyLoginState | undefined;
}

function standingOf(account: AgyAccount | undefined): CredentialStanding {
  if (account?.signedIn === undefined) return "not_checked";
  if (!account.signedIn) return "signed_out";
  return account.limits.some((limit) => limit.percentLeft <= 0) ? "over_quota" : "works";
}

function windowOf(limit: AgyLimit): CredentialWindow {
  const label = `${limit.group} ${limit.label.replace(/\s*remaining$/i, "").toLowerCase()}`.trim();
  const window = agyPlanWindow(limit.label);
  return { window: window === undefined ? label : agyLimitName(limit.group, window), label, percent_used: (100 - limit.percentLeft) / 100, resets_at: limit.resetsAt ?? null };
}

export function agySignInCommand(provider: string, login?: string): string {
  return `shore provider auth login ${provider}${login === undefined ? "" : ` ${shellWord(login)}`}`;
}

function known(): readonly AgyLoginState[] {
  return agyLogins()?.logins ?? [];
}

function found(raw: string): AgyLoginState | undefined {
  const wanted = raw.trim();
  const logins = known();
  return logins.find(({ name }) => name === wanted) ?? logins.find(({ name, email }) => sameName(name, wanted) || sameName(email, wanted));
}

function requireLogin(provider: string, raw: string): AgyLoginState {
  const login = found(raw);
  if (login !== undefined) return login;
  const names = known().map(({ name }) => name);
  throw notFound(names.length === 0
    ? `Nobody is signed in to ${provider} yet; sign in with \`${agySignInCommand(provider)}\``
    : `${provider} has no login named ${JSON.stringify(raw)} (available: ${names.join(", ")})`);
}

function requireNewName(provider: string, name: string, except?: AgyLoginState): void {
  if (!isLoginFolderName(name)) throw invalidRequest(`Invalid login name ${JSON.stringify(name)}: must start with a letter or digit and contain only letters, digits, ., _, @, + and -`);
  const taken = found(name);
  if (taken !== undefined && taken.id !== except?.id) throw invalidRequest(`${provider} already has a login named ${JSON.stringify(taken.name)}${taken.email === undefined || taken.email === taken.name ? "" : ` (${taken.email})`}; choose another name`);
}

function credentialOf(provider: string, login: AgyLoginState | undefined): CredentialStatus {
  const reading = agyAccount(login?.id);
  const account = login?.signedIn === false ? { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] } : reading?.account;
  const standing = standingOf(account);
  return {
    name: login?.name ?? AGY_UNNAMED_LOGIN,
    kind: login === undefined ? "none" : "login",
    enabled: true,
    standing,
    detail: account === undefined || account.detail === "" ? null : account.detail,
    hint: login?.email ?? null,
    env: null,
    checked_at: reading === undefined ? null : toRfc3339(reading.checkedAt),
    pinned: false,
    in_use: login?.inUse ?? true,
    warn_on_fallback: false,
    limit: null,
    usage: null,
    windows: (account?.limits ?? []).map(windowOf),
    ...(login?.next === true ? { next: true } : {}),
    ...(agyAccountReading(login?.id) ? { checking: true } : {}),
    ...(standing === "signed_out" ? { login_command: agySignInCommand(provider, login?.name) } : {}),
  };
}

export function agyCredentials(provider: string): CredentialStatus[] {
  const logins = known();
  return logins.length === 0 ? [credentialOf(provider, undefined)] : logins.map((login) => credentialOf(provider, login));
}

export async function testAgySignIn(provider: string, credential: string, now: number): Promise<OperationResult<"test_credential">> {
  const login = known().length === 0 ? undefined : requireLogin(provider, credential);
  await refreshAgyAccount(0, now, login?.id);
  const { name, standing, detail } = credentialOf(provider, login);
  return { provider, credential: name, ok: standing === "works", standing, detail: detail ?? "signed in", model_count: null };
}

function doing(running: number): string {
  return running === 1 ? "the reply in progress has finished" : `the ${String(running)} replies in progress have finished`;
}

export function useAgyLogin(provider: string, credential: string | null, now: number): string {
  if (credential === null) throw invalidRequest(`${provider} uses the login you choose; specify one with \`shore provider auth use ${provider} <name>\``);
  const login = requireLogin(provider, credential);
  if (credentialOf(provider, login).standing === "signed_out") throw invalidRequest(`"${login.name}" is signed out; sign in first with \`${agySignInCommand(provider, login.name)}\``);
  const waitsFor = required(agyLogins()).use(login.id);
  void refreshAgyAccount(0, now, login.id);
  return waitsFor === 0 ? `${provider} now uses "${login.name}"` : `${provider} switches to "${login.name}" when ${doing(waitsFor)}`;
}

export function renameAgyLogin(provider: string, args: OperationInput<"update_credential">): string {
  const login = requireLogin(provider, args.credential);
  const name = args.rename?.trim();
  if (name === undefined || args.secret !== undefined || args.enabled !== undefined || args.warn_on_fallback !== undefined) {
    throw invalidRequest(`Logins of ${provider} can be renamed, and have nothing else to change; to sign "${login.name}" in again, use \`${agySignInCommand(provider, login.name)}\``);
  }
  requireNewName(provider, name, login);
  required(agyLogins()).rename(login.id, name);
  return `${provider} login "${login.name}": renamed to "${name}"`;
}

export async function removeAgyLogin(provider: string, credential: string): Promise<string> {
  const login = requireLogin(provider, credential);
  const logins = required(agyLogins());
  if (login.inUse && logins.running > 0) throw busy(`"${login.name}" is in use; remove it when ${doing(logins.running)}`);
  const others = login.inUse ? known().filter((other) => other.id !== login.id && other.signedIn) : [];
  const instead = others.find((other) => credentialOf(provider, other).standing !== "signed_out") ?? others[0];
  cancelSignIn(OWN_SIGN_IN_PROVIDER, login.name);
  await logins.remove(login.id, instead?.id);
  forgetAgyAccount(login.id);
  const after = instead === undefined ? "" : `; active login switched to "${instead.name}"`;
  return `Removed ${provider} login "${login.name}" (credentials deleted)${after}`;
}

function newLogin(): string {
  let n = known().length + 1;
  const taken = (name: string): boolean => found(name) !== undefined || pendingSignIn(OWN_SIGN_IN_PROVIDER, name) !== undefined;
  while (taken(`login-${String(n)}`)) n += 1;
  return `login-${String(n)}`;
}

function signedInBefore(provider: string, requested: string): AgyLoginState | undefined {
  const logins = known();
  if (requested === "") return logins.find((login) => login.inUse) ?? logins[0];
  if (logins.length === 0 && sameName(requested, AGY_UNNAMED_LOGIN)) return undefined;
  const login = found(requested);
  if (login === undefined) throw notFound(`${provider} has no login named ${JSON.stringify(requested)}; add it with \`shore provider auth add ${provider} ${shellWord(requested)}\``);
  return login;
}

async function signInFlow(name: string | undefined, renews: AgyLoginState | undefined) {
  const logins = agyLogins();
  if (logins === undefined) throw new Error("this daemon has no agy to sign in");
  const { url, staging, close, submit } = await logins.signIn();
  const detail: SignInDetail = { staging, name, renews };
  const flow: SignInFlow = {
    url,
    state: "",
    close,
    submit: (code) => submit(code).then(() => ({})),
  };
  return { detail, flow };
}

function dropStaging({ staging }: SignInDetail): void {
  rmSync(staging, { recursive: true, force: true });
}

export async function startAgyLogin(provider: string, args: OperationInput<"start_sign_in">, now: number): Promise<OperationResult<"start_sign_in">> {
  const requested = args.credential?.trim() ?? "";
  const renews = args.add === true ? undefined : signedInBefore(provider, requested);
  const name = args.add === true && requested !== "" ? requested : undefined;
  if (name !== undefined) requireNewName(provider, name);
  const credential = renews?.name ?? name ?? (args.add === true ? newLogin() : AGY_UNNAMED_LOGIN);
  const { pending } = await beginSignIn(OWN_SIGN_IN_PROVIDER, credential, () => signInFlow(name, renews), dropStaging, now).catch((e: unknown) => {
    throw providerError(`Failed to start sign-in: ${describeError(e)}`);
  });
  const account = renews === undefined ? "the Google account for agy" : renews.email ?? `the Google account of "${renews.name}"`;
  return { provider, credential, url: pending.flow.url, expires_at: toRfc3339(pending.expiresAt), message: `Open this URL, sign in to ${account}, and paste the authorization code or callback URL` };
}

async function kept(provider: string, logins: AgyLogins, { staging, name, renews }: SignInDetail): Promise<string> {
  const email = emailSignedIn(staging);
  if (renews?.email !== undefined && email !== undefined && !sameName(email, renews.email)) {
    throw invalidRequest(otherAccountText(email, { name: renews.name, email: renews.email }, "Google"));
  }
  const twin = renews ?? known().find((login) => sameName(login.email, email));
  if (twin === undefined) return await logins.add(staging, name);
  if (renews === undefined && credentialOf(provider, twin).standing !== "signed_out") {
    throw invalidRequest(`Account ${String(email)} is already configured as "${twin.name}"; no login added. Sign in with a different Google account (use a private browser window if auto-signed in).`);
  }
  await logins.renew(twin.id, staging);
  return twin.id;
}

function inUse(provider: string): CredentialStatus | undefined {
  return agyCredentials(provider).find((credential) => credential.in_use);
}

async function verified(provider: string, id: string | undefined, now: number): Promise<string> {
  forgetAgyAccount(id);
  await refreshAgyAccount(AGY_ACCOUNT_REFRESH_MS, now, id);
  const login = known().find((each) => each.id === id);
  const { name, standing, detail } = credentialOf(provider, login);
  if (standing !== "works" && standing !== "over_quota") return `agy accepted the code, but Shore could not verify the sign-in: ${detail ?? "failed to read agy account"}`;
  if (login === undefined) return `Signed ${provider} in to Google; agy keeps its sign-in in this computer's keyring, which holds one account at a time`;
  const used = inUse(provider)?.name;
  return `Signed in "${name}"${used === undefined || used === name ? "" : `; ${provider} still uses "${used}"`}`;
}

export async function finishAgyLogin(provider: string, args: OperationInput<"finish_sign_in">, now: number): Promise<string> {
  const credential = args.credential.trim();
  if (pendingSignIn(OWN_SIGN_IN_PROVIDER, credential) === undefined) {
    throw notFound(`No pending sign-in for ${provider}; it may have timed out. Run \`${agySignInCommand(provider)}\` to start again.`);
  }
  const code = args.code.trim();
  if (code === "" || /\s/.test(code)) throw invalidRequest("Invalid input: paste the authorization code or full callback URL on a single line.");
  const taken = required(takeSignIn<SignInDetail>(OWN_SIGN_IN_PROVIDER, credential));
  const logins = required(agyLogins());
  try {
    await taken.flow.submit(code, "").catch((e: unknown) => {
      throw providerError(`agy rejected the authorization code (${describeError(e)}); no changes made. Codes are single-use and expire quickly; start sign-in again.`);
    });
    if (!isSignedIn(taken.detail.staging)) {
      logins.restart();
      return await verified(provider, undefined, now);
    }
    const id = await kept(provider, logins, taken.detail);
    if (inUse(provider)?.standing === "signed_out") logins.use(id);
    return await verified(provider, id, now);
  } finally {
    taken.cleanup();
  }
}

export function cancelAgyLogin(provider: string, credential: string): OperationResult<"cancel_sign_in"> {
  const ended = cancelSignIn(OWN_SIGN_IN_PROVIDER, credential.trim());
  return { provider, credential, message: ended ? `Cancelled sign-in for ${provider}; no changes made` : `No pending sign-in for ${provider}` };
}
