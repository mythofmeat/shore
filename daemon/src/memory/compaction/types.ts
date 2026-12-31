export interface ConversationMessage {
  role: string;
  isToolResultOnly: boolean;
}

export interface CompactionOutcome {
  conversationId: string;
  dryRun: boolean;
  compactedTurns: number;
  retainedTurns: number;
  keptUnread?: true;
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
      ? "Thread is empty; nothing to compact."
      : turns <= keepTurns
        ? `Nothing to archive: thread has ${countedTurns(turns)} and keep_turns is ${String(keepTurns)}. Use a smaller keep_turns value.`
        : "Nothing to archive before the first unread message.");
  }

  static changed(): CompactionError {
    return new CompactionError("changed", "Older messages changed during compaction (nothing archived). Try compacting again.");
  }

  static noHandover(reason: string, cause?: unknown): CompactionError {
    return new CompactionError("no_handover", `Failed to generate handover (nothing archived): ${reason}`, { cause });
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
