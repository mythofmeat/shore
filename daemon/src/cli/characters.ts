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
  if (data.characters.length === 0) return `${section(screen, "characters")}${empty(screen, "none yet; `shore character new <name>` makes one")}`;
  const rows = new Rows();
  for (const { name } of data.characters) rows.add(name, "", name === active ? { mark: "active", tone: "active" } : {});
  return `${section(screen, "characters")}${rows.drawn(screen)}`;
}

export function characterDetails(screen: Screen, data: CharacterDetails): string {
  return [
    section(screen, "character", data.name),
    data.active ? row(screen, "in use", "yes", "good") : "",
    row(screen, "config", data.config_dir),
    data.has_config_override ? row(screen, "own config", "yes", "warn") : "",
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
  if (flag(invocation, "info")) return await info(invocation);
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
  if (hello.selected_character !== name) throw new Error(`no character named ${JSON.stringify(name)}; \`shore character\` lists them`);
  writeActiveCharacter(terminal.env, name);
  terminal.out(`Talking to ${name}\n`);
  const shell = terminal.env["SHORE_CHARACTER"];
  if (shell !== undefined && shell !== "" && shell !== name) printWarning(terminal, `SHORE_CHARACTER names ${shell} in this shell, so commands here still talk to ${shell}; unset it to use ${name}`);
}

async function create(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  const data = await connection.operation("create_character", { name }, terminal);
  terminal.out(`Created ${name}\n  config     ${data.config_dir}\n  workspace  ${data.workspace_dir}\nTalk to it with \`shore character use ${name}\`\n`);
}

async function confirmed(terminal: Terminal, name: string): Promise<boolean> {
  if (!terminal.inIsTerminal) throw new Error(`deleting ${name} can't be undone; run it again with --yes, and with --export FILE to save a copy first`);
  terminal.err(`Deleting ${name} removes its workspace, config, avatar, threads, data, search indexes, history and usage from the daemon's machine. This can't be undone.\nType ${name} to confirm: `);
  return (await terminal.readLine()).trim() === name;
}

function forgetDeleted(terminal: Terminal, name: string): void {
  try {
    clearActiveThread(terminal.env, name);
  } catch (error) {
    printError(terminal, `could not forget the thread saved for ${name}: ${(error as Error).message}`);
  }
  if (readActiveCharacter(terminal.env) === name) {
    try {
      clearActiveCharacter(terminal.env);
      terminal.err(`${name} was the character you talked to; \`shore character\` lists the others\n`);
    } catch (error) {
      printError(terminal, `could not forget character ${name}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_CHARACTER"] === name) printWarning(terminal, `SHORE_CHARACTER still names ${name} in this shell; unset it`);
}

async function remove(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  if (!flag(invocation, "yes") && !(await confirmed(terminal, name))) {
    terminal.err(`Left ${name} alone\n`);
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

const NAME = { name: "NAME", help: "The character's name" } as const;

export const CHARACTER: CommandSpec = {
  name: "character",
  about: "List, switch, create or delete characters",
  options: [
    { long: "info", help: "Superseded by `shore character info`", hidden: true },
    { long: "json", help: "Output raw JSON" },
  ],
  commands: [
    { name: "use", about: "Talk to another character", args: [{ ...NAME, completes: "characters" }], run: choose },
    { name: "info", about: "Describe the character you're talking to", options: [{ long: "json", help: "Output raw JSON" }], run: info },
    { name: "new", about: "Create a character", more: "Its prompt comes from the [[prompt]] list in config.toml.", args: [NAME], run: create },
    {
      name: "delete",
      about: "Delete a character for good",
      more: "This removes its workspace, config, threads, data and usage history. Add --export to save a copy first.",
      args: [{ ...NAME, completes: "characters" }],
      options: [
        { long: "export", aliases: ["--archive"], value: "FILE", help: "Export the character to this file before deleting it" },
        { long: "yes", short: "y", help: "Don't ask first" },
        { long: "json", help: "Output raw JSON" },
      ],
      run: remove,
    },
  ],
  run: listing,
};
