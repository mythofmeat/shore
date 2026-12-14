import { toRfc3339 } from "../ledger/zoned.ts";
import { agyAccount, refreshAgyAccount, startAgySignIn } from "../llm/agy_account.ts";
import { OWN_SIGN_IN_PROVIDER } from "../llm/credentials.ts";
import { describeError } from "../llm/errors.ts";
import { beginSignIn, cancelSignIn, pendingSignIn, takeSignIn } from "../llm/sign_in.ts";
import type { AgyAccount, AgyLimit } from "../llm/providers/agy_usage.ts";
import type { OperationResult } from "../operations/types.ts";
import type { CredentialStanding, CredentialStatus, CredentialWindow } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { invalidRequest, notFound, providerError } from "./errors.ts";

export const AGY_CREDENTIAL = "google";

function standingOf(account: AgyAccount | undefined): CredentialStanding {
  if (account?.signedIn === undefined) return "not_checked";
  if (!account.signedIn) return "signed_out";
  return account.limits.some((limit) => limit.percentLeft <= 0) ? "over_quota" : "works";
}

function windowOf(limit: AgyLimit): CredentialWindow {
  const label = `${limit.group} ${limit.label.replace(/\s*remaining$/i, "").toLowerCase()}`.trim();
  return { window: label, label, percent_used: (100 - limit.percentLeft) / 100, resets_at: limit.resetsAt ?? null, limit: 1, limit_set: false, at_limit: false };
}

export function agySignInCommand(provider: string): string {
  return `shore provider auth login ${provider}`;
}

export function agyCredential(provider: string): CredentialStatus {
  const reading = agyAccount();
  const account = reading?.account;
  const standing = standingOf(account);
  return {
    name: AGY_CREDENTIAL,
    kind: "none",
    enabled: true,
    standing,
    detail: account === undefined || account.detail === "" ? null : account.detail,
    hint: null,
    env: null,
    checked_at: reading === undefined ? null : toRfc3339(reading.checkedAt),
    pinned: false,
    in_use: true,
    warn_on_fallback: false,
    limit: null,
    usage: null,
    windows: (account?.limits ?? []).map(windowOf),
    ...(standing === "signed_out" ? { login_command: agySignInCommand(provider) } : {}),
  };
}

export async function testAgySignIn(provider: string, now: number): Promise<OperationResult<"test_credential">> {
  await refreshAgyAccount(0, now);
  const { standing, detail } = agyCredential(provider);
  return { provider, credential: AGY_CREDENTIAL, ok: standing === "works", standing, detail: detail ?? "signed in", model_count: null };
}

export const AGY_SIGN_IN_STEPS = "Open this URL, sign in to the Google account for agy, and paste the authorization code or callback URL.";

export async function startAgyLogin(provider: string, now: number): Promise<OperationResult<"start_sign_in">> {
  const { pending } = await beginSignIn(OWN_SIGN_IN_PROVIDER, AGY_CREDENTIAL, async () => ({ flow: await startAgySignIn(), detail: null }), () => {}, now).catch((e: unknown) => {
    throw providerError(`Failed to start sign-in: ${describeError(e)}`);
  });
  return { provider, credential: AGY_CREDENTIAL, url: pending.flow.url, expires_at: toRfc3339(pending.expiresAt), message: AGY_SIGN_IN_STEPS };
}

export async function finishAgyLogin(provider: string, pasted: string, now: number): Promise<string> {
  if (pendingSignIn(OWN_SIGN_IN_PROVIDER, AGY_CREDENTIAL) === undefined) {
    throw notFound(`No pending sign-in for ${provider}; it may have timed out. Run \`${agySignInCommand(provider)}\` to start again.`);
  }
  const code = pasted.trim();
  if (code === "" || /\s/.test(code)) throw invalidRequest("Invalid input: paste the authorization code or full callback URL on a single line.");
  const taken = required(takeSignIn(OWN_SIGN_IN_PROVIDER, AGY_CREDENTIAL));
  try {
    await taken.flow.submit(code, "");
  } catch (e) {
    throw providerError(`agy rejected the authorization code (${describeError(e)}); no changes made. Codes are single-use and expire quickly; start sign-in again.`);
  }
  await refreshAgyAccount(0, now);
  const { standing, detail } = agyCredential(provider);
  return standing === "works" || standing === "over_quota" ? `Signed ${provider} in to Google` : `agy accepted the code, but Shore could not verify the sign-in: ${detail ?? "failed to read agy account"}`;
}

export function cancelAgyLogin(provider: string): OperationResult<"cancel_sign_in"> {
  const ended = cancelSignIn(OWN_SIGN_IN_PROVIDER, AGY_CREDENTIAL);
  return { provider, credential: AGY_CREDENTIAL, message: ended ? `Cancelled sign-in for ${provider}; no changes made` : `No pending sign-in for ${provider}` };
}
