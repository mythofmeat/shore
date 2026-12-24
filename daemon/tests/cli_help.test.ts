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
    expect(renderHelp([ROOT], { SHORE_CHARACTER: "ada", SHORE_ADDR: "http://x" })).toBe(`Chat with characters, manage settings, and run the Shore daemon

Usage: shore [OPTIONS] <COMMAND>

Conversation:
  msg              Send, regenerate, edit, delete, purge, or mark messages
  log              Show conversation history
  compact          Generate a handover and archive older turns
  handover         Show, edit, or clear a thread's handover
  segments         List, search, update, or purge archived segments

Setup:
  character        List, switch, create, or delete characters
  thread           List, switch, create, or update threads
  project          List, create, or update projects
  model            List models, switch active model, or configure settings
  provider         List, add, configure, or remove providers and credentials
  config           View or modify configuration
  completions      Print shell completion script

Inspection:
  status           Show character and daemon status
  usage            Show token usage and cost summaries
  marks            Summarize reply regenerations, likes, and dislikes by model or week
  trace            Inspect recent model calls and daemon errors
  debug            Run tools directly or test cache keepalive

Control:
  reminder         List, schedule, change, or cancel the character's reminders
  stop             Pause all model calls and reminders until \`shore resume\`
  resume           Resume model calls and reminders after \`shore stop\`
  start-keepalive  Start cache keepalive without sending a message

Daemon:
  daemon           Run the daemon in the foreground
  sign-in          Sign in to a Shore daemon
  devices          List signed-in devices or sign them out
  export           Export a character archive or create a full backup
  import           Import a character archive or backup directory

Options:
  -c, --character <CHARACTER>  Target character [env: SHORE_CHARACTER=ada]
  -t, --thread <THREAD>        Target thread [env: SHORE_THREAD]
      --addr <ADDR>            Daemon address, e.g. https://shore.example or my-computer (default port: 7340) [env: SHORE_ADDR=http://x]
  -V, --version                Print CLI and daemon versions
  -h, --help                   Print help
`);
  });

  test("the daemon's help names its folders, and the options and environment it starts with", () => {
    expect(renderHelp(at(ROOT, "daemon"), { SHORE_WEB_ADDR: "0.0.0.0:7340" })).toBe(`Run the daemon in the foreground

Runs the foreground server used by systemd and Docker. Directories are configured via SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR, and SHORE_WORKSPACE_DIR. Log level is set by SHORE_LOG_LEVEL (debug, info, warn, or error; default: info), and SHORE_LOG_FORMAT=json outputs one JSON object per line. Stop with Ctrl-C or your service manager.

Usage: shore daemon [OPTIONS]

Options:
      --config <FILE>  Path to config.toml (overrides the default config directory)
      --addr <ADDR>    Listen address, e.g. 127.0.0.1:7340 (overrides config) [env: SHORE_WEB_ADDR=0.0.0.0:7340]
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
    expect(renderHelp(at(ROOT, "sign-in"), {})).toBe(`Sign in to a Shore daemon

Prompts for the daemon password, or sets an initial password if none is configured. Credentials are saved per daemon address.

Usage: shore sign-in [OPTIONS] [ADDRESS]

Arguments:
  [ADDRESS]  Daemon address, e.g. https://shore.example or my-computer (default port: 7340)

Options:
      --name <NAME>  Device name shown in the daemon's device list (default: hostname)
      --stdin        Read password from standard input (e.g. piped from a password manager)
  -h, --help         Print help

Global Options:
  -c, --character <CHARACTER>  Target character [env: SHORE_CHARACTER]
  -t, --thread <THREAD>        Target thread [env: SHORE_THREAD]
      --addr <ADDR>            Daemon address, e.g. https://shore.example or my-computer (default port: 7340) [env: SHORE_ADDR]
`);
    expect(renderHelp(at(ROOT, "completions"), {})).toBe(`Print shell completion script

Usage: shore completions <SHELL>

Arguments:
  <SHELL>  Target shell [possible values: bash, fish, zsh]

Options:
  -h, --help  Print help

Examples:
  shore completions fish > ~/.config/fish/completions/shore.fish
  echo 'source <(shore completions bash)' >> ~/.bashrc
`);
  });

  test("a command with subcommands lists them, and a subcommand's help leaves out what only its parent takes", () => {
    expect(renderHelp(at(ROOT, "devices"), {})).toBe(`List signed-in devices or sign them out

Browsers, CLIs, and automation keys each have their own session.

Usage: shore devices [OPTIONS] [COMMAND]

Commands:
  sign-out  Revoke a browser, CLI, or automation key session
  link      Generate a one-time browser sign-in link

Options:
      --json  Output raw JSON
  -h, --help  Print help

Global Options:
  -c, --character <CHARACTER>  Target character [env: SHORE_CHARACTER]
  -t, --thread <THREAD>        Target thread [env: SHORE_THREAD]
      --addr <ADDR>            Daemon address, e.g. https://shore.example or my-computer (default port: 7340) [env: SHORE_ADDR]
`);
    expect(renderHelp(at(ROOT, "devices", "sign-out"), {})).toBe(`Revoke a browser, CLI, or automation key session

Usage: shore devices sign-out [OPTIONS] <ID>

Arguments:
  <ID>  Device ID from \`shore devices\`

Options:
      --json  Output raw JSON
  -h, --help  Print help

Global Options:
  -c, --character <CHARACTER>  Target character [env: SHORE_CHARACTER]
  -t, --thread <THREAD>        Target thread [env: SHORE_THREAD]
      --addr <ADDR>            Daemon address, e.g. https://shore.example or my-computer (default port: 7340) [env: SHORE_ADDR]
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
    expect(say).toContain("SHORE_CHARACTER=ada");
    const parent: CommandSpec = { ...withHidden, name: "top", commands: [{ name: "only", about: "Only", commands: [{ name: "shown", about: "Shown" }, { name: "ghost", about: "Unseen", hidden: true }] }] };
    expect(renderHelp(at(parent, "only"), {})).toContain("Only\n\nUsage: top only <COMMAND>\n\nCommands:\n  shown  Shown\n\nOptions:\n  -h, --help  Print help\n");
  });

  test("a command's help ends with the options every command takes, unless they are hidden or the command never asks a daemon", () => {
    const root = (...options: NonNullable<CommandSpec["options"]>): CommandSpec => ({ name: "shore", about: "", options, commands: [{ name: "go", about: "Go" }, { name: "daemon", about: "Serve" }] });
    const addr = { long: "addr", value: "ADDR", help: "Where", global: true };
    const secret = { long: "secret", help: "Unseen", global: true, hidden: true };
    const own = { long: "version", help: "Version" };
    const globals = (spec: CommandSpec, name: string) => renderHelp(at(spec, name), {}).split("Global Options:\n")[1];
    expect(globals(root(addr, secret, own), "go")).toBe("      --addr <ADDR>  Where\n");
    expect([globals(root(secret, own), "go"), globals(root(addr), "daemon")]).toEqual([undefined, undefined]);
  });

  test("usage names the options only when there are some besides help, global ones count only at the top, and a group with nothing of its own to do needs a command", () => {
    expect(usage([ROOT])).toBe("shore [OPTIONS] <COMMAND>");
    expect(usage(at(ROOT, "msg"))).toBe("shore msg <COMMAND>");
    expect(usage(at(ROOT, "thread"))).toBe("shore thread [OPTIONS] [COMMAND]");
    expect(usage(at(ROOT, "devices", "link"))).toBe("shore devices link [OPTIONS]");
    expect(usage(at(ROOT, "devices", "sign-out"))).toBe("shore devices sign-out [OPTIONS] <ID>");
    const global: CommandSpec = { name: "shore", about: "", options: [{ long: "addr", value: "ADDR", help: "", global: true }], commands: [{ name: "go", about: "" }] };
    expect(usage(at(global))).toBe("shore [OPTIONS] <COMMAND>");
    expect(usage(at(global, "go"))).toBe("shore go");
    expect(usage(at({ name: "shore", about: "", options: [{ long: "secret", help: "", hidden: true }] }))).toBe("shore");
  });
});
