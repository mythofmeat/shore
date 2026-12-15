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
import { REMINDER, PROJECT_COMMAND } from "./reminders.ts";
import { SELF } from "./self.ts";
import { THREADS } from "./threads.ts";

const ADDRESS_HELP = "Daemon address, e.g. https://shore.example or my-computer (default port: 7340)";

export const ROOT: CommandSpec = {
  name: "shore",
  about: "Chat with characters, manage settings, and run the Shore daemon",
  options: [
    { long: "character", short: "c", value: "CHARACTER", help: "Target character", env: "SHORE_CHARACTER", completes: "characters", global: true },
    { long: "thread", short: "t", value: "THREAD", help: "Target thread", env: "SHORE_THREAD", completes: "threads", global: true },
    { long: "addr", value: "ADDR", help: ADDRESS_HELP, env: "SHORE_ADDR", global: true },
    { long: "version", short: "V", help: "Print CLI and daemon versions" },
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
    REMINDER,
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
      more: "Runs the foreground server used by systemd and Docker. Directories are configured via SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR, and SHORE_WORKSPACE_DIR. Log level is set by SHORE_LOG_LEVEL (debug, info, warn, or error; default: info), and SHORE_LOG_FORMAT=json outputs one JSON object per line. Stop with Ctrl-C or your service manager.",
      options: [
        { long: "config", value: "FILE", help: "Path to config.toml (overrides the default config directory)" },
        { long: "addr", value: "ADDR", help: "Listen address, e.g. 127.0.0.1:7340 (overrides config)", env: "SHORE_WEB_ADDR" },
      ],
      run: async () => {
        throw new Error("`shore daemon` must be the first argument, before any options");
      },
    },
    {
      name: "completions",
      about: "Print shell completion script",
      examples: ["shore completions fish > ~/.config/fish/completions/shore.fish", "echo 'source <(shore completions bash)' >> ~/.bashrc"],
      args: [{ name: "SHELL", help: "Target shell", choices: SHELLS }],
      run: async (invocation) => {
        invocation.terminal.out(registration(text(invocation, "shell") as Shell));
      },
    },
    {
      name: "sign-in",
      about: "Sign in to a Shore daemon",
      more: "Prompts for the daemon password, or sets an initial password if none is configured. Credentials are saved per daemon address.",
      args: [{ name: "ADDRESS", help: ADDRESS_HELP, optional: true }],
      options: [
        { long: "name", value: "NAME", help: "Device name shown in the daemon's device list (default: hostname)" },
        { long: "stdin", help: "Read password from standard input (e.g. piped from a password manager)" },
      ],
      run: (invocation) => signIn(invocation),
    },
    {
      name: "devices",
      about: "List signed-in devices or sign them out",
      more: "Browsers, CLIs, and automation keys each have their own session.",
      options: [{ long: "json", inherited: true, help: "Output raw JSON" }],
      commands: [
        { name: "sign-out", about: "Revoke a browser, CLI, or automation key session", args: [{ name: "ID", help: "Device ID from `shore devices`" }], run: (invocation) => signOut(invocation) },
        { name: "link", about: "Generate a one-time browser sign-in link", options: [{ long: "address", value: "ADDRESS", help: "Base URL for the browser link (default: CLI daemon address)" }], run: (invocation) => link(invocation) },
      ],
      run: (invocation) => devices(invocation),
    },
  ],
};
