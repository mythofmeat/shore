import { afterEach, expect, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Texts } from "../src/texts/texts.ts";
import { CharacterWorkspace, closeWorkspaceHelpers } from "../src/tools/character_workspace.ts";
import { nativeTools, toolPhase, watchedNative, type NativeOutcome, type NativeStart, type NativeTools, type ToolExecution } from "../src/tools/execute.ts";
import type { ToolUseEvent } from "../src/engine/tool_loop.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";
import { CAN_SWITCH_USERS, daemonCapabilities, ownUserAs, standInSetpriv } from "./support/stand_in_user.ts";

afterEach(() => {
  closeWorkspaceHelpers();
  mock.restore();
  restoreTestEnv();
});

async function withWorkspace(run: (dir: string, exec: (ctx?: Partial<ToolContext>, rid?: string) => { exec: ToolExecution; frames: Record<string, unknown>[] }) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "shore-native-"));
  try {
    await run(dir, (ctx = {}, rid) => {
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
          ...(rid === undefined ? {} : { rid }),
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
    expect("command" in start).toBe(false);
    await writeFile(join(dir, "soul.md"), "You are Heidi.\nmore\n");
    expect(await start.finish({ output: "", isError: false })).toBe("Prompt reload queued: soul.md.");
    expect(frames).toStrictEqual([
      { type: "tool_call", tool_id: "toolu_1", tool_name: "bash", input: { command: "echo more >> soul.md" } },
      { type: "tool_result", tool_id: "toolu_1", tool_name: "bash", output: "Prompt reload queued: soul.md.", is_error: false },
    ]);
  });
});

