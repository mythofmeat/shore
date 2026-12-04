import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { cliDaemon, shore, type CliDaemon } from "./support/cli.ts";

describe("the conversation commands against a daemon", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon();
  });
  afterAll(async () => {
    await daemon.stop();
  });

  const run = async (args: readonly string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> => await shore(["-c", "ada", ...args], daemon.env, input === undefined ? {} : { input });

  test("an instruction is injected, shown in the log, read back alone, edited and deleted", async () => {
    expect(await run(["log"])).toEqual({ code: 0, stdout: "--- current context · 0 turns ---\n\n(no messages in the current context yet)\n\n", stderr: "" });
    expect(await run(["msg", "send", "--system", "be", "brief"])).toEqual({ code: 0, stdout: "System instruction injected.\n", stderr: "" });
    const listed = await run(["log", "--json", "--role", "system"]);
    const page = JSON.parse(listed.stdout) as { messages: { msg_id: string; content: string }[] };
    expect(page.messages.map((message) => message.content)).toEqual(["be brief"]);
    const id = page.messages[0]?.msg_id ?? "";
    expect((await run(["log", "--content"])).stdout).toBe("be brief\n");
    expect((await run(["log", id])).stdout).toMatch(/^system \[\d\d:\d\d\]:\nbe brief\n\n$/);
    expect(await run(["msg", "edit", id], "be briefer\n")).toEqual({ code: 0, stdout: `Edited message ${id}\n`, stderr: "" });
    expect((await run(["log", id, "--content"])).stdout).toBe("be briefer\n");
    expect(await run(["msg", "delete", id])).toEqual({ code: 0, stdout: `Deleted message ${id}\n`, stderr: "" });
    expect((await run(["log", "--content"])).stdout).toBe("");
  });

  test("marks and alternates without a reply to work on are refused by the daemon", async () => {
    for (const args of [["msg", "marks"], ["msg", "alt"], ["msg", "alt", "next"], ["msg", "like"], ["msg", "unmark", "-1"]]) {
      const ran = await run(args);
      expect([args, ran.code, ran.stdout]).toEqual([args, 1, ""]);
      expect(ran.stderr).toStartWith("server error [");
    }
  });
});
