import { afterEach, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Texts } from "../src/texts/texts.ts";
import { CharacterWorkspace, closeWorkspaceHelpers } from "../src/tools/character_workspace.ts";
import { lazyNative, nativeTools, toolPhase, watchedNative, type NativeOutcome, type NativeStart, type NativeTools, type ToolExecution } from "../src/tools/execute.ts";
import type { ToolUseEvent } from "../src/engine/tool_loop.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";
import { CAN_SWITCH_USERS, daemonCapabilities, NO_CAPABILITIES, ownUserAs, standInSetpriv } from "./support/stand_in_user.ts";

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

test("opening the harness shell does not wait for the history index, while running a bash command still syncs it", async () => {
  await withWorkspace(async (_dir, make) => {
    let synced = 0;
    const { exec } = make({
      historyUpToDate: () => {
        synced += 1;
        return Promise.resolve();
      },
    });
    const tools = nativeTools(exec);
    const shell = await tools.shell();
    try {
      expect(synced).toBe(0);
      const start = finishing(await tools.begin({ id: "toolu_1", name: "bash", input: { command: "true" } }));
      expect(synced).toBe(1);
      await start.finish({ output: "", isError: false });
    } finally {
      shell.close();
    }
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

test("for a harness that starts each command in a process of its own, the command carries the settings of the run's shell and stops at the time limit the shell was opened with", async () => {
  await withWorkspace(async (dir, make) => {
    daemonCapabilities(NO_CAPABILITIES);
    const tools = nativeTools(make().exec);
    const shell = await tools.shell({ carried: true, limitMs: 20_000 });
    try {
      const start = finishing(await tools.begin({ id: "toolu_1", name: "bash", input: { command: "echo \"$SHORE_TURN|$SHORE_WORKSPACE_DIR|${PATH%%:*}\"" } }));
      const command = required(start.command);
      expect(command).toMatch(/^\/bin\/sh \S+ bash --noprofile --norc -o pipefail -c /);
      const launcher = await readFile(required(command.split(" ")[1]), "utf8");
      expect(launcher).toContain(`exec env PATH=${join(dir, "bin")}:`);
      expect(launcher).toContain(" timeout --kill-after=5 20 \"$@\"\n");
      const ran = Bun.spawnSync(["bash", "-c", command], { cwd: dir, env: { PATH: process.env["PATH"] ?? "" } });
      expect(ran.stdout.toString()).toBe(`${String(shell.env["SHORE_TURN"])}|${dir}|${join(dir, "bin")}\n`);
      await start.finish({ output: "", isError: false });
    } finally {
      shell.close();
    }
    const plain = nativeTools(make().exec);
    const opened = await plain.shell();
    try {
      expect("command" in finishing(await plain.begin({ id: "toolu_2", name: "bash", input: { command: "true" } }))).toBe(false);
    } finally {
      opened.close();
    }
  });
});

test("a picture a harness's own file reader showed the model is kept and shown with the read's result, where it is when it is in the character's folder and as a copy when it is not", async () => {
  await withWorkspace(async (dir, make) => {
    const elsewhere = await mkdtemp(join(tmpdir(), "shore-native-elsewhere-"));
    try {
      await writeFile(join(dir, "dot.png"), "png");
      await writeFile(join(elsewhere, "far.png"), "far");
      const kept: [string, [string, string | undefined][]][] = [];
      const { exec, frames } = make();
      const tools = nativeTools(exec, (id, pictures) => kept.push([id, pictures.map((picture) => [picture.path, picture.caption])]));
      const showing = async (id: string, path: string): Promise<void> => {
        const start = finishing(await tools.begin({ id, name: "read", input: { file_path: path } }));
        expect(await start.finish({ output: "Showing binary file of type image/png", isError: false, shown: "image/png" })).toBeUndefined();
      };
      await showing("toolu_1", "dot.png");
      await showing("toolu_2", join(elsewhere, "far.png"));
      const copy = required(kept[1]?.[1][0]?.[0]);
      expect(kept).toEqual([["toolu_1", [[join(dir, "dot.png"), "dot.png"]]], ["toolu_2", [[copy, "far.png"]]]]);
      expect(copy.startsWith(`${dir}/`)).toBe(true);
      expect(await Bun.file(copy).text()).toBe("far");
      expect(frames.map((frame) => frame["type"])).toEqual(["tool_call", "send_image", "tool_result", "tool_call", "send_image", "tool_result"]);
      expect(frames[1]).toStrictEqual({ type: "send_image", path: join(dir, "dot.png"), caption: "dot.png", data: Buffer.from("png").toString("base64") });
      expect(frames[2]).toMatchObject({ type: "tool_result", tool_id: "toolu_1", output: "Showing binary file of type image/png", is_error: false });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

test("what a harness's file reader showed is not kept when it is no picture, when the read says nothing of showing a file, when Shore cannot read the file, or when the picture is larger than a read may show", async () => {
  await withWorkspace(async (dir, make) => {
    await writeFile(join(dir, "clip.mp4"), "mp4");
    await writeFile(join(dir, "three.png"), "123");
    await writeFile(join(dir, "four.png"), "1234");
    const kept: string[][] = [];
    const { exec, frames } = make();
    exec.limits = { ...exec.limits, max_inline_image_bytes: 3 };
    const tools = nativeTools(exec, (_id, pictures) => kept.push(pictures.map((picture) => picture.caption ?? "")));
    const read = async (path: string, shown?: string): Promise<void> => {
      const start = finishing(await tools.begin({ id: `toolu_${String(kept.length)}`, name: "read", input: { file_path: path } }));
      await start.finish({ output: "", isError: false, ...(shown === undefined ? {} : { shown }) });
    };
    await read("clip.mp4", "video/mp4");
    await read("three.png");
    await read("gone.png", "image/png");
    await read("four.png", "image/png");
    await read("three.png", "image/png");
    expect(kept).toEqual([[], [], [], [], ["three.png"]]);
    expect(frames.filter((frame) => frame["type"] === "send_image")).toHaveLength(1);
  });
});

test("tools for a harness that are made only when first used are made once, and pass on what the shell is opened with and each call", async () => {
  const seen: unknown[] = [];
  let made = 0;
  const lazy = lazyNative(() => {
    made += 1;
    return Promise.resolve({
      shell: (options) => {
        seen.push(options);
        return Promise.resolve({ env: { MADE: "yes" }, close: () => {} });
      },
      begin: (use) => {
        seen.push(use.id);
        return Promise.resolve({ refused: "not today" });
      },
    });
  });
  expect(made).toBe(0);
  expect((await lazy.shell({ carried: true, limitMs: 5 })).env).toEqual({ MADE: "yes" });
  expect(await lazy.begin({ id: "toolu_1", name: "bash", input: {} })).toEqual({ refused: "not today" });
  expect(seen).toEqual([{ carried: true, limitMs: 5 }, "toolu_1"]);
  expect(made).toBe(1);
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
    expect(await outcomeOf(nativeTools(exec).begin({ id: "toolu_2", name: "edit", input: {} }))).toThrow("edit is not a tool a harness runs for Shore");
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

test("what a character's config passes on to its commands reaches them, and not the program that runs them", async () => {
  await withWorkspace(async (dir, make) => {
    daemonCapabilities(NO_CAPABILITIES);
    setTestEnv("ANTHROPIC_API_KEY", "sk-passed-on");
    const { exec } = make({ workspace: new CharacterWorkspace(dir, { user: undefined, passEnv: ["ANTHROPIC_API_KEY"], noNewPrivs: true, checkLimitMs: 60_000 }) });
    const tools = nativeTools(exec);
    const shell = await tools.shell();
    try {
      expect(shell.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      const start = finishing(await tools.begin({ id: "toolu_1", name: "bash", input: { command: "echo \"$ANTHROPIC_API_KEY $SHORE_TURN\"" } }));
      const ran = Bun.spawnSync(["bash", "-c", required(start.command)], { cwd: dir, env: { ...shell.env, PATH: process.env["PATH"] } });
      expect(ran.stdout.toString()).toBe(`sk-passed-on ${String(shell.env["SHORE_TURN"])}\n`);
      await start.finish({ output: "", isError: false });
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
      expect(await tools.begin({ id: "toolu_3", name: "read", input: { file_path: "gone.md" } })).toEqual({ refused: "Permission denied: gone.md." });
      const unrun = finishing(await tools.begin({ id: "toolu_4", name: "bash", input: { command: "true" } }));
      const launcher = required(required(unrun.command).split(" ")[1]);
      expect(existsSync(launcher)).toBe(true);
      await unrun.finish({ output: "", isError: true });
      expect(existsSync(launcher)).toBe(false);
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

test("a file read says how big the picture, sound file, video or PDF it opens is, and says nothing of size for any other file", async () => {
  await withWorkspace(async (dir, make) => {
    await writeFile(join(dir, "clip.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(2_000)]));
    await writeFile(join(dir, "soul.md"), "You are Heidi.\n");
    const tools = nativeTools(make().exec);
    const clip = finishing(await tools.begin({ id: "toolu_1", name: "read", input: { file_path: "clip.mp4" } }));
    const soul = finishing(await tools.begin({ id: "toolu_2", name: "read", input: { file_path: join(dir, "soul.md") } }));
    expect([clip.media, "media" in soul]).toEqual([2_012, false]);
  });
});
