import { afterEach, expect, test } from "bun:test";

import { SELF_TURN_VAR, SelfDesk, type SelfAnswer, type SelfCommand } from "../src/tools/self_desk.ts";
import { shore } from "./support/cli.ts";

const desks: SelfDesk[] = [];
const servers: { stop: (closeActiveConnections?: boolean) => Promise<void> }[] = [];

afterEach(async () => {
  for (const desk of desks.splice(0)) desk.close();
  await Promise.all(servers.splice(0).map((server) => server.stop(true)));
});

interface Turn {
  env: Record<string, string>;
  calls: [SelfCommand, Record<string, unknown>][];
  close: () => void;
}

function turn(answer: (command: SelfCommand) => SelfAnswer = () => ({ output: "done", failed: false })): Turn {
  const desk = new SelfDesk();
  desks.push(desk);
  const calls: Turn["calls"] = [];
  const opened = desk.open(async (command, input) => {
    calls.push([command, input]);
    return answer(command);
  });
  return { env: opened.env, calls, close: opened.close };
}

async function asked(argv: string[], input?: string): Promise<[SelfCommand, Record<string, unknown>] | undefined> {
  const at = turn();
  const ran = await shore(["self", ...argv], at.env, input === undefined ? {} : { input });
  expect(ran).toEqual({ code: 0, stdout: "done\n", stderr: "" });
  return at.calls[0];
}

test("shore self works only in a shell Shore started for a command", async () => {
  const outside = "error: shore self can only be run inside a character command shell (SHORE_TURN is not set)\n";
  expect(await shore(["self", "reminder", "list"], {})).toEqual({ code: 1, stdout: "", stderr: outside });
  expect(await shore(["self", "reminder", "list"], { [SELF_TURN_VAR]: "" })).toEqual({ code: 1, stdout: "", stderr: outside });
});

test("what Shore answers is printed as a line, and a failure goes to standard error and fails the command", async () => {
  const printed: [string, string][] = [["queued", "queued\n"], ["queued\n", "queued\n"], ["", ""]];
  for (const [output, line] of printed) {
    expect(await shore(["self", "reminder", "list"], turn(() => ({ output, failed: false })).env)).toEqual({ code: 0, stdout: line, stderr: "" });
  }
  expect(await shore(["self", "reminder", "list"], turn(() => ({ output: "no schedules to list", failed: true })).env)).toEqual({ code: 1, stdout: "", stderr: "no schedules to list\n" });
});

test("a turn that has ended, a Shore that refuses and one that can't be reached are each told apart", async () => {
  const ended = turn();
  ended.close();
  expect(await shore(["self", "reminder", "list"], ended.env)).toEqual({
    code: 1, stdout: "", stderr: "error: parent command has already exited; Shore is no longer accepting requests from this shell\n",
  });
  const refusing = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 500 }) });
  servers.push(refusing);
  expect(await shore(["self", "reminder", "list"], { [SELF_TURN_VAR]: `http://127.0.0.1:${String(refusing.port)}/turn` })).toEqual({
    code: 1, stdout: "", stderr: "error: shore rejected request (HTTP 500)\n",
  });
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  const port = gone.port;
  await gone.stop(true);
  const unreachable = await shore(["self", "reminder", "list"], { [SELF_TURN_VAR]: `http://127.0.0.1:${String(port)}/turn` });
  expect(unreachable.code).toBe(1);
  expect(unreachable.stderr).toStartWith("error: failed to reach Shore at SHORE_TURN: ");
  expect(unreachable.stderr.slice("error: ".length)).not.toContain("Error");
});

test("shore self thread new starts a thread with what it is given, or what is on standard input, in a project and under a label when asked", async () => {
  expect(await asked(["thread", "new", "-1"])).toEqual(["thread", { action: "new", text: "-1" }]);
  expect(await asked(["thread", "new", "--project", "saltmarsh", "--label", "-Ch. 4-", "Read this."])).toEqual(["thread", { action: "new", text: "Read this.", project: "saltmarsh", label: "-Ch. 4-" }]);
  expect(await asked(["thread", "new"], "From a file.\n")).toEqual(["thread", { action: "new", text: "From a file." }]);
  expect(await asked(["thread", "new", "-"], "From a pipe.\n")).toEqual(["thread", { action: "new", text: "From a pipe." }]);
});

