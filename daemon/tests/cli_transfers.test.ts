import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { uploaded } from "../src/cli/archives.ts";
import { blockHash } from "../src/cli/backups.ts";
import type { Connection } from "../src/cli/connection.ts";
import { tarEntries } from "../src/cli/tar_reader.ts";
import { backupSummary, importText } from "../src/cli/transfers.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type Serving, type StandIn } from "./support/cli_stand_in.ts";
import { bytes, tar } from "./support/tar.ts";
import { testRunRoot } from "./support/tmp.ts";

type Json = Record<string, unknown>;

const ARCHIVE = "pretend archive bytes";
const DATABASE = "the database, small enough to be one block";
const SAVED = { character: "ada", archive: "/spool/archive.tar", live: true, call_diagnostics: "included", external_memory: "rebuild_from_archived_segments" };
const IMPORTED = { characters: ["ada"], skipped: ["bo"], restored: [], kept: [] };

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown, serving: Serving = {}): StandIn {
  const daemon = standIn((call) => output(call, data(call)), serving);
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): [string, unknown][] {
  return daemon.calls.map(({ name, body }) => [name, body]);
}

function home(): string {
  return mkdtempSync(join(testRunRoot(), "cli-transfers-"));
}

function backup(answer: Json, bytesSent: number): Json {
  return { characters: ["ada"], archive: "/spool/backup.tar", transfer: "t-down", files: 0, files_sent: 0, blocks: 0, blocks_sent: 0, ...answer, bytes: bytesSent };
}

function transferring(served: string, total: number): StandIn {
  return answering((call) => {
    if (call.name === "export_character") return { ...SAVED, bytes: total, transfer: "t-down" };
    return call.name === "export_backup" ? backup({}, total) : IMPORTED;
  }, { transfers: { "t-down": served } });
}

function listed(files: readonly (readonly [string, string, string])[], secretsLeftOut: boolean): Json {
  return {
    format: "shore-backup", version: 2, created_at: "2026-10-21T00:00:00Z", characters: ["ada"], source: { data: "/srv/data", cache: "/srv/cache" },
    entries: files.map(([path, text, mtime]) => ({ path, kind: "file", mode: 420, size: text.length, mtime })),
    database: { bytes: DATABASE.length, block_bytes: 4096, blocks: [blockHash(bytes(DATABASE))] },
    ...(secretsLeftOut ? { secrets_left_out: true } : {}),
  };
}

function backingUp(delta: Uint8Array, answer: Json): StandIn {
  return answering((call) => (call.name === "export_backup" ? backup(answer, delta.length) : { characters: ["ada"], skipped: [], restored: [], kept: [] }), { transfers: { "t-down": delta } });
}

function names(archive: Uint8Array, dir: string): string[] {
  const path = join(dir, "uploaded.tar");
  writeFileSync(path, archive);
  const fd = openSync(path, "r");
  try {
    return [...tarEntries(fd)].map((entry) => entry.name).sort();
  } finally {
    closeSync(fd);
  }
}

const FIRST_FILES = [["workspace/ada/SOUL.md", "You are ada.\n", "1700000000000000000"], ["workspace/ada/notes.md", "one\n", "1700000000000000001"]] as const;
const LATER_FILES = [["workspace/ada/SOUL.md", "You are ada.\n", "1700000000000000000"], ["workspace/ada/notes.md", "two, longer\n", "1700000000000000005"]] as const;

function firstBackup(): StandIn {
  return backingUp(
    tar([{ name: "workspace/ada/SOUL.md", content: "You are ada.\n" }, { name: "workspace/ada/notes.md", content: "one\n" }, { name: "data/shore.db", content: DATABASE }, { name: "manifest.json", content: JSON.stringify(listed(FIRST_FILES, true)) }]),
    { files: 2, files_sent: 2, blocks: 1, blocks_sent: 1, secrets_left_out: true },
  );
}

function laterDelta(): Uint8Array {
  return tar([{ name: "workspace/ada/notes.md", content: "two, longer\n" }, { name: "manifest.json", content: JSON.stringify(listed(LATER_FILES, false)) }]);
}

