import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { archiveTarget, progress, status } from "../src/cli/archives.ts";
import { characterDetails, characterList } from "../src/cli/characters.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { captured, type Typing } from "./support/cli.ts";
import { output, standIn, type Call, type Serving, type StandIn } from "./support/cli_stand_in.ts";
import { testRunRoot } from "./support/tmp.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const ESC = String.fromCharCode(27);

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown, serving: Serving = {}): StandIn {
  const daemon = standIn((call) => output(call, data(call)), serving);
  running.push(daemon);
  return daemon;
}

function save(daemon: StandIn, file: string, value: string): void {
  const path = join(daemon.env["SHORE_DATA_DIR"] ?? "", file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function saved(daemon: StandIn, file: string): string | undefined {
  const path = join(daemon.env["SHORE_DATA_DIR"] ?? "", file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function sent(daemon: StandIn): [string, unknown][] {
  return daemon.calls.map(({ name, body }) => [name, body]);
}

const DETAILS = {
  name: "ada", active: true, config_dir: "/cfg/ada", workspace_dir: "/ws/ada", prompt_files: ["SOUL.md", "notes/MAP.md"],
  has_config_override: false, pending_deferred_edits: [], data_dir: "/data/ada", has_data: true,
};

const deleted = (character: string, removed: string[] = []): Record<string, unknown> => ({ character, deleted: true, removed, archive: null });

describe("characters", () => {
  test("a new character names its config folder and workspace and where its prompt is laid out", async () => {
    const daemon = answering(() => ({ character: "bo", config_dir: "/cfg/characters/bo", workspace_dir: "/ws/bo" }));
    const ran = await daemon.run(["character", "new", "bo"]);
    expect(ran).toEqual({ code: 0, stderr: "", stdout: "Created bo\n  config     /cfg/characters/bo\n  workspace  /ws/bo\nTalk to it with `shore character use bo`\n" });
    expect(sent(daemon)).toEqual([["create_character", { name: "bo" }]]);
  });

  test("character info lists the prompt files and leaves the row out without any", async () => {
    const daemon = answering(() => DETAILS);
    const listed = await daemon.run(["character", "info"]);
    expect(listed.code).toBe(0);
    expect(listed.stdout.split("\n").find((line) => line.includes("prompt files"))).toEndWith("SOUL.md, notes/MAP.md");
    expect(listed.stdout).not.toContain("Definition");
    expect(sent(daemon)).toEqual([["character_info", { name: "" }]]);
    const bare = await answering(() => ({ ...DETAILS, prompt_files: [] })).run(["character", "info"]);
    expect(bare.stdout).toContain("/data/ada");
    expect(bare.stdout).not.toContain("prompt files");
    const one = await answering(() => ({ ...DETAILS, prompt_files: ["SOUL.md"] })).run(["character", "info"]);
    expect(one.stdout.split("\n").find((line) => line.includes("prompt files"))).toEndWith("SOUL.md");
  });

  test("the old --info spelling still works but help leaves it out", async () => {
    const daemon = answering(() => DETAILS);
    expect((await daemon.run(["character", "--help"])).stdout).not.toContain("--info");
  });

  test("character info shows each fact on its own row, the override warned about", () => {
    expect(characterDetails(PLAIN, { ...DETAILS, has_config_override: true })).toBe([
      `── character · ada ${"─".repeat(61)}`,
      "  in use       yes",
      "  config       /cfg/ada",
      "  own config   yes",
      "  prompt files SOUL.md, notes/MAP.md",
      "  data         /data/ada",
      "",
    ].join("\n"));
    expect(characterDetails(PLAIN, { ...DETAILS, active: false, prompt_files: [] })).not.toMatch(/in use|own config|prompt files/);
    const coloured = characterDetails({ coloured: true, decorated: true, width: 80 }, { ...DETAILS, has_config_override: true });
    expect(coloured).toContain(`${ESC}[38;5;10myes${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;11myes${ESC}[0m`);
  });

  test("character info is printed as JSON when asked, and the old --info flag still shows it", async () => {
    const json = await answering(() => DETAILS).run(["character", "info", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual(DETAILS);
    const daemon = answering(() => DETAILS);
    const old = await daemon.run(["character", "--info"]);
    expect(old.stdout).toStartWith("── character · ada ");
    expect(sent(daemon)).toEqual([["character_info", { name: "" }]]);
    expect(JSON.parse((await answering(() => DETAILS).run(["character", "--info", "--json"])).stdout)).toEqual(DETAILS);
  });

  test("the character list names every character and marks the saved one", async () => {
    const listing = { characters: [{ name: "ada" }, { name: "bo" }] };
    const daemon = answering(() => listing, { hello: (asked) => ({ character: asked.character === "bo" ? "bo" : "ada", thread: "main" }) });
    const ran = await daemon.run(["character"]);
    expect(ran.stdout.split("\n").slice(1, -1).map((line) => line.trim())).toEqual(["* ada", "bo"]);
    expect(sent(daemon)).toEqual([["list_characters", {}]]);
    save(daemon, "active_character", "bo");
    expect((await daemon.run(["character"])).stdout).toBe(`── characters ${"─".repeat(66)}\n    ada\n  * bo\n`);
    expect(JSON.parse((await daemon.run(["character", "--json"])).stdout)).toEqual(listing);
    expect(characterList(PLAIN, { characters: [] }, undefined)).toBe(`── characters ${"─".repeat(66)}\n  (none yet; \`shore character new <name>\` makes one)\n`);
    expect(characterList({ coloured: true, decorated: true, width: 20 }, { characters: [{ name: "bo" }] }, "bo")).toContain(`${ESC}[38;5;14m*${ESC}[0m ${ESC}[38;5;14mbo${ESC}[0m`);
  });

  test("switching character saves it once the daemon serves it, and refuses one it doesn't", async () => {
    const daemon = answering(() => ({}), { hello: (asked) => ({ character: asked.character === "bo" ? "bo" : "ada", thread: "main" }) });
    const switched = await daemon.run(["character", "use", "bo"]);
    expect(switched).toEqual({ code: 0, stderr: "", stdout: "Talking to bo\n" });
    const shadowed = await daemon.run(["character", "use", "bo"], {}, { SHORE_CHARACTER: "ada" });
    expect([shadowed.stdout, shadowed.stderr]).toEqual(["Talking to bo\n", "warning: SHORE_CHARACTER names ada in this shell, so commands here still talk to ada; unset it to use bo\n"]);
    expect(saved(daemon, "active_character")).toBe("bo");
    const refused = await daemon.run(["character", "use", "cy"]);
    expect(refused).toEqual({ code: 1, stdout: "", stderr: "error: no character named \"cy\"; `shore character` lists them\n" });
    expect(saved(daemon, "active_character")).toBe("bo");
    expect(daemon.calls).toEqual([]);
  });
});

describe("deleting a character", () => {
  test("without a terminal to confirm on, it asks for --yes and deletes nothing", async () => {
    const daemon = answering(() => deleted("ada"));
    const ran = await daemon.run(["character", "delete", "ada"]);
    expect(ran).toEqual({ code: 1, stdout: "", stderr: "error: deleting ada can't be undone; run it again with --yes, and with --export FILE to save a copy first\n" });
    expect(daemon.calls).toEqual([]);
  });

  test("on a terminal it deletes only when the name is typed back", async () => {
    const daemon = answering((call) => deleted(String(call.body["character"])));
    const typed: Typing = { inTerminal: true, input: " bo \n" };
    const yes = await daemon.run(["character", "delete", "bo"], typed);
    expect(yes.stderr).toBe("Deleting bo removes its workspace, config, avatar, threads, data, search indexes, history and usage from the daemon's machine. This can't be undone.\nType bo to confirm: ");
    expect(yes.stdout).toBe("Deleted bo\n");
    expect(sent(daemon)).toEqual([["delete_character", { character: "bo", confirm: "bo" }]]);
    const no = await daemon.run(["character", "delete", "bo"], { inTerminal: true, input: "b\nbo\n" });
    expect([no.code, no.stdout]).toEqual([0, ""]);
    expect(no.stderr).toEndWith("Type bo to confirm: Left bo alone\n");
    expect(daemon.calls).toHaveLength(1);
  });

  test("deleting the saved character forgets it and its thread, and warns when the shell still names it", async () => {
    const daemon = answering(() => deleted("ada", ["/cfg/ada"]), { hello: (asked) => ({ character: "ada", thread: asked.thread ?? "main" }) });
    save(daemon, "active_character", "ada");
    save(daemon, "active_thread/ada", "lighthouse");
    const ran = await daemon.run(["character", "delete", "ada", "--yes"]);
    expect(ran).toEqual({ code: 0, stdout: "Deleted ada\n  removed /cfg/ada\n", stderr: "ada was the character you talked to; `shore character` lists the others\n" });
    expect([saved(daemon, "active_character"), saved(daemon, "active_thread/ada")]).toEqual([undefined, undefined]);
    save(daemon, "active_character", "bo");
    const named = await daemon.run(["character", "delete", "ada", "-y"], {}, { SHORE_CHARACTER: "ada" });
    expect(named).toEqual({ code: 0, stdout: "Deleted ada\n  removed /cfg/ada\n", stderr: "warning: SHORE_CHARACTER still names ada in this shell; unset it\n" });
    expect(saved(daemon, "active_character")).toBe("bo");
  });

  test("deleting another character leaves the saved one, and a saved thread that can't be removed is reported after the delete", async () => {
    const daemon = answering((call) => deleted(String(call.body["character"])));
    save(daemon, "active_character", "ada");
    expect(await daemon.run(["character", "delete", "bo", "--yes"])).toEqual({ code: 0, stderr: "", stdout: "Deleted bo\n" });
    expect(saved(daemon, "active_character")).toBe("ada");
    mkdirSync(join(daemon.env["SHORE_DATA_DIR"] ?? "", "active_thread", "bo", "stuck"), { recursive: true });
    const stuck = await daemon.run(["character", "delete", "bo", "--yes"]);
    expect(stuck.code).toBe(0);
    expect(stuck.stderr).toStartWith("error: could not forget the thread saved for bo: ");
  });

  test("a saved character that can't be forgotten is reported after the delete", async () => {
    const daemon = answering(() => deleted("ada"));
    save(daemon, "active_character", "ada");
    const data = daemon.env["SHORE_DATA_DIR"] ?? "";
    chmodSync(data, 0o555);
    try {
      const ran = await daemon.run(["character", "delete", "ada", "--yes"]);
      expect([ran.code, ran.stdout]).toEqual([0, "Deleted ada\n"]);
      expect(ran.stderr).toStartWith("error: could not forget character ada: ");
    } finally {
      chmodSync(data, 0o755);
    }
  });

  test("a delete's raw answer is printed as JSON", async () => {
    const daemon = answering(() => deleted("ada", ["/cfg/ada"]));
    const ran = await daemon.run(["character", "delete", "ada", "--yes", "--json"]);
    expect(JSON.parse(ran.stdout)).toEqual(deleted("ada", ["/cfg/ada"]));
  });

  test("--export saves a copy first, without overwriting anything, and names it", async () => {
    const folder = mkdtempSync(join(testRunRoot(), "cli-export-"));
    const exported = { character: "ada", archive: "", bytes: 5, live: false, call_diagnostics: "kept", external_memory: "none", transfer: "t-1" };
    const daemon = answering((call) => (call.name === "export_character" ? exported : deleted("ada")), { transfers: { "t-1": "tar!!" } });
    const target = join(folder, "ada.tar");
    const ran = await daemon.run(["character", "delete", "ada", "--yes", "--export", target]);
    expect(ran).toEqual({ code: 0, stderr: "", stdout: `Exported to ${target}\nDeleted ada\n` });
    expect(readFileSync(target, "utf8")).toBe("tar!!");
    expect((statSync(target).mode & 0o777).toString(8)).toBe("600");
    expect(readdirSync(folder)).toEqual(["ada.tar"]);
    expect(sent(daemon)).toEqual([["export_character", { character: "ada" }], ["delete_character", { character: "ada", confirm: "ada" }]]);
    expect(daemon.opened).toEqual(["transfer t-1"]);
    const again = await daemon.run(["character", "delete", "ada", "--yes", "--archive", target]);
    expect(again).toEqual({ code: 1, stdout: "", stderr: `error: refusing to overwrite ${target}\n` });
    const json = await daemon.run(["character", "delete", "ada", "--yes", "--json", "--export", join(folder, "two.tar")]);
    expect(JSON.parse(json.stdout)).toEqual({ ...deleted("ada"), archive: join(folder, "two.tar") });
    const watched = await daemon.run(["character", "delete", "ada", "--yes", "--export", join(folder, "watched.tar")], { errTerminal: true });
    expect(watched.stderr).toBe("Packing ada on the daemon...\n\r\u001B[2KDownloading 5 B of 5 B (100%)\n");
  });

  test("an export the daemon keeps, or sends short, deletes nothing and leaves no file behind", async () => {
    const folder = mkdtempSync(join(testRunRoot(), "cli-export-"));
    const exported = { character: "ada", archive: "/srv/ada.tar", bytes: 9, live: false, call_diagnostics: "kept", external_memory: "none" };
    const kept = answering(() => exported);
    expect(await kept.run(["character", "delete", "ada", "--yes", "--export", join(folder, "a.tar")])).toEqual({ code: 1, stdout: "", stderr: "error: the daemon kept the export instead of offering it for download\n" });
    expect(sent(kept)).toEqual([["export_character", { character: "ada" }]]);
    const short = answering(() => ({ ...exported, transfer: "t-2" }), { transfers: { "t-2": "tar" } });
    expect(await short.run(["character", "delete", "ada", "--yes", "--export", join(folder, "b.tar")])).toEqual({ code: 1, stdout: "", stderr: "error: the daemon sent 3 of the export's 9 bytes\n" });
    expect(readdirSync(folder)).toEqual([]);
  });

  test("an export path must be new, in a folder that exists", () => {
    const folder = mkdtempSync(join(testRunRoot(), "cli-export-"));
    writeFileSync(join(folder, "taken.tar"), "");
    expect(archiveTarget(join(folder, "new.tar"), "ada")).toBe(join(folder, "new.tar"));
    expect(() => archiveTarget(join(folder, "taken.tar"), "ada")).toThrow(`refusing to overwrite ${join(folder, "taken.tar")}`);
    expect(() => archiveTarget(join(folder, "missing", "a.tar"), "ada")).toThrow(`no directory to write ${join(folder, "missing", "a.tar")} into`);
    expect(() => archiveTarget(join(folder, "taken.tar", "a.tar"), "ada")).toThrow("no directory to write");
    expect(() => archiveTarget(join(folder, "taken.tar", "sub", "a.tar"), "ada")).toThrow("no directory to write");
    mkdirSync(join(folder, "real"));
    symlinkSync(join(folder, "real"), join(folder, "linked"));
    expect(archiveTarget(join(folder, "linked", "a.tar"), "ada")).toBe(join(folder, "linked", "a.tar"));
    symlinkSync(join(folder, "nowhere"), join(folder, "dangling"));
    expect(() => archiveTarget(join(folder, "dangling"), "ada")).toThrow("refusing to overwrite");
    expect(archiveTarget(undefined, "ada")).toBe(join(process.cwd(), "ada.shore.tar"));
  });

  test("export progress shows only on a terminal", () => {
    const quiet = captured({});
    status(quiet, "Packing...");
    progress(quiet, "Downloading", 1, 2);
    expect(quiet.stderr).toBe("");
    const shown = captured({}, { errTerminal: true });
    status(shown, "Packing...");
    progress(shown, "Downloading", 1_500_000, 3_000_000);
    progress(shown, "Downloading", 3_000_000, 3_000_000);
    progress(shown, "Downloading", 0, 0);
    progress(shown, "Downloading", 9, 4);
    progress(shown, "Downloading", 50, 51);
    expect(shown.stderr).toBe("Packing...\n\r\u001B[2KDownloading 1.4 MB of 2.9 MB (50%)\r\u001B[2KDownloading 2.9 MB of 2.9 MB (100%)\n\r\u001B[2KDownloading 0 B of 0 B (100%)\n\r\u001B[2KDownloading 9 B of 4 B (100%)\n\r\u001B[2KDownloading 50 B of 51 B (98%)");
  });
});
