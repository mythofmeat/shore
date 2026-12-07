export type ResultMeasure = "chars" | "bytes";

export function measuredSize(text: string, measure: ResultMeasure): number {
  return measure === "bytes" ? Buffer.byteLength(text) : Array.from(text).length;
}