test("shore self reminder add, list and cancel pass on what they are given, and only that", async () => {
  expect(await asked(["reminder", "add", "18:00", "-2"])).toEqual(["reminder", { action: "add", when: "18:00", note: "-2" }]);
  expect(await asked(["reminder", "add", "18:00", "--", "-Ask about it-"])).toEqual(["reminder", { action: "add", when: "18:00", note: "-Ask about it-" }]);
  expect(await asked(["reminder", "add", "in 10m", "--every", "10m", "--project", "Mail", "--check", "./new-mail", "--in", "tools", "Read the new mail."]))
    .toEqual(["reminder", { action: "add", when: "in 10m", note: "Read the new mail.", every: "10m", project: "Mail", check: "./new-mail", cwd: "tools" }]);
  expect(await asked(["reminder", "add", "18:00"], "From a pipe.\n")).toEqual(["reminder", { action: "add", when: "18:00", note: "From a pipe." }]);
  expect(await asked(["reminder", "add", "18:00", "-"], "From a file.\n")).toEqual(["reminder", { action: "add", when: "18:00", note: "From a file." }]);
  expect(await asked(["reminder", "list"])).toEqual(["reminder", { action: "list" }]);
  expect(await asked(["reminder", "cancel", "3"])).toEqual(["reminder", { action: "cancel", id: "3" }]);
  expect(await asked(["reminder", "edit", "3"])).toEqual(["reminder", { action: "edit", id: "3" }]);
  expect(await asked(["reminder", "edit", "#3", "--when", "fri 18:00", "--note", "-Water the roses-", "--every", "2d", "--check", "./dry", "--in", "beds"]))
    .toEqual(["reminder", { action: "edit", id: "#3", when: "fri 18:00", note: "-Water the roses-", every: "2d", check: "./dry", cwd: "beds" }]);
  expect(await asked(["reminder", "edit", "3", "--no-every", "--no-check"])).toEqual(["reminder", { action: "edit", id: "3", every: "", check: "" }]);
  expect(await asked(["reminder", "edit", "3", "--note", "-"], "From a file.\n")).toEqual(["reminder", { action: "edit", id: "3", note: "From a file." }]);
});

test("shore self project new, edit and list pass on what they are given, clearing what they are told to", async () => {
  expect(await asked(["project", "new", "--instructions", "-Stay in it-", "--file", "a.md", "--file", "!date", "--", "-Saltmarsh-"]))
    .toEqual(["project", { action: "new", name: "-Saltmarsh-", instructions: "-Stay in it-", files: ["a.md", "!date"] }]);
  expect(await asked(["project", "edit", "-3", "--name", "Four"])).toEqual(["project", { action: "edit", project: "-3", name: "Four", add: [], remove: [] }]);
  expect(await asked(["project", "new", "Saltmarsh"])).toEqual(["project", { action: "new", name: "Saltmarsh", files: [] }]);
  expect(await asked(["project", "new", "-3"])).toEqual(["project", { action: "new", name: "-3", files: [] }]);
  expect(await asked(["project", "edit", "Saltmarsh", "--name", "-Marsh-", "--instructions", "-New-", "--file", "a.md"]))
    .toEqual(["project", { action: "edit", project: "Saltmarsh", name: "-Marsh-", instructions: "-New-", files: ["a.md"], add: [], remove: [] }]);
  expect(await asked(["project", "edit", "Saltmarsh", "--no-instructions", "--no-files"])).toEqual(["project", { action: "edit", project: "Saltmarsh", instructions: "", files: [], add: [], remove: [] }]);
  expect(await asked(["project", "edit", "Saltmarsh", "--add-file", "b.md", "--remove-file", "a.md"])).toEqual(["project", { action: "edit", project: "Saltmarsh", add: ["b.md"], remove: ["a.md"] }]);
  expect(await asked(["project", "list"])).toEqual(["project", { action: "list" }]);
  expect(await asked(["project", "new", "Saltmarsh", "--folder", "-rp-"])).toEqual(["project", { action: "new", name: "Saltmarsh", folder: "-rp-", files: [] }]);
  expect(await asked(["project", "edit", "Saltmarsh", "--folder", "-Stories-"])).toEqual(["project", { action: "edit", project: "Saltmarsh", folder: "-Stories-", add: [], remove: [] }]);
  expect(await asked(["project", "edit", "Saltmarsh", "--no-folder"])).toEqual(["project", { action: "edit", project: "Saltmarsh", folder: "", add: [], remove: [] }]);
});
