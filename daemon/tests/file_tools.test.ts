import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ToolContext } from "../src/tools/dispatch.ts";
import { runToolUse, type ToolExecution } from "../src/tools/execute.ts";
import { MAX_READ_IMAGE_BYTES } from "../src/tools/read_image.ts";
import { renderToolDefs } from "../src/tools/registry.ts";
import { BUILTIN_TOOL_SCHEMAS } from "./support/builtin_tool_schemas.ts";
import { toolResultText } from "../src/llm/types.ts";
import { Texts } from "../src/texts/texts.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function world() {
  const root = await mkdtemp(join(tmpdir(), "shore-files-"));
  const workspaceDir = join(root, "workspace");
  await mkdir(workspaceDir);
  const ctx: ToolContext = {
    texts: new Texts(), userName: "eve",
    workspaceDir, characterName: "Ada", characterDataDir: root, cacheDir: join(root, "cache"),
    conversationDir: root, historyDbPath: join(root, "history.db"), configDir: root,
  };
  const exec: ToolExecution = {
    ctx, sendDirect: () => {}, schemas: BUILTIN_TOOL_SCHEMAS,
    limits: { max_result_chars: 50_000, timeout_ms: 5000 },
    now: () => "2026-09-21", newMessageId: () => crypto.randomUUID(),
  };
  const run = (name: string, input: unknown) => runToolUse({ id: crypto.randomUUID(), name, input }, exec);
  const put = async (path: string, content: string | Buffer) => { await writeFile(join(workspaceDir, path), content); return join(workspaceDir, path); };
  return { root, ctx, exec, run, put };
}

function resultText(run: Awaited<ReturnType<typeof runToolUse>>): string {
  if (run.block.type !== "tool_result") throw new Error("missing tool result");
  return toolResultText(run.block.content);
}

test("read rejects binaries, invalid UTF-8, corrupt and oversized images", async () => {
  const { put, run } = await world();
  await put("binary", Buffer.from([0, 1, 2]));
  await put("encoding", Buffer.from([255, 255]));
  await put("bad.png", "not a PNG");
  await truncate(await put("large.png", Buffer.from(PNG, "base64")), MAX_READ_IMAGE_BYTES + 1);
  for (const file_path of ["binary", "encoding", "bad.png", "large.png", "missing"]) {
    expect((await run("read", { file_path })).isError).toBe(true);
  }
});

test("read follows absolute paths, parent paths and symlinks like bash", async () => {
  const { root, ctx, run } = await world();
  const outside = join(root, "outside");
  await writeFile(outside, "before");
  await symlink(outside, join(ctx.workspaceDir, "link"));
  expect(resultText(await run("read", { file_path: "../outside" }))).toContain("1\tbefore");
  expect(resultText(await run("read", { file_path: "link" }))).toContain("1\tbefore");
  expect(resultText(await run("read", { file_path: outside }))).toContain("1\tbefore");
});

test("tools enforce availability, dry run and host permissions", async () => {
  const { put, run, exec, ctx } = await world();
  const path = await put("locked", "old");
  exec.schemas = new Map();
  expect((await run("read", { file_path: path })).rejected).toBe(true);
  expect((await run("bash", { command: `rm ${path}` })).rejected).toBe(true);
  exec.schemas = BUILTIN_TOOL_SCHEMAS;
  ctx.dryRun = true;
  expect((await run("bash", { command: `rm ${path}` })).isError).toBe(true);
  expect((await run("read", { file_path: path })).isError).toBe(false);
  ctx.dryRun = false;
  if (process.getuid?.() !== 0) {
    await chmod(path, 0o000);
    try {
      expect((await run("read", { file_path: path })).isError).toBe(true);
    } finally { await chmod(path, 0o600); }
  }
  expect(await readFile(path, "utf8")).toBe("old");
  expect(renderToolDefs(new Texts(), { enabled: ["read", "bash", "edit", "apply_patch"] }, "Ada", "User").map((d) => d.name)).toEqual(["read", "bash"]);
});
