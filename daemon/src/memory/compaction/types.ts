export interface ConversationMessage {
  role: string;
  isToolResultOnly: boolean;
}

export interface CompactionOutcome {
  conversationId: string;
  dryRun: boolean;
  compactedTurns: number;
  retainedTurns: number;
  handover?: string;
}

export type CompactionErrorKind =
  | "insufficient_messages"
  | "conversation"
  | "busy"
  | "changed"
  | "no_handover";

const countedTurns = (count: number): string => `${String(count)} turn${count === 1 ? "" : "s"}`;

export class CompactionError extends Error {
  readonly kind: CompactionErrorKind;

  constructor(kind: CompactionErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
    this.name = "CompactionError";
  }

  static insufficientMessages(turns: number, keepTurns: number): CompactionError {
    return new CompactionError("insufficient_messages", turns === 0
      ? "There's nothing in this thread to compact."
      : turns <= keepTurns
        ? `This thread has ${countedTurns(turns)} and a compaction keeps the last ${String(keepTurns)}, so there is nothing to archive. Keep fewer to compact it.`
        : "There's nothing to archive before the first message you haven't read.");
  }

  static changed(): CompactionError {
    return new CompactionError("changed", "The thread's older messages changed while the handover was being written, so nothing was archived. Compact it again.");
  }

  static noHandover(reason: string, cause?: unknown): CompactionError {
    return new CompactionError("no_handover", `The handover couldn't be written, so nothing was archived: ${reason}`, { cause });
  }

  static conversationManager(detail: string): CompactionError {
    return new CompactionError("conversation", `conversation: ${detail}`);
  }

  static busy(thread: string): CompactionError {
    return new CompactionError("busy", `Thread ${thread} is already being compacted`);
  }
}

export interface ConversationManager {
  archiveAndRetain(
    conversationId: string,
    params: {
      keepLastN: number;
      activeContent: string;
      excluded?: boolean;
      note?: string;
      handover?: string;
      label?: string;
    },
  ): Promise<string>;
}
