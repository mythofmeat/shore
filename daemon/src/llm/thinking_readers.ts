import { claudeVersion } from "./claude_version.ts";

export interface ThinkingModel {
  provider: string;
  model: string;
}

interface Readable {
  upTo: Readonly<Record<string, readonly [number, number]>>;
  also?: readonly string[];
}

const FABLE_5_2: Readable = { upTo: { opus: [5, 5], sonnet: [5, 5], haiku: [5, 5], fable: [5, 2], mythos: [5, 2] } };
const FABLE_5_1: Readable = { upTo: { opus: [5, 5], sonnet: [5, 0], haiku: [4, 5], fable: [5, 1], mythos: [5, 1] } };

const READS: Readonly<Record<string, Readable>> = {
  "opus-5.6": { upTo: { opus: [5, 6], sonnet: [5, 6], haiku: [5, 5] }, also: ["fable-5.2", "mythos-5.2"] },
  "sonnet-5.6": { upTo: { opus: [5, 5], sonnet: [5, 6], haiku: [5, 5] } },
  "fable-5.2": FABLE_5_2,
  "mythos-5.2": FABLE_5_2,
  "fable-5.1": FABLE_5_1,
  "mythos-5.1": FABLE_5_1,
  "opus-5.5": { upTo: { opus: [5, 5], sonnet: [5, 5], haiku: [5, 5] } },
  "sonnet-5.5": { upTo: { opus: [4, 8], sonnet: [5, 5], haiku: [5, 5] } },
  "haiku-5.5": { upTo: { opus: [4, 8], sonnet: [5, 0], haiku: [5, 5] } },
};

function claudeReads(reader: string, writer: string): boolean {
  const by = claudeVersion(reader);
  const from = claudeVersion(writer);
  if (by === undefined || from === undefined) return false;
  const readable = READS[`${by.family}-${String(by.major)}.${String(by.minor)}`];
  if (readable === undefined) return false;
  if (readable.also?.includes(`${from.family}-${String(from.major)}.${String(from.minor)}`) === true) return true;
  const newest = readable.upTo[from.family];
  return newest !== undefined && (from.major < newest[0] || (from.major === newest[0] && from.minor <= newest[1]));
}

export function readsThinkingOf(reader: ThinkingModel, writer: ThinkingModel): boolean {
  return reader.provider === writer.provider && (reader.model === writer.model || claudeReads(reader.model, writer.model));
}