function laterBackup(): StandIn {
  return backingUp(laterDelta(), { files: 2, files_sent: 1, blocks: 1, blocks_sent: 0 });
}

describe("shore export and import", () => {
  test("a saved character is downloaded whole into the file named", async () => {
    const stand = transferring(ARCHIVE, ARCHIVE.length);
    const dir = home();
    const target = join(dir, "ada.shore.tar");
    expect(await stand.run(["export", "ada", "--output", target])).toEqual({ code: 0, stderr: "", stdout: `Exported ada to ${target} (${String(ARCHIVE.length)} B)\n` });
    expect(readFileSync(target, "utf8")).toBe(ARCHIVE);
    expect(readdirSync(dir)).toEqual(["ada.shore.tar"]);
    expect(sent(stand)).toEqual([["export_character", { character: "ada" }]]);
    expect(stand.opened).toEqual(["transfer t-down"]);
    const json = await stand.run(["export", "ada", "-o", join(dir, "two.tar"), "--json"]);
    expect(JSON.parse(json.stdout)).toEqual({ ...SAVED, bytes: ARCHIVE.length, archive: join(dir, "two.tar") });
    const current = await stand.run(["export", "-o", join(dir, "three.tar")]);
    expect([current.code, sent(stand).at(-1)]).toEqual([0, ["export_character", { character: "ada" }]]);
  });

  test("a download that comes up short is refused and leaves no file", async () => {
    const stand = transferring("short", ARCHIVE.length);
    const dir = home();
    expect(await stand.run(["export", "ada", "--output", join(dir, "ada.shore.tar")])).toEqual({ code: 1, stdout: "", stderr: `error: incomplete download: received 5 of ${String(ARCHIVE.length)} bytes\n` });
    expect(readdirSync(dir)).toEqual([]);
  });

  test("an archive is uploaded whole and then imported by its transfer", async () => {
    const stand = transferring(ARCHIVE, ARCHIVE.length);
    const dir = home();
    const archive = join(dir, "ada.shore.tar");
    writeFileSync(archive, ARCHIVE);
    expect(await stand.run(["import", archive])).toEqual({ code: 0, stderr: "", stdout: "Imported character ada\nSkipped (already exists): bo\n" });
    expect(stand.uploads.map((upload) => Buffer.from(upload).toString())).toEqual([ARCHIVE]);
    expect(sent(stand)).toEqual([["import_archive", { transfer: "t-up" }]]);
    expect(JSON.parse((await stand.run(["import", archive, "--json"])).stdout)).toEqual(IMPORTED);

    const empty = join(dir, "empty.tar");
    writeFileSync(empty, "");
    expect(await stand.run(["import", empty])).toEqual({ code: 1, stdout: "", stderr: "error: cannot upload empty payload\n" });
    expect(await stand.run(["import", join(dir, "missing.tar")])).toEqual({ code: 1, stdout: "", stderr: `error: ENOENT: no such file or directory, stat '${join(dir, "missing.tar")}'\n` });
    const photos = join(dir, "photos");
    mkdirSync(photos);
    writeFileSync(join(photos, "a.jpg"), "x");
    expect(await stand.run(["import", photos])).toEqual({ code: 1, stdout: "", stderr: `error: ${photos} is not a Shore backup directory\n` });
    expect(stand.uploads).toHaveLength(2);
  });

  test("an upload the daemon answers without naming a transfer is refused", async () => {
    const archive = join(home(), "ada.shore.tar");
    writeFileSync(archive, ARCHIVE);
    for (const upload of [new Response("not json"), Response.json({ bytes: ARCHIVE.length })]) {
      const stand = answering(() => IMPORTED, { upload });
      expect(await stand.run(["import", archive])).toEqual({ code: 1, stdout: "", stderr: "error: invalid upload response from daemon\n" });
      expect(sent(stand)).toEqual([]);
    }
  });

  test("a backup whose download is damaged is refused before the folder changes", async () => {
    const stand = transferring(ARCHIVE, ARCHIVE.length);
    const folder = join(home(), "backup");
    expect(await stand.run(["export", "--all", "--output", folder])).toEqual({ code: 1, stdout: "", stderr: "error: corrupt tar header\n" });
    expect(sent(stand)).toEqual([["export_backup", {}]]);
    expect(stand.opened).toEqual(["transfer t-down"]);
    expect(readdirSync(folder)).toEqual([]);
  });

  test("a backup downloads everything once, then only what changed, and the folder imports whole", async () => {
    const dir = home();
    const folder = join(dir, "backup");
    const first = firstBackup();
    expect(await first.run(["export", "--all", "--output", folder])).toEqual({
      code: 0, stderr: "",
      stdout: `Backed up ada and global configuration to ${folder}\n`
        + "Full backup downloaded (5.0 KB); subsequent exports to this directory are incremental\n"
        + "Provider API keys and .env were excluded; pass --include-secrets to include them in plaintext\n",
    });
    expect(sent(first)).toEqual([["export_backup", {}]]);
    expect(first.uploads).toEqual([]);
    expect(readFileSync(join(folder, "workspace/ada/notes.md"), "utf8")).toBe("one\n");

    const later = laterBackup();
    expect(await later.run(["export", "--all", "--output", folder])).toEqual({
      code: 0, stderr: "",
      stdout: `Backed up ada and global configuration to ${folder}\nIncremental update: 1/2 files and 0/1 database blocks (3.0 KB downloaded)\n`,
    });
    expect(sent(later)).toEqual([["export_backup", { base: "t-up" }]]);
    expect(JSON.parse(Buffer.from(later.uploads[0] ?? []).toString())).toEqual(listed(FIRST_FILES, false));
    expect(readFileSync(join(folder, "workspace/ada/notes.md"), "utf8")).toBe("two, longer\n");

    expect(await later.run(["import", folder])).toEqual({ code: 0, stderr: "", stdout: "Imported character ada\n" });
    expect(sent(later)[1]).toEqual(["import_archive", { transfer: "t-up" }]);
    expect(names(later.uploads[1] ?? new Uint8Array(), home())).toEqual(["data/shore.db", "manifest.json", "workspace/ada/SOUL.md", "workspace/ada/notes.md"]);
    expect(readdirSync(dir)).toEqual(["backup"]);

    const json = await later.run(["export", "--all", "--full", "--include-secrets", "--json", "-o", folder]);
    expect(JSON.parse(json.stdout)).toEqual({ characters: ["ada"], archive: folder, bytes: laterDelta().length, files: 2, files_sent: 1, blocks: 1, blocks_sent: 0 });
    expect(sent(later)[2]).toEqual(["export_backup", { include_secrets: true }]);
    expect(later.uploads).toHaveLength(2);
  });

  test("a backup with no folder named goes into shore-backup, made where the command is run", async () => {
    const dir = realpathSync(home());
    const back = process.cwd();
    process.chdir(dir);
    try {
      expect(await firstBackup().run(["export", "--all"])).toMatchObject({ code: 0, stdout: expect.stringContaining(`Backed up ada and global configuration to ${join(dir, "shore-backup")}\n`) as string });
    } finally {
      process.chdir(back);
    }
    expect(readdirSync(dir)).toEqual(["shore-backup"]);
    expect(readFileSync(join(dir, "shore-backup", "workspace/ada/notes.md"), "utf8")).toBe("one\n");
  });

  test("on a terminal a transfer says what it is doing and how far it has got", async () => {
    const stand = transferring(ARCHIVE, ARCHIVE.length);
    const dir = home();
    const down = await stand.run(["export", "ada", "--output", join(dir, "ada.shore.tar")], { errTerminal: true });
    expect(down.stderr).toBe("Preparing export for ada...\n\r\u001B[2KDownloading 21 B of 21 B (100%)\n");
    const archive = join(dir, "up.tar");
    writeFileSync(archive, ARCHIVE);
    const up = await stand.run(["import", archive], { errTerminal: true });
    expect(up).toEqual({ code: 0, stderr: "\r\u001B[2KUploading 21 B of 21 B (100%)\n", stdout: "Imported character ada\nSkipped (already exists): bo\n" });

    const folder = join(dir, "backup");
    const fresh = await firstBackup().run(["export", "--all", "-o", folder], { errTerminal: true });
    expect(fresh.stderr).toBe(`Checking backup directory ${folder}...\nCreating full backup...\n\r\u001B[2KDownloading 5.0 KB of 5.0 KB (100%)\nApplying backup update...\n`);
    const again = await laterBackup().run(["export", "--all", "-o", folder], { errTerminal: true });
    expect(again.stderr).toBe(`Checking backup directory ${folder}...\n\r\u001B[2KUploading local manifest 442 B of 442 B (100%)\nCreating incremental backup...\n\r\u001B[2KDownloading 3.0 KB of 3.0 KB (100%)\nApplying backup update...\n`);
    const restored = await stand.run(["import", folder], { errTerminal: true });
    expect(restored.stderr).toBe("Packing backup archive...\n\r\u001B[2KUploading 5.0 KB of 5.0 KB (100%)\n");
  });

  test("export takes a character or --all, not both, and --full and --include-secrets need --all", async () => {
    const stand = transferring(ARCHIVE, ARCHIVE.length);
    const dir = home();
    const refused = async (argv: readonly string[]): Promise<[number, string]> => {
      const ran = await stand.run(argv);
      return [ran.code, ran.stderr.split("\n\n")[0] ?? ""];
    };
    const out = ["--output", join(dir, "out")];
    expect(await refused(["export", "ada", "--all", ...out])).toEqual([2, "error: the argument '--all' cannot be used with '[CHARACTER]'"]);
    expect(await refused(["export", "ada", "--full", ...out])).toEqual([2, "error: the following required arguments were not provided:\n  --all"]);
    expect(await refused(["export", "ada", "--include-secrets", ...out])).toEqual([2, "error: the following required arguments were not provided:\n  --all"]);
    expect(await refused(["import"])).toEqual([2, "error: the following required arguments were not provided:\n  <FILE>"]);
    expect(sent(stand)).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("an import names what arrived, what was left alone and what the backup lacked", () => {
    expect(importText({ characters: ["ada", "bo"], skipped: [], restored: ["config/shore.toml"], kept: ["config/prompts.toml"], secrets_left_out: true }, "b")).toBe(
      "Imported character ada\nImported character bo\nRestored:\n  config/shore.toml\nKept existing daemon files:\n  config/prompts.toml\n"
        + "Provider API keys and .env were excluded from this backup; add keys with `shore provider auth add <provider>`\n",
    );
    expect(importText({ characters: [], skipped: ["ada", "bo"], restored: [], kept: [] }, "ada.tar")).toBe("Skipped (already exists): ada, bo\nNothing to import: all items in ada.tar already exist\n");
    expect(importText({ characters: [], skipped: [], restored: ["config/shore.toml"], kept: [] }, "b")).toBe("Restored:\n  config/shore.toml\n");
  });

  test("an upload's progress counts every byte as it goes", async () => {
    const shown = captured({}, { errTerminal: true });
    const received: number[] = [];
    const connection = {
      upload: async (body: ReadableStream<Uint8Array>): Promise<string> => {
        for await (const chunk of body) received.push(chunk.length);
        return "t-up";
      },
    } as unknown as Connection;
    const source = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    expect(await uploaded(connection, shown, source, 10, "Sending")).toBe("t-up");
    expect(received).toEqual([5, 5]);
    expect(shown.stderr).toBe("\r\u001B[2KSending 5 B of 10 B (50%)\r\u001B[2KSending 10 B of 10 B (100%)\n");
  });

  test("a backup's summary says how much it downloaded", () => {
    const data = { characters: [], archive: "", bytes: 1_048_576, transfer: "", files: 3, files_sent: 1, blocks: 9, blocks_sent: 2 };
    expect(backupSummary(data, true)).toBe("Incremental update: 1/3 files and 2/9 database blocks (1.0 MB downloaded)");
    expect(backupSummary({ ...data, bytes: 1_536 }, false)).toBe("Full backup downloaded (1.5 KB); subsequent exports to this directory are incremental");
  });
});
