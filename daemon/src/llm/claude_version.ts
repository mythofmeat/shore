export interface ClaudeVersion {
  family: string;
  major: number;
  minor: number;
}

const NAMES = [
  /claude-(?<family>opus|sonnet|haiku|fable|mythos)-(?<major>\d+)(?:[-.](?<minor>\d{1,2}))?(?!\d)/,
  /claude-(?<major>\d+)(?:[-.](?<minor>\d{1,2}))?-(?<family>opus|sonnet|haiku)/,
];

export function claudeVersion(modelId: string): ClaudeVersion | undefined {
  const id = modelId.toLowerCase();
  for (const name of NAMES) {
    const found = name.exec(id)?.groups;
    if (found !== undefined) return { family: String(found["family"]), major: Number(found["major"]), minor: Number(found["minor"] ?? "0") };
  }
  return undefined;
}

export function claudeIsAtLeast({ major, minor }: ClaudeVersion, [wantedMajor, wantedMinor]: readonly [number, number]): boolean {
  return major > wantedMajor || (major === wantedMajor && minor >= wantedMinor);
}

const SUMMARIZES_FROM: Readonly<Record<string, readonly [number, number]>> = {
  fable: [5, 0],
  mythos: [5, 1],
  opus: [5, 5],
  sonnet: [5, 5],
};

export function summarizesTextBeforeTools(modelId: string): boolean {
  const version = claudeVersion(modelId);
  const from = version === undefined ? undefined : SUMMARIZES_FROM[version.family];
  return version !== undefined && from !== undefined && claudeIsAtLeast(version, from);
}
