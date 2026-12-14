import type { Handover, HandoverAsk } from "../../src/memory/compaction/handover.ts";
import type { CompactionRunDeps } from "../../src/memory/compaction/run.ts";

export const HANDOVER = "Ada and Mara talked about the lamp. It is lit.";

export function opensWith(handover: string): string {
  return `[The conversation before this was compacted. This is the handover you wrote from it:]\n\n${handover}\n\n[The handover ends here, and the conversation goes on.]`;
}

export function writes(handover?: Handover, asked: HandoverAsk[] = []): CompactionRunDeps["handover"] {
  return async (_config, ask) => {
    asked.push(ask);
    return handover ?? { text: HANDOVER };
  };
}
