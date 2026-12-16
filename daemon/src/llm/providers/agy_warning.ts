import type { AcpUsage } from "../acp/types.ts";
import { AgyUnavailable } from "./agy_connection.ts";

const WARNING = "⚠";
const OUT_OF_QUOTA = /^⚠[^\n]*\bquota reached\b/iu;

export class AgyWarningHold {
  #held = "";

  take(chunk: string): string {
    if (this.#held === "" && !chunk.trimStart().startsWith(WARNING)) return chunk;
    this.#held += chunk;
    return "";
  }

  release(): string {
    const held = this.#held;
    this.#held = "";
    return held;
  }

  failure(usage: AcpUsage | undefined): AgyUnavailable | undefined {
    const said = this.#held.trim();
    if (said === "") return undefined;
    if (usage === undefined) return new AgyUnavailable(`agy could not run the turn: ${said}`);
    return OUT_OF_QUOTA.test(said) ? new AgyUnavailable(`agy could not finish the turn: ${said}`) : undefined;
  }
}