test("a command's workspace write is tracked from before it starts until Claude Code says it ended", async () => {
  await withWorkspace(async (_dir, make) => {
    const steps: string[] = [];
    const { exec } = make({
      historyUpToDate: () => { steps.push("history"); return Promise.resolve(); },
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
    expect(steps).toEqual(["history", "record", 'track bash {"command":"true"}', "running", "tracked"]);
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

test("a command waits to start until the prompt files are noted, however long tracking its write takes", async () => {
  await withWorkspace(async (dir, make) => {
    await writeFile(join(dir, "soul.md"), "You are Heidi.\n");
    const { exec } = make({
      trackWorkspaceWrite: async (_name, _input, write) => {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        return await write();
      },
    });
    const start = finishing(await nativeTools(exec).begin({ id: "toolu_1", name: "bash", input: { command: "echo more >> soul.md" } }));
    await writeFile(join(dir, "soul.md"), "You are Heidi.\nmore\n");
    expect(await start.finish({ output: "", isError: false })).toBe("Prompt reload queued: soul.md.");
  });
});

test("the frames for a run carry the request they belong to", async () => {
  await withWorkspace(async (dir, make) => {
    const { exec, frames } = make({}, "r_1");
    const start = finishing(await nativeTools(exec).begin({ id: "toolu_1", name: "read", input: { file_path: join(dir, "dot.png") } }));
    await start.finish({ output: "", isError: false, media: [{ mime_type: "image/png", data: Buffer.from("png").toString("base64"), label: "dot.png" }] });
    expect(frames.map((frame) => [frame["type"], frame["rid"]])).toEqual([["tool_call", "r_1"], ["send_image", "r_1"], ["tool_result", "r_1"]]);
  });
});

test("a picture with nowhere to be kept is left out", async () => {
  await withWorkspace(async (dir, make) => {
    const kept: string[][] = [];
    const { exec, frames } = make({ cacheDir: "" });
    const start = finishing(await nativeTools(exec, (_id, pictures) => kept.push(pictures.map((picture) => picture.path))).begin({ id: "toolu_1", name: "read", input: { file_path: join(dir, "dot.png") } }));
    await start.finish({ output: "", isError: false, media: [{ mime_type: "image/png", data: Buffer.from("png").toString("base64"), label: "dot.png" }] });
    expect(kept).toEqual([[]]);
    expect(frames.map((frame) => frame["type"])).toEqual(["tool_call", "tool_result"]);
  });
});

test("the pictures a read showed go with its result when the round is recorded", async () => {
  await withWorkspace(async (dir, make) => {
    const { exec } = make();
    const phase = toolPhase(exec);
    const start = finishing(await required(phase.native).begin({ id: "toolu_1", name: "read", input: { file_path: join(dir, "dot.png") } }));
    await start.finish({ output: "", isError: false, media: [{ mime_type: "image/png", data: Buffer.from("png").toString("base64"), label: "dot.png" }] });
    await phase.recordTurn("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: "" }]);
    expect(phase.messages[0]?.images.map((picture) => picture.caption)).toEqual(["dot.png"]);
  });
});

test("a run that fails to start is refused with what went wrong, and a tool Claude Code doesn't run for Shore is a mistake", async () => {
  await withWorkspace(async (_dir, make) => {
    const { exec, frames } = make({ recordWorkspaceWrite: () => { throw new Error("no room to note it"); } });
    expect(await nativeTools(exec).begin({ id: "toolu_1", name: "bash", input: { command: "true" } })).toEqual({ refused: expect.stringContaining("no room to note it") as string });
    expect(frames.at(-1)).toMatchObject({ type: "tool_result", is_error: true });
    expect(await outcomeOf(nativeTools(exec).begin({ id: "toolu_2", name: "edit", input: {} }))).toThrow("edit is not a tool Claude Code runs for Shore");
  });
});

test("only the locale and who is running pass from the daemon's environment to a command", async () => {
  await withWorkspace(async (_dir, make) => {
    setTestEnv("LANG", "de_DE.UTF-8");
    setTestEnv("SHORE_PRIVATE_PROBE", "kept back");
    const shell = await nativeTools(make().exec).shell();
    try {
      expect(shell.env["LANG"]).toBe("de_DE.UTF-8");
      expect(shell.env).not.toHaveProperty("SHORE_PRIVATE_PROBE");
    } finally {
      shell.close();
    }
  });
});

test.skipIf(process.platform !== "linux")("under a user of its own, a command is wrapped to run as that user in the run's shell, and a file that user can't read is refused", async () => {
  await withWorkspace(async (dir, make) => {
    daemonCapabilities(CAN_SWITCH_USERS);
    standInSetpriv(await mkdtemp(join(tmpdir(), "shore-native-bin-")));
    ownUserAs("ada", await mkdtemp(join(tmpdir(), "shore-native-home-")));
    await writeFile(join(dir, "soul.md"), "You are Heidi.\n");
    const { exec } = make({ workspace: new CharacterWorkspace(dir, { user: "ada", passEnv: [], noNewPrivs: true, checkLimitMs: 60_000 }, ["soul.md"]) });
    const tools = nativeTools(exec);
    const shell = await tools.shell();
    try {
      const start = finishing(await tools.begin({ id: "toolu_1", name: "bash", input: { command: "echo \"$SHORE_TURN\"" } }));
      const ran = Bun.spawnSync(["bash", "-c", required(start.command)], { cwd: dir });
      expect(ran.stdout.toString()).toBe(`${String(shell.env["SHORE_TURN"])}\n`);
      await start.finish({ output: "", isError: false });
      finishing(await tools.begin({ id: "toolu_2", name: "read", input: { file_path: "soul.md" } }));
      expect(await tools.begin({ id: "toolu_3", name: "read", input: { file_path: "gone.md" } })).toEqual({ refused: "Your user can't read gone.md." });
    } finally {
      shell.close();
    }
  });
});

test("watching a harness's runs reports each one's outcome, refusals included, and leaves what they return alone", async () => {
  const seen: [string, NativeOutcome][] = [];
  let began = 0;
  const inner: NativeTools = {
    shell: () => Promise.resolve({ env: {}, close: () => {} }),
    begin: (use) => Promise.resolve(use.name === "read" ? { refused: "not today" } : { command: "wrapped", finish: () => Promise.resolve("a note") }),
  };
  const watched = watchedNative(inner, (use, outcome) => seen.push([use.id, outcome]), () => { began += 1; });
  const bash: ToolUseEvent = { id: "toolu_1", name: "bash", input: {} };
  expect(await watched.begin({ id: "toolu_2", name: "read", input: {} })).toEqual({ refused: "not today" });
  const start = finishing(await watched.begin(bash));
  expect(start.command).toBe("wrapped");
  expect(await start.finish({ output: "done", isError: false })).toBe("a note");
  expect(seen).toEqual([["toolu_2", { output: "not today", isError: true }], ["toolu_1", { output: "done", isError: false }]]);
  expect(began).toBe(2);
  expect(watched.shell).toBe(inner.shell);
});
