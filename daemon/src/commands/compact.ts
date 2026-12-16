import { shoreLog } from "../log.ts";


import type { LoadedConfig } from "../config/loader.ts";
import { writeHandover, type HandoverDeps } from "../memory/compaction/handover.ts";
import { runCompactionPass, type CompactionRunDeps } from "../memory/compaction/run.ts";
import type { SegmentLabelDeps } from "../memory/compaction/label.ts";
import { CompactionError, type CompactionOutcome } from "../memory/compaction/types.ts";
import { CommandError, invalidRequest, providerError } from "./errors.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
type Args = OperationInput<"compact">;

export interface CompactEngine {
  readonly characterName: string;
  readonly thread: string;
}

export interface CompactContext {
  config: LoadedConfig;
  handover: HandoverDeps;
  label?: SegmentLabelDeps["generate"];
  signal?: AbortSignal | undefined;
  repoint?: (character: string, config: LoadedConfig, thread: string) => Promise<void>;
  underWay?: CompactionRunDeps["underWay"];
}

export async function compact(
  engine: CompactEngine,
  ctx: CompactContext,
  args: Args,
): Promise<OperationResult<"compact">> {
  const dryRun = args.dry_run ?? false;
  const keepTurnsOverride = args.keep_turns ?? undefined;
  const focus = args.focus?.trim() ?? "";
  const character = engine.characterName;

  const runPass = async (keepTurns: number | undefined): Promise<CompactionOutcome> => await runCompactionPass(
    character,
    {
      config: ctx.config,
      handover: async (config, ask) => await writeHandover(config, ctx.handover, ask),
      afterArchive: async (thread) => { await ctx.repoint?.(character, ctx.config, thread); },
      ...(ctx.underWay === undefined ? {} : { underWay: ctx.underWay }),
    },
    {
      dryRun,
      thread: engine.thread,
      ...(keepTurns === undefined ? {} : { keepTurnsOverride: keepTurns }),
      ...(focus === "" ? {} : { focus }),
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    },
  );

  let outcome: CompactionOutcome;
  try {
    outcome = await runPass(keepTurnsOverride);
  } catch (e) {
    if (e instanceof CompactionError && e.kind === "insufficient_messages" && keepTurnsOverride === undefined) {
      try {
        outcome = await runPass(0);
      } catch (fallbackError) {
        if (fallbackError instanceof CompactionError) {
          if (fallbackError.kind === "busy" || fallbackError.kind === "changed") throw new CommandError("busy", fallbackError.message);
          if (fallbackError.kind === "insufficient_messages") throw invalidRequest(fallbackError.message);
          if (fallbackError.kind === "no_handover") throw providerError(fallbackError.message);
        }
        throw fallbackError;
      }
    } else {
      if (e instanceof CompactionError) {
        if (e.kind === "busy" || e.kind === "changed") throw new CommandError("busy", e.message);
        if (e.kind === "insufficient_messages") throw invalidRequest(e.message);
        if (e.kind === "no_handover") throw providerError(e.message);
      }
      throw e;
    }
  }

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
    ...(outcome.handover === undefined ? {} : { handover: outcome.handover }),
  };
}
