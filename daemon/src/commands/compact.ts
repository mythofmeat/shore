import { shoreLog } from "../log.ts";


import type { LoadedConfig } from "../config/loader.ts";
import { runCompactionPass, type CompactionRunDeps } from "../memory/compaction/run.ts";
import type { SegmentLabelDeps } from "../memory/compaction/label.ts";
import { CompactionError, type CompactionOutcome } from "../memory/compaction/types.ts";
import { CommandError, invalidRequest } from "./errors.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
type Args = OperationInput<"compact">;

export interface CompactEngine {
  readonly characterName: string;
  readonly thread: string;
}

export interface CompactContext {
  config: LoadedConfig;
  run: Omit<CompactionRunDeps, "config">;
  label?: SegmentLabelDeps["generate"];
  repoint?: (character: string, config: LoadedConfig, thread: string) => Promise<void>;
}

export async function compact(
  engine: CompactEngine,
  ctx: CompactContext,
  args: Args,
): Promise<OperationResult<"compact">> {
  const dryRun = args.dry_run ?? false;
  const keepTurnsOverride = args.keep_turns ?? undefined;
  const character = engine.characterName;

  let outcome: CompactionOutcome | undefined;
  try {
    outcome = await runCompactionPass(
      character,
      {
        config: ctx.config,
        afterArchive: async (thread) => { await ctx.repoint?.(character, ctx.config, thread); },
      },
      {
        dryRun,
        thread: engine.thread,
        ...(keepTurnsOverride === undefined ? {} : { keepTurnsOverride }),
      },
    );
  } catch (e) {
    if (e instanceof CompactionError && e.kind === "busy") throw new CommandError("busy", e.message);
    if (e instanceof CompactionError && e.kind === "insufficient_messages") throw invalidRequest(e.message);
    throw e;
  }

  if (outcome === undefined) throw invalidRequest("No messages to compact");

  shoreLog.info(
    `shore: archived the conversation for ${character} ` +
      `(dry_run=${String(outcome.dryRun)}, compacted_turns=${String(outcome.compactedTurns)}, ` +
      `retained_turns=${String(outcome.retainedTurns)})`,
  );
  return {
    status: "rotated",
    character,
    dry_run: outcome.dryRun,
    compacted_turns: outcome.compactedTurns,
    retained_turns: outcome.retainedTurns,
  };
}
