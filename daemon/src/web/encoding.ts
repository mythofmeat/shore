export const CONTENT_CODINGS = ["br", "gzip"] as const;
export type ContentCoding = (typeof CONTENT_CODINGS)[number];

function weights(header: string): Map<string | undefined, number> {
  const weighed = new Map<string | undefined, number>();
  for (const part of header.split(",")) {
    const [name, ...params] = part.split(";").map((piece) => piece.trim().toLowerCase());
    const q = params.find((param) => param.startsWith("q="));
    weighed.set(name, q === undefined ? 1 : Number(q.slice(2)));
  }
  return weighed;
}

export function chosenCoding(acceptEncoding: string | null, offered: ReadonlyMap<ContentCoding, unknown>): ContentCoding | undefined {
  const weighed = weights(acceptEncoding ?? "");
  let best: ContentCoding | undefined;
  let bestWeight = 0;
  for (const coding of CONTENT_CODINGS) {
    const weight = weighed.get(coding) ?? weighed.get("*") ?? 0;
    if (offered.has(coding) && weight > bestWeight) {
      best = coding;
      bestWeight = weight;
    }
  }
  return best;
}
