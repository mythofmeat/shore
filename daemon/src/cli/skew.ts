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
  [-1, "Upgrade the client."],
  [1, "Upgrade the daemon, or restart it if it has been upgraded."],
]);

export function skewHint(client: string, daemon: string | undefined): string | undefined {
  if (daemon === undefined) return undefined;
  const ours = numbers(client);
  const theirs = numbers(daemon);
  if (ours === undefined || theirs === undefined) return undefined;
  const advice = ADVICE.get(compared(ours, theirs));
  return advice === undefined ? undefined : `This client is ${client} and the daemon is ${daemon}. ${advice}`;
}

export class UnreadableResult extends Error {
  constructor(name: string, daemon: string | undefined) {
    const hint = skewHint(CLIENT_VERSION, daemon);
    super(`couldn't read the daemon's answer to \`${name}\`: it doesn't match what this CLI expects${hint === undefined ? "" : `\n${hint}`}`);
  }
}
