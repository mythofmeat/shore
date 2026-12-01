export interface Tally {
  caught: number;
  counted: number;
  uncovered: number;
  timedOut: number;
  leaked: number;
  missed: [number, string][];
}

export interface ShardReport {
  readonly shard: readonly [number, number];
  readonly files: Readonly<Record<string, Tally>>;
  readonly problems: readonly string[];
}

export function emptyTally(): Tally {
  return { caught: 0, counted: 0, uncovered: 0, timedOut: 0, leaked: 0, missed: [] };
}

export function dealt<T>(items: readonly T[], index: number, count: number): T[] {
  return items.filter((_item, k) => k % count === index - 1);
}

export function merged(reports: readonly ShardReport[], count: number): { files: Record<string, Tally>; problems: string[] } {
  const problems: string[] = [];
  const add = (problem: string): void => {
    if (!problems.includes(problem)) problems.push(problem);
  };
  const files: Record<string, Tally> = {};
  const sent = new Map<number, number>();
  for (const report of reports) {
    const [index, of] = report.shard;
    if (of !== count) {
      add(`shard ${String(index)}/${String(of)} is from a split into ${String(of)}, not ${String(count)}, so its results are left out`);
      continue;
    }
    sent.set(index, (sent.get(index) ?? 0) + 1);
    if ((sent.get(index) ?? 0) > 1) {
      add(`shard ${String(index)}/${String(count)} sent results more than once, so only the first are counted`);
      continue;
    }
    for (const [file, tally] of Object.entries(report.files)) {
      const sum = (files[file] ??= emptyTally());
      sum.caught += tally.caught;
      sum.counted += tally.counted;
      sum.uncovered += tally.uncovered;
      sum.timedOut += tally.timedOut;
      sum.leaked += tally.leaked;
      sum.missed.push(...tally.missed);
    }
    for (const problem of report.problems) add(problem);
  }
  for (let index = 1; index <= count; index++) {
    if (!sent.has(index)) add(`shard ${String(index)}/${String(count)} sent no results, so the numbers above leave out its mutants`);
  }
  for (const tally of Object.values(files)) tally.missed.sort((a, b) => a[0] - b[0]);
  return { files, problems };
}
