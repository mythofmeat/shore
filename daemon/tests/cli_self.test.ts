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
  const outside = "error: shore self works only in a character's shell while Shore runs one of its commands (SHORE_TURN is not set)\n";
  expect(await shore(["self", "schedules"], {})).toEqual({ code: 1, stdout: "", stderr: outside });
  expect(await shore(["self", "schedules"], { [SELF_TURN_VAR]: "" })).toEqual({ code: 1, stdout: "", stderr: outside });
});

test("what Shore answers is printed as a line, and a failure goes to standard error and fails the command", async () => {
  const printed: [string, string][] = [["queued", "queued\n"], ["queued\n", "queued\n"], ["", ""]];
  for (const [output, line] of printed) {
    expect(await shore(["self", "schedules"], turn(() => ({ output, failed: false })).env)).toEqual({ code: 0, stdout: line, stderr: "" });
  }
  expect(await shore(["self", "schedules"], turn(() => ({ output: "no schedules to list", failed: true })).env)).toEqual({ code: 1, stdout: "", stderr: "no schedules to list\n" });
});

test("a turn that has ended, a Shore that refuses and one that can't be reached are each told apart", async () => {
  const ended = turn();
  ended.close();
  expect(await shore(["self", "schedules"], ended.env)).toEqual({
    code: 1, stdout: "", stderr: "error: the command that started this shell has finished, so Shore takes no more from it\n",
  });
  const refusing = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 500 }) });
  servers.push(refusing);
  expect(await shore(["self", "schedules"], { [SELF_TURN_VAR]: `http://127.0.0.1:${String(refusing.port)}/turn` })).toEqual({
    code: 1, stdout: "", stderr: "error: shore refused the request (500)\n",
  });
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  const port = gone.port;
  await gone.stop(true);
  const unreachable = await shore(["self", "schedules"], { [SELF_TURN_VAR]: `http://127.0.0.1:${String(port)}/turn` });
  expect(unreachable.code).toBe(1);
  expect(unreachable.stderr).toStartWith("error: could not reach Shore at SHORE_TURN: ");
  expect(unreachable.stderr.slice("error: ".length)).not.toContain("Error");
});

test("shore self send sends what it is given, or what is on standard input, to a thread and to the phone when asked", async () => {
  expect(await asked(["send", "-1"])).toEqual(["send", { text: "-1" }]);
  expect(await asked(["send", "--to", "garden", "--push", "Hi."])).toEqual(["send", { text: "Hi.", thread: "garden", push: true }]);
  expect(await asked(["send"], "From a file.\n")).toEqual(["send", { text: "From a file." }]);
  expect(await asked(["send", "-"], "From a pipe.\n")).toEqual(["send", { text: "From a pipe." }]);
});

test("shore self thread start passes on every option it is given, and only those", async () => {
  expect(await asked([
    "thread", "start", "lighthouse", "--label", "-The lighthouse-", "--purpose", "-For the story-", "--file", "a.md", "--file", "b.md",
    "--opening", "-Where were we?", "--tag", "stories", "--tag", "drafts", "--sealed-until", "2099-12-24 08:00",
  ])).toEqual(["thread", {
    action: "start", name: "lighthouse", label: "-The lighthouse-", purpose: "-For the story-", pins: ["a.md", "b.md"],
    opening: "-Where were we?", tags: ["stories", "drafts"], sealed_until: "2099-12-24 08:00",
  }]);
  expect(await asked(["thread", "start", "lighthouse", "--file", "a.md"])).toEqual(["thread", { action: "start", name: "lighthouse", pins: ["a.md"] }]);
  expect(await asked(["thread", "start", "lighthouse"])).toEqual(["thread", { action: "start", name: "lighthouse" }]);
});

test("shore self thread edit changes only what it is given, tags included, and clears what it is told to", async () => {
  expect(await asked(["thread", "edit", "lighthouse", "--label", "-L-", "--purpose", "-P-", "--file", "a.md", "--file", "b.md"]))
    .toEqual(["thread", { action: "edit", name: "lighthouse", label: "-L-", purpose: "-P-", pins: ["a.md", "b.md"] }]);
  expect(await asked(["thread", "edit", "lighthouse", "--file", "a.md"])).toEqual(["thread", { action: "edit", name: "lighthouse", pins: ["a.md"] }]);
  expect(await asked(["thread", "edit", "lighthouse", "--no-label", "--no-purpose", "--no-files"]))
    .toEqual(["thread", { action: "edit", name: "lighthouse", label: "", purpose: "", pins: [] }]);
  expect(await asked(["thread", "edit", "lighthouse", "--tag", "stories", "--tag", "drafts"])).toEqual(["thread", { action: "edit", name: "lighthouse", tags: ["stories", "drafts"] }]);
  expect(await asked(["thread", "edit", "lighthouse", "--tag", "stories"])).toEqual(["thread", { action: "edit", name: "lighthouse", tags: ["stories"] }]);
  expect(await asked(["thread", "edit", "lighthouse", "--no-tags"])).toEqual(["thread", { action: "edit", name: "lighthouse", tags: [] }]);
  expect(await asked(["thread", "edit", "lighthouse"])).toEqual(["thread", { action: "edit", name: "lighthouse" }]);
});

test("shore self wake asks for a wake, for another thread, at a time and for a while when given, runs a schedule once, or calls one off by its number", async () => {
  expect(await asked(["wake", "-3"])).toEqual(["wake", { text: "-3" }]);
  expect(await asked(["wake", "Ask about it", "--to", "main", "--when", "2026-12-09 18:00", "--limit", "20m"]))
    .toEqual(["wake", { text: "Ask about it", to: "main", when: "2026-12-09 18:00", limit: "20m" }]);
  expect(await asked(["wake", "--run", "lamp"])).toEqual(["wake", { run: "lamp" }]);
  expect(await asked(["wake", "--call-off", "3"])).toEqual(["wake", { call_off: "3" }]);
});

test("shore self schedules and guide ask for what they show", async () => {
  expect(await asked(["schedules"])).toEqual(["schedules", {}]);
  expect(await asked(["guide", "wakes"])).toEqual(["guide", { topic: "wakes" }]);
  expect(await asked(["guide", "schedules"])).toEqual(["guide", { topic: "schedules" }]);
  expect(await asked(["guide"])).toEqual(["guide", {}]);
});
