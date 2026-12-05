import { describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { COMMAND_GROUPS, renderHelp, usage } from "../src/cli/help.ts";
import { subcommand, type CommandSpec, type Path } from "../src/cli/spec.ts";
import { FIXTURE } from "./support/cli_fixture.ts";

function at(root: CommandSpec, ...names: string[]): Path {
  const path: [CommandSpec, ...CommandSpec[]] = [root];
  for (const name of names) {
    const next = subcommand(path[path.length - 1] ?? root, name);
    if (next === undefined) throw new Error(`no command ${name}`);
    path.push(next);
  }
  return path;
}

const GLOSSARY = `Words Shore uses:
  compact, segment  Compacting moves a thread's older turns out of the model's
                    context into a segment. You can still open a segment, and
                    the character can still search it.
  wake              A turn the character takes on its own, without a message
                    from you. Its triggers decide when.
  dormant           Not waking on its own. After a run of wakes without you, a
                    character goes dormant until you write again.
  prompt files      Files, and the output of commands, kept in a thread's
                    prompt.
  subagent          A separate model the character can hand a task to.`;

describe("help", () => {
  test("shore's own help lists its commands in groups, aligned across them, then its options and the words it uses", () => {
    expect(renderHelp([ROOT], { SHORE_CHARACTER: "ada", SHORE_ADDR: "http://x" })).toBe(`Shore chat client

Usage: shore [OPTIONS] [COMMAND]

Conversation:
  msg          Send or change messages
  log          Show the conversation

Maintenance:
  compact      Compact the conversation now, moving its older turns into a segment
  segments     List the segments of compacted turns, or label, note or exclude one
  export       Export one character to a file, or back everything up into a folder with --all
  import       Import a character's export file or a backup; existing characters and files are never overwritten

Configuration:
  character    List characters, or switch to another one
  thread       List conversation threads, or switch to another one
  model        List models, switch the one in use, or change its settings
  provider     List providers with their keys and logins; add, change or remove one
  config       Show or modify configuration

Inspection:
  status       Show daemon and session status
  usage        Show token usage statistics and costs
  trace        See what the daemon did behind the conversation: model calls, wakes, subagent runs and errors

Control:
  presence     Show the statuses your characters see for you, and turn them on or off
  stop         Stop everything at once: cut off every model call in flight and start none, nor any wake or trigger check, until \`shore resume\`
  resume       Let Shore call models and start wakes and trigger checks again after \`shore stop\`

Shell:
  completions  Generate shell completions

Signing in:
  sign-in      Sign this CLI in to a daemon with its password
  devices      List the browsers, CLIs and automation keys signed in, sign one out, or make a sign-in link

Daemon:
  daemon       Run the daemon in the foreground, as its systemd service and Docker image do

Advanced:
  debug        Start a wake, make the character dormant or awake, or run a tool, by hand

Options:
  -V, --version  Print version, plus the version of the daemon it connects to
  -h, --help     Print help

Options — must come before the command:
  -c, --character <CHARACTER>  Character to talk to [env: SHORE_CHARACTER=ada]
  -t, --thread <THREAD>        Thread to talk in [env: SHORE_THREAD=]
      --addr <ADDR>            The daemon's address, such as https://shore.example or my-computer (port 7340 unless given); overrides discovery [env: SHORE_ADDR=http://x]

${GLOSSARY}
`);
  });

  test("the daemon's help names its folders, and the options and environment it starts with", () => {
    expect(renderHelp(at(ROOT, "daemon"), { SHORE_WEB_ADDR: "0.0.0.0:7340" })).toBe(`Run the daemon in the foreground, as its systemd service and Docker image do

Its folders come from SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR and SHORE_WORKSPACE_DIR. Whatever runs it starts and stops it: systemctl, docker compose, or Ctrl-C here.

Usage: shore daemon [OPTIONS]

Options:
      --config <FILE>  The config.toml to read instead of the one in the config folder
      --addr <ADDR>    The address to listen on, such as 127.0.0.1:7340, instead of the config's [env: SHORE_WEB_ADDR=0.0.0.0:7340]
  -h, --help           Print help
`);
  });

  test("every command shore has is in exactly one group, and every group names commands it has", () => {
    const grouped = COMMAND_GROUPS.flatMap(([, names]) => names);
    expect([...grouped].sort()).toEqual((ROOT.commands ?? []).filter((command) => command.hidden !== true).map((command) => command.name).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  test("a command's help says what it does, more if there is more, how to call it, then its arguments and options", () => {
    expect(renderHelp(at(ROOT, "sign-in"), {})).toBe(`Sign this CLI in to a daemon with its password

The CLI then keeps its own sign-in for that address. A daemon with no password yet asks you to choose one.

Usage: shore sign-in [OPTIONS] <ADDRESS>

Arguments:
  <ADDRESS>  The daemon's address, such as https://shore.example or my-computer (port 7340 unless given)

Options:
      --name <NAME>  What the daemon's list of devices calls this CLI; this computer's name unless given
      --stdin        Read the password from standard input, e.g. piped from a password manager
  -h, --help         Print help
`);
    expect(renderHelp(at(ROOT, "completions"), {})).toBe(`Generate shell completions

Usage: shore completions <SHELL>

Arguments:
  <SHELL>  Shell to generate completions for [possible values: bash, fish, zsh]

Options:
  -h, --help  Print help
`);
  });

  test("a command with subcommands lists them, and a subcommand's help leaves out what only its parent takes", () => {
    expect(renderHelp(at(ROOT, "devices"), {})).toBe(`List the browsers, CLIs and automation keys signed in, sign one out, or make a sign-in link

Usage: shore devices [OPTIONS] [COMMAND]

Commands:
  sign-out  Sign a browser, CLI or automation key out
  link      Print a one-time link that signs a browser in

Options:
      --json  Output raw JSON
  -h, --help  Print help
`);
    expect(renderHelp(at(ROOT, "devices", "sign-out"), {})).toBe(`Sign a browser, CLI or automation key out

Usage: shore devices sign-out <ID>

Arguments:
  <ID>  The device's id, as \`shore devices\` lists it

Options:
  -h, --help  Print help
`);
  });

  test("hidden options and commands stay out of help, options passed down show below, and many values are marked", () => {
    const withHidden: CommandSpec = { ...FIXTURE, commands: [...(FIXTURE.commands ?? []), { name: "ghost", about: "Unseen", hidden: true }] };
    const group = renderHelp(at(withHidden, "group"), {});
    expect(group).toContain("Commands:\n  inner  Inside\n");
    expect(renderHelp(at(withHidden, "group", "inner"), {})).toContain("Options:\n      --json  JSON\n  -h, --help  Print help\n");
    const say = renderHelp(at(withHidden, "say"), { SHORE_CHARACTER: "ada" });
    expect(say).toContain("Usage: shore say [OPTIONS] <WHO> [WORDS]...\n");
    expect(say).toContain("Arguments:\n  <WHO>       Who hears it\n  <WORDS>...  What\n");
    expect(say).toContain("  -m, --mode <MODE>  How [possible values: loud, soft]\n");
    expect(say).not.toContain("--secret");
    expect(say).not.toContain("SHORE_CHARACTER");
    const parent: CommandSpec = { ...withHidden, name: "top", commands: [{ name: "only", about: "Only", commands: [{ name: "shown", about: "Shown" }, { name: "ghost", about: "Unseen", hidden: true }] }] };
    expect(renderHelp(at(parent, "only"), {})).toBe("Only\n\nUsage: top only [COMMAND]\n\nCommands:\n  shown  Shown\n\nOptions:\n  -h, --help  Print help\n");
  });

  test("usage names the options only when there are some besides help and the leading ones", () => {
    expect(usage([ROOT])).toBe("shore [OPTIONS] [COMMAND]");
    expect(usage(at(ROOT, "devices", "link"))).toBe("shore devices link [OPTIONS]");
    expect(usage(at(ROOT, "devices", "sign-out"))).toBe("shore devices sign-out <ID>");
    expect(usage(at({ name: "shore", about: "", options: [{ long: "addr", value: "ADDR", help: "", heading: "Leading" }], commands: [] }))).toBe("shore [COMMAND]");
    expect(usage(at({ name: "shore", about: "", options: [{ long: "secret", help: "", hidden: true }] }))).toBe("shore");
  });
});
