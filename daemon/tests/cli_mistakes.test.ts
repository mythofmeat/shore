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

describe("command line mistakes", () => {
  test("a name given straight after a command that lists says to select it with use", async () => {
    expect(await refused(["thread", "garden"])).toEqual(["error: use `shore thread use` to select one", "", "  shore thread use garden", ""]);
    expect(await refused(["character", "bo"])).toEqual(["error: use `shore character use` to select one", "", "  shore character use bo", ""]);
  });

  test("a listing verb after a command that already lists says the bare command is the listing", async () => {
    expect(await refused(["character", "ls"])).toEqual(["error: `shore character` has no `ls` subcommand; run `shore character` to list", "", "  shore character", ""]);
    expect(await refused(["model", "ls"])).toEqual(["error: `shore model` has no `ls` subcommand; run `shore model` to list", "", "  shore model", ""]);
    for (const verb of ["list", "all", "show"]) expect((await refused(["thread", verb]))[0]).toBe(`error: \`shore thread\` has no \`${verb}\` subcommand; run \`shore thread\` to list`);
  });

  test("a subcommand, an option or a command that takes no name is never taken for a name", () => {
    for (const argv of [
      ["thread", "use", "garden"],
      ["thread", "set", "garden"],
      ["provider", "show", "openrouter"],
      ["thread", "garden", "--json"],
      ["thread", "--json", "garden"],
      ["thread", "--", "garden"],
      ["thread"],
      ["log", "garden"],
      ["--thread", "main", "thread", "use", "garden"],
      ["thread", "-t", "main", "garden"],
      ["model", "use", "opus", "--json", "x"],
      ["model"],
    ]) expect([argv, flagProblem(ROOT, argv)]).toEqual([argv, undefined]);
  });

  test("the options that come before the command are passed over, with their values", () => {
    const garden = { message: "use `shore thread use` to select one", lines: ["  shore thread use garden"] };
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
