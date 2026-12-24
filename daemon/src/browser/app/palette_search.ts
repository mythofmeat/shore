export interface Searchable { label: string; detail?: string; keywords?: string; yields?: boolean }

const PLACES = ["inside a detail's word", "inside a keyword", "a detail's word", "inside a label's word", "a keyword", "the start of a label's word", "a label's word"] as const;
type Place = (typeof PLACES)[number];

const LETTER = /[\p{L}\p{N}]/u;

function rank(text: string | undefined, word: string, places: { inside: Place; start: Place; whole: Place }): number {
  const searched = (text ?? "").toLowerCase();
  let best = -1;
  for (let at = searched.indexOf(word); at !== -1; at = searched.indexOf(word, at + word.length)) {
    const starts = !LETTER.test(searched.charAt(at - 1));
    const ends = !LETTER.test(searched.charAt(at + word.length));
    best = Math.max(best, PLACES.indexOf(starts ? ends ? places.whole : places.start : places.inside));
  }
  return best;
}

export function paletteMatches(commands: readonly Searchable[], query: string): number[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands.map((_, index) => index);
  const found = commands.flatMap((command, index) => {
    const ranks = words.map((word) => Math.max(
      rank(command.label, word, { inside: "inside a label's word", start: "the start of a label's word", whole: "a label's word" }),
      rank(command.keywords, word, { inside: "inside a keyword", start: "a keyword", whole: "a keyword" }),
      rank(command.detail, word, { inside: "inside a detail's word", start: "a detail's word", whole: "a detail's word" }),
    ));
    const worst = Math.min(...ranks);
    return worst === -1 ? [] : [{ index, worst, total: ranks.reduce((sum, each) => sum + each), yields: command.yields === true, leads: command.label.toLowerCase().startsWith(words.join(" ")) }];
  });
  return found.sort((a, b) => b.worst - a.worst || b.total - a.total || Number(a.yields) - Number(b.yields) || Number(b.leads) - Number(a.leads)).map((each) => each.index);
}
