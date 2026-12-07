import { existsSync } from "node:fs";

import { indexedMessages } from "../memory/history_index.ts";
import type { HistoryIndexProgress } from "../memory/history_index_service.ts";
import type { HistoryIndexResult, IndexBackgroundStatus } from "../protocol/operations.ts";

export interface HistoryIndexSource {
  progressFor: (character: string) => HistoryIndexProgress | undefined;
  noteMutation?: (character: string) => void;
  now?: () => number;
}

export function historyIndexSection(
  source: HistoryIndexSource | undefined,
  character: string,
): HistoryIndexResult | null {
  if (source === undefined) return null;

  const progress = source.progressFor(character);
  if (progress === undefined) return null;

  let messages = 0;
  if (existsSync(progress.indexPath)) {
    try {
      messages = indexedMessages(progress.indexPath);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  const now = (source.now ?? (() => Date.now()))();
  return {
    path: progress.indexPath,
    messages,
    background: backgroundView(progress, now),
  };
}

function backgroundView(progress: HistoryIndexProgress, now: number): IndexBackgroundStatus {
  return {
    failures: progress.failures,
    ...(progress.lastError === undefined ? {} : { last_error: progress.lastError }),
    ...(progress.retryAt > now
      ? { retry_in_secs: Math.ceil((progress.retryAt - now) / 1000) }
      : {}),
  };
}
