const ABSENT = "0".repeat(40);
const REMOTE_REF = /^refs\/remotes\/([^/]+)\/(.+)$/;

function quoted(text: string): string {
  return /^[\w./:@%+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

export function pushUndo(commit: { repo: string; ref: string; from: string; to: string }): string | undefined {
  const match = REMOTE_REF.exec(commit.ref);
  if (match === null) return undefined;
  const [, remote = "", branch = ""] = match;
  const target = commit.from === ABSENT ? `:refs/heads/${branch}` : `${commit.from}:refs/heads/${branch}`;
  return `git -C ${quoted(commit.repo)} push --force-with-lease=refs/heads/${branch}:${commit.to} ${quoted(remote)} ${quoted(target)}`;
}
