import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { flagProblem } from "../src/cli/mistakes.ts";
import type { CommandSpec } from "../src/cli/spec.ts";
import { output, standIn, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

async function refused(argv: readonly string[]): Promise<string[]> {
  const daemon = standIn((call) => output(call, {}));
  running.push(daemon);
  const ran = await daemon.run(argv);
  expect([argv, ran.code, ran.stdout, daemon.calls]).toEqual([argv, 1, "", []]);
  return ran.stderr.split("\n");
}

const needsEquals = (flag: string, value: string): string[] => [`error: ${flag} takes its value with an =`, "", `  ${flag}=${value}`, "", `  bare ${flag} means all of them`, ""];

describe("command line mistakes", () => {
  test("a name given straight after a command that lists says to select it with use", async () => {
    expect(await refused(["thread", "garden"])).toEqual(["error: select a name with `shore thread use`", "", "  shore thread use garden", ""]);
    expect(await refused(["character", "bo"])).toEqual(["error: select a name with `shore character use`", "", "  shore character use bo", ""]);
  });

  test("a listing verb after a command that already lists says the bare command is the listing", async () => {
    expect(await refused(["character", "ls"])).toEqual(["error: `shore character` has no `ls` — it is already the listing", "", "  shore character", ""]);
    for (const verb of ["list", "all", "show"]) expect((await refused(["thread", verb]))[0]).toBe(`error: \`shore thread\` has no \`${verb}\` — it is already the listing`);
  });

  test("a model target whose value is separated by a space says to join it with an equals sign", async () => {
    for (const [argv, flag, value] of [
      [["model", "use", "--background", "wake"], "--background", "wake"],
      [["model", "use", "--background", "all"], "--background", "all"],
      [["model", "use", "--subagent", "all"], "--subagent", "all"],
      [["model", "use", "opus", "--subagent", "researcher"], "--subagent", "researcher"],
      [["model", "info", "opus", "--subagent", "researcher"], "--subagent", "researcher"],
      [["model", "setting", "temperature", "0.5", "--subagent", "researcher"], "--subagent", "researcher"],
      [["model", "setting", "temperature", "--reset", "--subagent", "researcher"], "--subagent", "researcher"],
      [["model", "reset", "--subagent", "researcher"], "--subagent", "researcher"],
      [["model", "use", "opus", "--background", "x", "--subagent", "y"], "--background", "x"],
    ] as const) expect(await refused(argv)).toEqual(needsEquals(flag, value));
  });

  test("a bare model target followed by only the words its command takes is left to the command", () => {
    for (const argv of [
      ["model", "info", "--subagent", "wake"],
      ["model", "use", "--subagent", "researcher"],
      ["model", "setting", "temperature", "--subagent", "researcher"],
      ["model", "info", "--model", "opus", "--subagent", "researcher"],
      ["model", "use", "opus", "--subagent", "--json"],
      ["model", "use", "opus", "--subagent"],
      ["model", "use", "opus", "--model", "wake"],
      ["model", "use", "opus", "--json", "x"],
      ["model", "use", "opus", "x", "--subagent", "--json"],
      ["thread", "use", "--subagent", "all"],
      ["model", "unknown", "--subagent", "all"],
      ["model"],
    ]) expect([argv, flagProblem(ROOT, argv)]).toEqual([argv, undefined]);
  });

  test("a subcommand, its alias, an option or a command that takes no name is never taken for a name", () => {
    for (const argv of [
      ["thread", "use", "garden"],
      ["thread", "pins", "garden"],
      ["thread", "garden", "--json"],
      ["thread", "--json", "garden"],
      ["thread", "--", "garden"],
      ["thread"],
      ["log", "garden"],
      ["--thread", "main", "thread", "use", "garden"],
      ["thread", "-t", "main", "garden"],
    ]) expect([argv, flagProblem(ROOT, argv)]).toEqual([argv, undefined]);
  });

  test("the options that come before the command are passed over, with their values", () => {
    const garden = { message: "select a name with `shore thread use`", lines: ["  shore thread use garden"] };
    for (const leading of [["--thread", "main"], ["-t", "main"], ["--thread=main"], ["-c", "ada"], ["--character", "ada"], ["--addr", "x"], ["--addr=x", "-t", "main"]]) {
      expect([leading, flagProblem(ROOT, [...leading, "thread", "garden"])]).toEqual([leading, garden]);
    }
    expect(flagProblem(ROOT, ["thread", "garden", "--", "--json"])).toEqual(garden);
  });

  test("a command this CLI doesn't have gets no hint, so it is refused as unknown", () => {
    const bare: CommandSpec = { name: "shore", about: "", commands: [] };
    expect(flagProblem(bare, ["thread", "garden"])).toBeUndefined();
    expect(flagProblem(bare, ["character", "list"])).toBeUndefined();
  });
});
