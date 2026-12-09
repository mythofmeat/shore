import { describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { COMMAND_GROUPS, renderHelp, usage } from "../src/cli/help.ts";
import { optionsIn, subcommand, type CommandSpec, type Path } from "../src/cli/spec.ts";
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

function everyPath(path: Path): Path[] {
  const leaf = path[path.length - 1] ?? path[0];
  const below = (leaf.commands ?? []).filter((command) => command.hidden !== true);
  return [path, ...below.flatMap((command) => everyPath([...path, command]))];
}

describe("help", () => {
  test("shore's own help lists its commands in groups, aligned across them, then every option, with no glossary", () => {
    expect(renderHelp([ROOT], { SHORE_CHARACTER: "ada", SHORE_ADDR: "http://x" })).toBe(`Talk to your characters, set them up, and run the Shore daemon

Usage: shore [OPTIONS] <COMMAND>

Conversation:
  msg             Send, regenerate, edit, delete, purge or mark messages
  log             Show the conversation
  compact         Compact the conversation now
  segments        List compacted segments, find messages in them, or change one

Setup:
  character       List, switch, create or delete characters
  thread          List threads, switch to one, or change one
  model           List models, switch the one in use, or change its settings
  provider        List, add or change providers and their keys
  config          Show or change the configuration
  presence        Show or change the statuses your characters see for you
  completions     Print the script that sets up completions for your shell

Inspection:
  status          Show what the character and the daemon are doing
  usage           Show token usage and costs
  marks           Count how often replies were regenerated, liked or disliked, by model or by week
  trace           Show model calls, wakes and errors
  debug           Run a tool by hand, or ping the cache

Control:
  stop            Stop all model calls, wakes and trigger checks until \`shore resume\`
  resume          Start model calls, wakes and trigger checks again after \`shore stop\`
  wake            Start a wake in the character's home thread now
  dormant         Make the character dormant, so nothing wakes it until your next message, or awake again
  start-triggers  Start the character's triggers and cache keepalive without sending a message

Daemon:
  daemon          Run the daemon in the foreground
  sign-in         Sign this CLI in to a daemon
  devices         List what's signed in to the daemon, or sign one out
  export          Export a character to a file, or back up everything
  import          Import a character's export, or a backup

Options:
  -c, --character <CHARACTER>  Character to talk to [env: SHORE_CHARACTER=ada]
  -t, --thread <THREAD>        Thread to talk in [env: SHORE_THREAD]
      --addr <ADDR>            The daemon's address, such as https://shore.example or my-computer (port 7340 unless given) [env: SHORE_ADDR=http://x]
  -V, --version                Print this CLI's version and the daemon's
  -h, --help                   Print help
`);
  });

  test("the daemon's help names its folders, and the options and environment it starts with", () => {
    expect(renderHelp(at(ROOT, "daemon"), { SHORE_WEB_ADDR: "0.0.0.0:7340" })).toBe(`Run the daemon in the foreground

This is what the systemd service and the Docker image run. Its folders come from SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR and SHORE_WORKSPACE_DIR. It logs at the level SHORE_LOG_LEVEL names (debug, info, warn or error; info if unset), and one JSON object per line if SHORE_LOG_FORMAT is json. Stop it with Ctrl-C, or with whatever started it.

Usage: shore daemon [OPTIONS]

Options:
      --config <FILE>  The config.toml to read instead of the one in the config folder
      --addr <ADDR>    The address to listen on, such as 127.0.0.1:7340, instead of the config's [env: SHORE_WEB_ADDR=0.0.0.0:7340]
  -h, --help           Print help
`);
  });

  test("every command's help is written the same way: one short line, then paragraphs that are not wrapped by hand", () => {
    for (const path of everyPath([ROOT])) {
      const leaf = path[path.length - 1] ?? ROOT;
      const where = path.map((command) => command.name).join(" ");
      expect({ where, about: leaf.about.includes("\n") || leaf.about.endsWith(".") }).toEqual({ where, about: false });
      for (const paragraph of (leaf.more ?? "").split("\n\n")) expect({ where, paragraph: paragraph.includes("\n") }).toEqual({ where, paragraph: false });
      const unexplained = [...(leaf.args ?? []).filter((arg) => arg.help === "").map((arg) => arg.name), ...optionsIn(path).filter((option) => option.hidden !== true && option.help === "").map((option) => option.long)];
      expect({ where, unexplained }).toEqual({ where, unexplained: [] });
    }
  });

  test("every command shore has is in exactly one group, and every group names commands it has", () => {
    const grouped = COMMAND_GROUPS.flatMap(([, names]) => names);
    expect([...grouped].sort()).toEqual((ROOT.commands ?? []).filter((command) => command.hidden !== true).map((command) => command.name).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  test("a command's help says what it does, more if there is more, how to call it, then its arguments and options", () => {
    expect(renderHelp(at(ROOT, "sign-in"), {})).toBe(`Sign this CLI in to a daemon

Asks for the daemon's password, or for a new one if it has none yet. The CLI keeps its own sign-in for that address.

Usage: shore sign-in [OPTIONS] <ADDRESS>

Arguments:
  <ADDRESS>  The daemon's address, such as https://shore.example or my-computer (port 7340 unless given)

Options:
      --name <NAME>  What the daemon's list of devices calls this CLI; this computer's name unless given
      --stdin        Read the password from standard input, e.g. piped from a password manager
  -h, --help         Print help
`);
    expect(renderHelp(at(ROOT, "completions"), {})).toBe(`Print the script that sets up completions for your shell

Usage: shore completions <SHELL>

Arguments:
  <SHELL>  Your shell [possible values: bash, fish, zsh]

Options:
  -h, --help  Print help

Examples:
  shore completions fish > ~/.config/fish/completions/shore.fish
  echo 'source <(shore completions bash)' >> ~/.bashrc
`);
  });

  test("a command with subcommands lists them, and a subcommand's help leaves out what only its parent takes", () => {
    expect(renderHelp(at(ROOT, "devices"), {})).toBe(`List what's signed in to the daemon, or sign one out

Browsers, CLIs and automation keys each have their own sign-in.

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
    expect(say).toContain("Arguments:\n  <WHO>       Who hears it\n  [WORDS]...  What\n");
    expect(say).toContain("  -m, --mode <MODE>  How [possible values: loud, soft]\n");
    expect(say).not.toContain("--secret");
    expect(say).not.toContain("SHORE_CHARACTER");
    const parent: CommandSpec = { ...withHidden, name: "top", commands: [{ name: "only", about: "Only", commands: [{ name: "shown", about: "Shown" }, { name: "ghost", about: "Unseen", hidden: true }] }] };
    expect(renderHelp(at(parent, "only"), {})).toBe("Only\n\nUsage: top only <COMMAND>\n\nCommands:\n  shown  Shown\n\nOptions:\n  -h, --help  Print help\n");
  });

  test("usage names the options only when there are some besides help, global ones count only at the top, and a group with nothing of its own to do needs a command", () => {
    expect(usage([ROOT])).toBe("shore [OPTIONS] <COMMAND>");
    expect(usage(at(ROOT, "msg"))).toBe("shore msg <COMMAND>");
    expect(usage(at(ROOT, "thread"))).toBe("shore thread [OPTIONS] [COMMAND]");
    expect(usage(at(ROOT, "devices", "link"))).toBe("shore devices link [OPTIONS]");
    expect(usage(at(ROOT, "devices", "sign-out"))).toBe("shore devices sign-out <ID>");
    const global: CommandSpec = { name: "shore", about: "", options: [{ long: "addr", value: "ADDR", help: "", global: true }], commands: [{ name: "go", about: "" }] };
    expect(usage(at(global))).toBe("shore [OPTIONS] <COMMAND>");
    expect(usage(at(global, "go"))).toBe("shore go");
    expect(usage(at({ name: "shore", about: "", options: [{ long: "secret", help: "", hidden: true }] }))).toBe("shore");
  });
});
