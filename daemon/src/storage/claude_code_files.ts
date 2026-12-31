import { existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function folders(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? [entry.name] : []);
}

export function claudeCodeTempDir(): string {
  return join(process.env.CLAUDE_CODE_TMPDIR ?? tmpdir(), `claude-${String(process.getuid?.() ?? "")}`);
}

export function removeClaudeCodeFiles(sessionId: string, configDirs: readonly string[], temp = claudeCodeTempDir(), dryRun = false): number {
  if (!SESSION_ID.test(sessionId)) return 0;
  let removed = 0;
  const remove = (path: string): void => {
    if (!existsSync(path)) return;
    if (!dryRun) rmSync(path, { recursive: true });
    removed += 1;
  };
  for (const configDir of configDirs) {
    const projects = join(configDir, "projects");
    for (const project of folders(projects)) {
      remove(join(projects, project, `${sessionId}.jsonl`));
      remove(join(projects, project, sessionId));
    }
    remove(join(configDir, "session-env", sessionId));
  }
  for (const project of folders(temp)) remove(join(temp, project, sessionId));
  return removed;
}
