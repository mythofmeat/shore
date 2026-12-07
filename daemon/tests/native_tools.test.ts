import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Texts } from "../src/texts/texts.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { nativeTools, type NativeStart, type ToolExecution } from "../src/tools/execute.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { restoreTestEnv } from "./support/env.ts";

afterAll(restoreTestEnv);

async function withWorkspace(run: (dir: string, exec: (ctx?: Partial<ToolContext>) => { exec: ToolExecution; frames: Record<string, unknown>[] }) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "shore-native-"));
  try {
    await run(dir, (ctx = {}) => {
      const frames: Record<string, unknown>[] = [];
      return {
        frames,
        exec: {
          ctx: {
            texts: new Texts(), userName: "eve", workspaceDir: dir, characterName: "heidi", characterDataDir: dir,
            conversationDir: dir, historyDbPath: join(dir, "history.db"), configDir: dir, cacheDir: dir,
            workspace: new CharacterWorkspace(dir, undefined, ["soul.md"]),
            ...ctx,
          },
          sendDirect: (frame) => { frames.push(frame); },
          limits: { max_result_chars: 0, timeout_ms: 0 },
          now: () => "2026-12-08T12:00:00.000Z",
          newMessageId: () => "m_1",
        },
      };
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function finishing(start: NativeStart): Extract<NativeStart, { finish: unknown }> {
  if ("refused" in start) throw new Error(`refused: ${start.refused}`);
  return start;
}

test("a command is shown as it starts and as it ends, runs as asked when no user is set, and a prompt file it changes is reloaded with a note", async () => {
  await withWorkspace(async (dir, make) => {
    await writeFile(join(dir, "soul.md"), "You are Heidi.\n");
    const { exec, frames } = make();
    const start = finishing(await nativeTools(exec).begin({ id: "toolu_1", name: "bash", input: { command: "echo more >> soul.md" } }));
    expect(start.command).toBeUndefined();
    await writeFile(join(dir, "soul.md"), "You are Heidi.\nmore\n");
    expect(await start.finish({ output: "", isError: false })).toBe("Prompt reload queued: soul.md.");
    expect(frames).toEqual([
      { type: "tool_call", tool_id: "toolu_1", tool_name: "bash", input: { command: "echo more >> soul.md" } },
      { type: "tool_result", tool_id: "toolu_1", tool_name: "bash", output: "Prompt reload queued: soul.md.", is_error: false },
    ]);
  });
});

test("a command's workspace write is tracked from before it starts until Claude Code says it ended", async () => {
  await withWorkspace(async (_dir, make) => {
    const steps: string[] = [];
    const { exec } = make({
      trackWorkspaceWrite: async (name, input, write) => {
        steps.push(`track ${name} ${JSON.stringify(input)}`);
        const value = await write();
        steps.push("tracked");
        return value;
      },
      recordWorkspaceWrite: async (run) => {
        steps.push("record");
        return await run();
      },
    });
    const start = finishing(await nativeTools(exec).begin({ id: "toolu_1", name: "bash", input: { command: "true" } }));
    steps.push("running");
    await start.finish({ output: "", isError: false });
    expect(steps).toEqual(["record", 'track bash {"command":"true"}', "running", "tracked"]);
  });
});

test("a command is refused in a dry run, and one asked to run in the background, without running", async () => {
  await withWorkspace(async (_dir, make) => {
    const dry = make({ dryRun: true });
    expect(await nativeTools(dry.exec).begin({ id: "toolu_1", name: "bash", input: { command: "touch made" } })).toEqual({
      refused: new Texts().always("tool_dry_run", { tool: "bash" }),
    });
    expect(dry.frames.map((frame) => [frame["type"], frame["is_error"]])).toEqual([["tool_call", undefined], ["tool_result", true]]);
    const { exec } = make();
    const background = await nativeTools(exec).begin({ id: "toolu_2", name: "bash", input: { command: "sleep 100", run_in_background: true } });
    expect(background).toEqual({ refused: expect.stringContaining("run_in_background") as string });
  });
});

test("a file read keeps the pictures it shows, and shows them with its result", async () => {
  await withWorkspace(async (dir, make) => {
    const kept: [string, string[]][] = [];
    const { exec, frames } = make();
    const start = finishing(await nativeTools(exec, (id, pictures) => kept.push([id, pictures.map((picture) => picture.caption ?? "")])).begin({ id: "toolu_1", name: "read", input: { file_path: join(dir, "dot.png") } }));
    expect(start.command).toBeUndefined();
    await start.finish({ output: "", isError: false, media: [{ mime_type: "image/png", data: Buffer.from("png").toString("base64"), label: "dot.png" }] });
    expect(kept).toEqual([["toolu_1", ["dot.png"]]]);
    expect(frames.map((frame) => frame["type"])).toEqual(["tool_call", "send_image", "tool_result"]);
  });
});

test("the shell for a run carries the turn, the chat logs, the character's git name and the shore command ahead of the PATH", async () => {
  await withWorkspace(async (dir, make) => {
    const { exec } = make({ historyIndexPath: join(dir, "chat_logs.db") });
    const shell = await nativeTools(exec).shell();
    try {
      expect(shell.env).toMatchObject({
        SHORE_CHAT_LOGS: join(dir, "chat_logs.db"),
        SHORE_TURN: expect.any(String) as string,
        SHORE_WORKSPACE_DIR: dir,
        GIT_AUTHOR_NAME: "heidi",
      });
      expect(shell.env["PATH"]?.startsWith(`${join(dir, "bin")}:`)).toBe(true);
      expect(shell.env).not.toHaveProperty("PWD");
      expect(shell.env).not.toHaveProperty("BASH_ENV");
    } finally {
      shell.close();
    }
  });
});
