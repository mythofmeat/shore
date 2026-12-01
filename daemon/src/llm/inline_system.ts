import type { ContentBlock } from "../engine/types.ts";
import type { WireMessage } from "./types.ts";

export type ConversationTurn = WireMessage & { role: "user" | "assistant" };

export interface FoldedTurns {
  turns: ConversationTurn[];
  transientTail: number[];
}

function isConversationTurn(turn: WireMessage): turn is ConversationTurn {
  return turn.role !== "system";
}

export function foldInlineSystemMessagesWithTail(turns: readonly WireMessage[]): FoldedTurns {
  const folded: { turn: ConversationTurn; tail: number }[] = [];
  for (const turn of turns) {
    if (isConversationTurn(turn)) {
      folded.push({ turn, tail: turn.transient_tail ?? 0 });
      continue;
    }
    const text = turn.content
      .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    const prev = folded.at(-1);
    if (prev?.turn.role === "user") {
      prev.turn = { ...prev.turn, content: [...prev.turn.content, { type: "text", text }] };
      prev.tail += 1;
      continue;
    }
    folded.push({ turn: { role: "user", content: [{ type: "text", text }] }, tail: 1 });
  }
  return { turns: folded.map(({ turn }) => turn), transientTail: folded.map(({ tail }) => tail) };
}

export function foldInlineSystemMessages(turns: readonly WireMessage[]): ConversationTurn[] {
  return foldInlineSystemMessagesWithTail(turns).turns;
}

export function translatesToAnthropic(model: string): boolean {
  return model.startsWith("anthropic/");
}
