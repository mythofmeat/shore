const RETRYING = /\] Run: attempt \d+ failed \((.*)\), retrying in (\S+)$/;

export function agyRetryNotice(line: string): string | undefined {
  const found = RETRYING.exec(line);
  if (found === null) return undefined;
  const wait = String(found[2]).replace(/\.\d+(?=s$)/, "");
  return `agy's model call failed (${String(found[1])}); agy is trying again in ${wait}`;
}
