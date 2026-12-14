import { version } from "../../package.json";

export const CLIENT_VERSION: string = version;

function numbers(text: string): number[] | undefined {
  const parts = (text.split(/[-+]/)[0] ?? "").split(".");
  return parts.every((part) => /^\d+$/.test(part)) ? parts.map(Number) : undefined;
}

function compared(a: readonly number[], b: readonly number[]): number {
  for (const [index, part] of a.entries()) {
    const other = b[index];
    if (other === undefined) return 1;
    if (part !== other) return Math.sign(part - other);
  }
  return Math.sign(a.length - b.length);
}

const ADVICE = new Map([
  [-1, "Upgrade the CLI."],
  [1, "Upgrade or restart the daemon."],
]);

export function skewHint(client: string, daemon: string | undefined): string | undefined {
  if (daemon === undefined) return undefined;
  const ours = numbers(client);
  const theirs = numbers(daemon);
  if (ours === undefined || theirs === undefined) return undefined;
  const advice = ADVICE.get(compared(ours, theirs));
  return advice === undefined ? undefined : `Client version is ${client}, daemon version is ${daemon}. ${advice}`;
}

export class UnreadableResult extends Error {
  constructor(name: string, daemon: string | undefined) {
    const hint = skewHint(CLIENT_VERSION, daemon);
    super(`invalid response for \`${name}\`: incompatible with this CLI version${hint === undefined ? "" : `\n${hint}`}`);
  }
}
