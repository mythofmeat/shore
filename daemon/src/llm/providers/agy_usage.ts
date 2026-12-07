import type { AgyOutput } from "./agy_profile.ts";

export interface AgyLimit {
  group: string;
  label: string;
  percentLeft: number;
  resetsAt: string | undefined;
}

export interface AgyAccount {
  signedIn: boolean | undefined;
  detail: string;
  limits: AgyLimit[];
}

export const AGY_SIGNED_OUT = "agy is not signed in to a Google account";

const PERCENT = /^(\d+(?:\.\d+)?)%$/;

export function parseAgyUsage(out: string): AgyLimit[] {
  return out.split("\n").flatMap((line) => {
    const [group = "", label = "", percent = "", reset = ""] = line.split("\t").map((part) => part.trim());
    const left = PERCENT.exec(percent)?.[1];
    if (left === undefined) return [];
    return [{ group, label, percentLeft: Number(left), resetsAt: Number.isNaN(Date.parse(reset)) ? undefined : reset }];
  });
}

export function agyAccountOf(output: AgyOutput): AgyAccount {
  if (output.code === 0) return { signedIn: true, detail: "", limits: parseAgyUsage(output.out) };
  const said = `${output.err}\n${output.out}`.trim().split("\n")[0] ?? "";
  if (/sign in/i.test(said)) return { signedIn: false, detail: AGY_SIGNED_OUT, limits: [] };
  return { signedIn: undefined, detail: `\`agy usage\` failed: ${said === "" ? `exit code ${String(output.code)}` : said}`, limits: [] };
}
