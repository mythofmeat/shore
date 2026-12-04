import { discoverAddress } from "./address.ts";
import { probe, type Fetch } from "./connection.ts";
import { CLIENT_VERSION, skewHint } from "./skew.ts";
import type { Invocation } from "./spec.ts";

const PROBE_DEADLINE_MS = 2000;

export async function printVersion(invocation: Invocation, fetcher: Fetch = fetch): Promise<void> {
  const { terminal } = invocation;
  terminal.out(`shore ${CLIENT_VERSION}\n`);
  let addr = invocation.leading.addr;
  if (addr === undefined) {
    try {
      addr = discoverAddress(terminal);
    } catch (error) {
      terminal.out(`daemon: not found (${(error as Error).message})\n`);
      return;
    }
  }
  try {
    const daemon = await probe(addr, PROBE_DEADLINE_MS, fetcher);
    terminal.out(`daemon ${daemon} at ${addr}\n`);
    const hint = skewHint(CLIENT_VERSION, daemon);
    if (hint !== undefined) terminal.out(`${hint}\n`);
  } catch (error) {
    terminal.out(`daemon: not reachable at ${addr} (${(error as Error).message})\n`);
  }
}
