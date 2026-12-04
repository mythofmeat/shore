import { devices, link, signIn, signOut } from "./access.ts";
import { CHARACTER } from "./characters.ts";
import { CONFIG } from "./config.ts";
import { registration, SHELLS, type Shell } from "./completion.ts";
import { DEBUG } from "./debug.ts";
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
import { THREADS } from "./threads.ts";

const LEADING = "Options — must come before the command";

const ADDRESS_HELP = "The daemon's address, such as https://shore.example or my-computer (port 7340 unless given)";

export const ROOT: CommandSpec = {
  name: "shore",
  about: "Shore chat client",
  options: [
    { long: "character", short: "c", value: "CHARACTER", help: "Character to talk to", env: "SHORE_CHARACTER", completes: "characters", heading: LEADING },
    { long: "thread", short: "t", value: "THREAD", help: "Thread to talk in", env: "SHORE_THREAD", completes: "threads", heading: LEADING },
    { long: "addr", value: "ADDR", help: `${ADDRESS_HELP}; overrides discovery`, env: "SHORE_ADDR", heading: LEADING },
    { long: "version", short: "V", help: "Print version, plus the version of the daemon it connects to" },
  ],
  commands: [
    MSG,
    COMPACT,
    SEGMENTS,
    CHARACTER,
    THREADS,
    MODEL,
    PROVIDER,
    CONFIG,
    LOG,
    EXPORT,
    IMPORT,
    ...STATUS_COMMANDS,
    USAGE,
    TRACE,
    DEBUG,
    {
      name: "daemon",
      about: "Run the daemon in the foreground, as its systemd service and Docker image do",
      more: "Its folders come from SHORE_CONFIG_DIR, SHORE_DATA_DIR, SHORE_CACHE_DIR and SHORE_WORKSPACE_DIR. Whatever runs it starts and stops it: systemctl, docker compose, or Ctrl-C here.",
      options: [
        { long: "config", value: "FILE", help: "The config.toml to read instead of the one in the config folder" },
        { long: "addr", value: "ADDR", help: "The address to listen on, such as 127.0.0.1:7340, instead of the config's", env: "SHORE_WEB_ADDR" },
      ],
      run: async () => {
        throw new Error("daemon must come first, before any other option: shore daemon [OPTIONS]");
      },
    },
    {
      name: "completions",
      about: "Generate shell completions",
      args: [{ name: "SHELL", help: "Shell to generate completions for", choices: SHELLS }],
      run: async (invocation) => {
        invocation.terminal.out(registration(text(invocation, "shell") as Shell));
      },
    },
    {
      name: "sign-in",
      about: "Sign this CLI in to a daemon with its password",
      more: "The CLI then keeps its own sign-in for that address. A daemon with no password yet asks you to choose one.",
      args: [{ name: "ADDRESS", help: ADDRESS_HELP }],
      options: [
        { long: "name", value: "NAME", help: "What the daemon's list of devices calls this CLI; this computer's name unless given" },
        { long: "stdin", help: "Read the password from standard input, e.g. piped from a password manager" },
      ],
      run: (invocation) => signIn(invocation),
    },
    {
      name: "devices",
      about: "List the browsers, CLIs and automation keys signed in, sign one out, or make a sign-in link",
      options: [{ long: "json", help: "Output raw JSON" }],
      commands: [
        { name: "sign-out", about: "Sign a browser, CLI or automation key out", args: [{ name: "ID", help: "The device's id, as `shore devices` lists it" }], run: (invocation) => signOut(invocation) },
        { name: "link", about: "Print a one-time link that signs a browser in", options: [{ long: "address", value: "ADDRESS", help: "The address the browser opens, if not the one this CLI uses" }], run: (invocation) => link(invocation) },
      ],
      run: (invocation) => devices(invocation),
    },
  ],
};
