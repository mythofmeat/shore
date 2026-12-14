import type { Handover, HandoverAsk } from "../../src/memory/compaction/handover.ts";
import type { CompactionRunDeps } from "../../src/memory/compaction/run.ts";

export const HANDOVER = "Ada and Mara talked about the lamp. It is lit.";

export function opensWith(handover: string): string {
  return `[Earlier messages in this thread were compacted. Handover summary:]\n\n${handover}\n\n[End of handover. Conversation continues below.]`;
}

export function writes(handover?: Handover, asked: HandoverAsk[] = []): CompactionRunDeps["handover"] {
  return async (_config, ask) => {
    asked.push(ask);
    return handover ?? { text: HANDOVER };
  };
}
