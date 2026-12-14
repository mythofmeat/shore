import { devices, link, signIn, signOut } from "./access.ts";
import { CHARACTER } from "./characters.ts";
import { CONFIG } from "./config.ts";
import { registration, SHELLS, type Shell } from "./completion.ts";
import { CONTROL, DEBUG } from "./debug.ts";
import { HANDOVER } from "./handover.ts";
import { LOG } from "./log.ts";
import { MSG } from "./msg.ts";
import { text, type CommandSpec } from "./spec.ts";
import { MODEL } from "./models.ts";
import { PROVIDER } from "./providers.ts";
import { COMPACT, SEGMENTS } from "./segments.ts";
import { STATUS_COMMANDS } from "./status.ts";
import { TRACE } from "./trace.ts";
import { EXPORT, IMPORT } from "./transfers.ts";
import { USAGE } from "./usage.ts";
import { MARKS } from "./marks.ts";
import { AGY_HOOK } from "./agy_hook.ts";
import { ALARM, PROJECT_COMMAND } from "./alarms.ts";
import { SELF } from "./self.ts";
import { THREADS } from "./threads.ts";

const ADDRESS_HELP = "The daemon's address, such as https://shore.example or my-computer (port 7340 unless given)";

export const ROOT: CommandSpec = {
  name: "shore",
  about: "Talk to your characters, set them up, and run the Shore daemon",
  options: [
    { long: "character", short: "c", value: "CHARACTER", help: "Character to talk to", env: "SHORE_CHARACTER", completes: "characters", global: true },
    { long: "thread", short: "t", value: "THREAD", help: "Thread to talk in", env: "SHORE_THREAD", completes: "threads", global: true },
    { long: "addr", value: "ADDR", help: ADDRESS_HELP, env: "SHORE_ADDR", global: true },
    { long: "version", short: "V", help: "Print this CLI's version and the daemon's" },
  ],
  commands: [
    MSG,
    COMPACT,
    HANDOVER,
    SEGMENTS,
    CHARACTER,
    THREADS,
    PROJECT_COMMAND,
    MODEL,
    PROVIDER,
    CONFIG,
    LOG,
    EXPORT,
    IMPORT,
    ...STATUS_COMMANDS,
    ALARM,
    ...CONTROL,
    USAGE,
    MARKS,
    TRACE,
    DEBUG,
    SELF,
    AGY_HOOK,
    {
      name: "daemon",
      about: "Run the daemon in the foreground",
      more: "This is what the systemd service and the Docker image run. Its folders come from SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR and SHORE_WORKSPACE_DIR. It logs at the level SHORE_LOG_LEVEL names (debug, info, warn or error; info if unset), and one JSON object per line if SHORE_LOG_FORMAT is json. Stop it with Ctrl-C, or with whatever started it.",
      options: [
        { long: "config", value: "FILE", help: "The config.toml to read instead of the one in the config folder" },
        { long: "addr", value: "ADDR", help: "The address to listen on, such as 127.0.0.1:7340, instead of the config's", env: "SHORE_WEB_ADDR" },
      ],
      run: async () => {
        throw new Error("`shore daemon` must come first, before any other option");
      },
    },
    {
      name: "completions",
      about: "Print the script that sets up completions for your shell",
      examples: ["shore completions fish > ~/.config/fish/completions/shore.fish", "echo 'source <(shore completions bash)' >> ~/.bashrc"],
      args: [{ name: "SHELL", help: "Your shell", choices: SHELLS }],
      run: async (invocation) => {
        invocation.terminal.out(registration(text(invocation, "shell") as Shell));
      },
    },
    {
      name: "sign-in",
      about: "Sign this CLI in to a daemon",
      more: "Asks for the daemon's password, or for a new one if it has none yet. The CLI keeps its own sign-in for that address.",
      args: [{ name: "ADDRESS", help: ADDRESS_HELP }],
      options: [
        { long: "name", value: "NAME", help: "What the daemon's list of devices calls this CLI; this computer's name unless given" },
        { long: "stdin", help: "Read the password from standard input, e.g. piped from a password manager" },
      ],
      run: (invocation) => signIn(invocation),
    },
    {
      name: "devices",
      about: "List what's signed in to the daemon, or sign one out",
      more: "Browsers, CLIs and automation keys each have their own sign-in.",
      options: [{ long: "json", help: "Output raw JSON" }],
      commands: [
        { name: "sign-out", about: "Sign a browser, CLI or automation key out", args: [{ name: "ID", help: "The device's id, as `shore devices` lists it" }], run: (invocation) => signOut(invocation) },
        { name: "link", about: "Print a one-time link that signs a browser in", options: [{ long: "address", value: "ADDRESS", help: "The address the browser opens, if not the one this CLI uses" }], run: (invocation) => link(invocation) },
      ],
      run: (invocation) => devices(invocation),
    },
  ],
};
