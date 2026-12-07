import { toRfc3339 } from "../ledger/zoned.ts";
import { agyAccount, refreshAgyAccount } from "../llm/agy_account.ts";
import type { AgyAccount, AgyLimit } from "../llm/providers/agy_usage.ts";
import type { OperationResult } from "../operations/types.ts";
import type { CredentialStanding, CredentialStatus, CredentialWindow } from "../protocol/operations.ts";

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

export function agyCredential(): CredentialStatus {
  const reading = agyAccount();
  const account = reading?.account;
  return {
    name: AGY_CREDENTIAL,
    kind: "none",
    enabled: true,
    standing: standingOf(account),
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
  };
}

export async function testAgySignIn(provider: string, now: number): Promise<OperationResult<"test_credential">> {
  await refreshAgyAccount(0, now);
  const { standing, detail } = agyCredential();
  return { provider, credential: AGY_CREDENTIAL, ok: standing === "works", standing, detail: detail ?? "signed in", model_count: null };
}
