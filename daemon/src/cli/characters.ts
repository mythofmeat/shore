import type { CharacterDetails, CharacterListing } from "../protocol/operations.ts";
import { archiveTarget, exportTo } from "./archives.ts";
import { helloDeadline } from "./connection.ts";
import { screenOf, sectionHeader, speakerTone, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, text, type CommandSpec, type Invocation } from "./spec.ts";
import { clearActiveCharacter, clearActiveThread, readActiveCharacter, writeActiveCharacter } from "./state.ts";
import { printError, printJson, type Terminal } from "./terminal.ts";
import { empty, row, Rows, section } from "./vocab.ts";

export function characterList(screen: Screen, data: CharacterListing, active: string | undefined): string {
  if (data.characters.length === 0) return `${section(screen, "characters")}${empty(screen, "no characters configured")}`;
  const rows = new Rows();
  for (const { name } of data.characters) rows.add(name, "", name === active ? { mark: "active", tone: "active" } : {});
  return `${section(screen, "characters")}${rows.drawn(screen)}`;
}

export function characterDetails(screen: Screen, data: CharacterDetails): string {
  return [
    sectionHeader(screen, "Character", ""),
    row(screen, "Name", data.name, speakerTone(data.name)),
    data.active ? row(screen, "Active", "yes", "good") : "",
    row(screen, "Config", data.config_dir),
    data.has_config_override ? row(screen, "Config override", "yes", "warn") : "",
    data.prompt_files.length > 0 ? row(screen, "Prompt files", data.prompt_files.join(", ")) : "",
    row(screen, "Data", data.data_dir),
    "\n",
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
  const { connection } = await connect(invocation);
  const data = await connection.operation("list_characters", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(characterList(screenOf(terminal), data, readActiveCharacter(terminal.env)));
}


async function choose(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  const hello = await connection.hello(name, undefined, helloDeadline());
  if (hello.selected_character !== name) throw new Error(`no character named ${JSON.stringify(name)}; run \`shore character\` to list them`);
  writeActiveCharacter(terminal.env, name);
  terminal.out(`Switched to character: ${name}\nTo override per-terminal: export SHORE_CHARACTER=${name}\n`);
}

async function create(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  const data = await connection.operation("create_character", { name }, terminal);
  terminal.out(`Created ${name}\n  config     ${data.config_dir}\n  workspace  ${data.workspace_dir}\nIts prompt is the [[prompt]] list in config. Switch to it with: shore character ${name}\n`);
}

async function confirmed(terminal: Terminal, name: string): Promise<boolean> {
  if (!terminal.inIsTerminal) throw new Error(`deleting ${name} cannot be undone; re-run with --yes (add --export FILE to save a copy first)`);
  terminal.err(`Deleting ${name} removes, on the daemon host: its workspace,\nits config and avatar, its threads and data, its search indexes, and its rows in\nthe history and usage databases. This cannot be undone.\nType the character name to confirm:\n`);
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
      terminal.out(`${name} was your saved character; \`shore character\` lists what is left\n`);
    } catch (error) {
      printError(terminal, `could not forget character ${name}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_CHARACTER"] === name) terminal.err(`SHORE_CHARACTER still names ${name} in this shell — unset it\n`);
}

async function remove(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = text(invocation, "name") ?? "";
  const { connection } = await connect(invocation);
  if (!flag(invocation, "yes") && !(await confirmed(terminal, name))) {
    terminal.err(`Left ${name} alone.\n`);
    return;
  }
  const exportFile = text(invocation, "export");
  const backup = exportFile === undefined ? undefined : archiveTarget(exportFile, name);
  if (backup !== undefined) await exportTo(connection, terminal, name, backup);
  const data = await connection.operation("delete_character", { character: name, confirm: name }, terminal);
  if (flag(invocation, "json")) printJson(terminal, backup === undefined ? data : { ...data, archive: backup });
  else terminal.out(`${backup === undefined ? "" : `Backed up to ${backup}\n`}Deleted character: ${name}\n${data.removed.map((path) => `  removed ${path}\n`).join("")}`);
  forgetDeleted(terminal, name);
}

const NAME = { name: "NAME", help: "Character name" } as const;

export const CHARACTER: CommandSpec = {
  name: "character",
  about: "List characters, or switch to another one",
  options: [
    { long: "info", help: "Superseded by `shore character info`", hidden: true },
    { long: "json", help: "Output raw JSON", inherited: true },
  ],
  commands: [
    { name: "use", about: "Switch to another character", args: [{ ...NAME, completes: "characters" }], run: choose },
    { name: "info", about: "Describe the active character", run: info },
    { name: "new", about: "Create a new character", args: [NAME], run: create },
    {
      name: "delete",
      about: "Delete a character for good: its workspace, config, threads, data and usage history. Pass --export to save a copy first",
      args: [{ ...NAME, completes: "characters" }],
      options: [
        { long: "export", aliases: ["--archive"], value: "FILE", help: "Export the character to this file before deleting it" },
        { long: "yes", short: "y", help: "Delete without the confirmation prompt" },
      ],
      run: remove,
    },
  ],
  run: listing,
};
