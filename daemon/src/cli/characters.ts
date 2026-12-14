import type { CharacterDetails, CharacterListing } from "../protocol/operations.ts";
import { archiveTarget, exportTo } from "./archives.ts";
import { helloDeadline } from "./connection.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, text, type CommandSpec, type Invocation } from "./spec.ts";
import { clearActiveCharacter, clearActiveThread, readActiveCharacter, writeActiveCharacter } from "./state.ts";
import { printError, printJson, printWarning, type Terminal } from "./terminal.ts";
import { empty, row, Rows, section } from "./vocab.ts";

export function characterList(screen: Screen, data: CharacterListing, active: string | undefined): string {
  if (data.characters.length === 0) return `${section(screen, "characters")}${empty(screen, "no characters; run `shore character new <name>` to create one")}`;
  const rows = new Rows();
  for (const { name } of data.characters) rows.add(name, "", name === active ? { mark: "active", tone: "active" } : {});
  return `${section(screen, "characters")}${rows.drawn(screen)}`;
}

export function characterDetails(screen: Screen, data: CharacterDetails): string {
  return [
    section(screen, "character", data.name),
    data.active ? row(screen, "active", "yes", "good") : "",
    row(screen, "config", data.config_dir),
    data.has_config_override ? row(screen, "config override", "yes", "warn") : "",
    data.prompt_files.length > 0 ? row(screen, "prompt files", data.prompt_files.join(", ")) : "",
    row(screen, "data", data.data_dir),
  ].join("");
}

async function info(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("character_info", { name: "" }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(characterDetails(screenOf(terminal), data));
}

async function listing(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, hello } = await connect(invocation);
  const data = await connection.operation("list_characters", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(characterList(screenOf(terminal), data, hello.selected_character ?? readActiveCharacter(terminal.env)));
}

async function choose(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  const hello = await connection.hello(name, undefined, helloDeadline());
  if (hello.selected_character !== name) throw new Error(`character ${JSON.stringify(name)} not found; run \`shore character\` to list available characters`);
  writeActiveCharacter(terminal.env, name);
  terminal.out(`Active character set to ${name}\n`);
  const shell = terminal.env["SHORE_CHARACTER"];
  if (shell !== undefined && shell !== "" && shell !== name) printWarning(terminal, `SHORE_CHARACTER is set to ${shell} in this shell and overrides the saved selection; unset it to use ${name}`);
}

async function create(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  const data = await connection.operation("create_character", { name }, terminal);
  terminal.out(`Created character ${name}\n  config     ${data.config_dir}\n  workspace  ${data.workspace_dir}\nSwitch to it with \`shore character use ${name}\`\n`);
}

async function confirmed(terminal: Terminal, name: string): Promise<boolean> {
  if (!terminal.inIsTerminal) throw new Error(`deleting ${name} cannot be undone; pass --yes to confirm (use --export FILE to save a backup first)`);
  terminal.err(`Deleting ${name} permanently removes its workspace, config, avatar, threads, data, search indexes, history, and usage on the daemon.\nType ${name} to confirm: `);
  return (await terminal.readLine()).trim() === name;
}

function forgetDeleted(terminal: Terminal, name: string): void {
  try {
    clearActiveThread(terminal.env, name);
  } catch (error) {
    printError(terminal, `failed to clear saved thread for ${name}: ${(error as Error).message}`);
  }
  if (readActiveCharacter(terminal.env) === name) {
    try {
      clearActiveCharacter(terminal.env);
      terminal.err(`Cleared active character ${name}; run \`shore character\` to list remaining characters\n`);
    } catch (error) {
      printError(terminal, `failed to clear active character ${name}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_CHARACTER"] === name) printWarning(terminal, `SHORE_CHARACTER is still set to ${name} in this shell; unset it`);
}

async function remove(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  if (!flag(invocation, "yes") && !(await confirmed(terminal, name))) {
    terminal.err(`Cancelled; ${name} was not deleted\n`);
    return;
  }
  const exportFile = text(invocation, "export");
  const backup = exportFile === undefined ? undefined : archiveTarget(exportFile, name);
  if (backup !== undefined) await exportTo(connection, terminal, name, backup);
  const data = await connection.operation("delete_character", { character: name, confirm: name }, terminal);
  if (flag(invocation, "json")) printJson(terminal, backup === undefined ? data : { ...data, archive: backup });
  else terminal.out(`${backup === undefined ? "" : `Exported to ${backup}\n`}Deleted ${name}\n${data.removed.map((path) => `  removed ${path}\n`).join("")}`);
  forgetDeleted(terminal, name);
}

const NAME = { name: "NAME", help: "Character name" } as const;

export const CHARACTER: CommandSpec = {
  name: "character",
  about: "List, switch, create, or delete characters",
  options: [
    { long: "json", help: "Output raw JSON" },
  ],
  commands: [
    { name: "use", about: "Set the active character", args: [{ ...NAME, completes: "characters" }], run: choose },
    { name: "info", about: "Show details for the active character", options: [{ long: "json", help: "Output raw JSON" }], run: info },
    { name: "new", about: "Create a character", more: "Prompt files are configured via [[prompt]] entries in config.toml.", args: [NAME], run: create },
    {
      name: "delete",
      about: "Permanently delete a character",
      more: "Removes the character's workspace, config, threads, data, and usage history. Use --export to save a backup first.",
      args: [{ ...NAME, completes: "characters" }],
      options: [
        { long: "export", value: "FILE", help: "Export character archive to FILE before deleting" },
        { long: "yes", short: "y", help: "Skip confirmation prompt" },
        { long: "json", help: "Output raw JSON" },
      ],
      run: remove,
    },
  ],
  run: listing,
};
