import { readFile } from "./support/stored_files.ts";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { access, lstat, mkdir, mkdtemp, readdir, readlink, rename, rm, stat, utimes, writeFile, symlink } from "node:fs/promises";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { create, entries as readTar, extract, Header } from "tar";

import { deleteCharacter, exportBackup, exportCharacter, importArchive, importCharacter, type ArchiveContext } from "../src/commands/archive.ts";
import { ArchiveSpool } from "../src/commands/archive_spool.ts";
import { CommandError } from "../src/commands/errors.ts";
import { characterCacheDir, type ShoreDirs } from "../src/config/dirs.ts";
import { DEFAULT_CONFIG_TOML } from "../src/config/loader.ts";
import { HistoryStore } from "../src/engine/history_store.ts";
import type { Message } from "../src/engine/types.ts";
import { Ledger } from "../src/ledger/store.ts";
import { freezeDatabase } from "../src/storage/frozen_database.ts";
import { imageBlobDir } from "../src/storage/image_blobs.ts";
import { attachmentCacheDir } from "../src/storage/image_cache.ts";
import type { CharacterRunOptions } from "../src/tools/character_workspace.ts";
import type { OpArgs, OpResult, WorkspaceOp } from "../src/tools/workspace_ops.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf } from "./support/outcome.ts";
import { StandInWorkspace } from "./support/stand_in_workspace.ts";
import { writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";
import { DEVICES_FILE } from "../src/web/devices.ts";
import { PASSWORD_FILE } from "../src/web/password.ts";

describe("character archives", () => {
  test("browser archive snapshots and extraction remain inside the owned transfer directory", async () => {
    const source = await root("owned-staging"); await seedCharacter(source, "ada", "archive history");
    const temporaryDirectory = join(source.runtime, "owned-transfer"); await mkdir(temporaryDirectory);
    const limits = { bytes: 1024 * 1024, entries: 100, temporaryDirectory };
    const output = join(temporaryDirectory, "archive.tar");
    let snapshot = false;
    await exportCharacter({ ...context(source, new Set(["ada"])), limits, withSnapshot: async (run) => {
      const result = await run();
      const directory = (await readdir(temporaryDirectory)).find((name) => name.startsWith("shore-export-"));
      expect(directory).toBeDefined();
      expect(await access(join(temporaryDirectory, directory ?? "", "shore.db")).then(() => true, () => false)).toBe(true);
      snapshot = true; return result;
    } }, { character: "ada", output });
    expect(snapshot).toBe(true); expect(await readdir(temporaryDirectory)).toEqual(["archive.tar"]);
    const target = await root("owned-extraction");
    let extracted = false;
    await importCharacter({ ...context(target, new Set()), limits, withSnapshot: async (run) => {
      const directory = (await readdir(temporaryDirectory)).find((name) => name.startsWith("shore-import-"));
      expect(directory).toBeDefined();
      expect(await access(join(temporaryDirectory, directory ?? "", "shore.db")).then(() => true, () => false)).toBe(true);
      extracted = true; return await run();
    } }, { archive: output });
    expect(extracted).toBe(true); expect(await readdir(temporaryDirectory)).toEqual(["archive.tar"]);
  });

  test.each(["../outside", "workspace/../../outside", "unexpected/file", "/absolute/path"])("unsafe archive path %s rejects asynchronously without installing a character", async (path) => {
    const target = await root("unsafe-path");
    const output = join(target.runtime, "unsafe.tar.gz");
    const block = Buffer.alloc(512);
    new Header({ path, size: 1, mode: 0o600, type: "File" }).encode(block);
    await writeFile(output, Bun.gzipSync(Buffer.concat([block, Buffer.from("x"), Buffer.alloc(511 + 1024)])));
    expect(await outcomeOf(importCharacter(context(target, new Set()), { archive: output }))).toThrow("invalid path");
    expect(existsSync(join(target.workspace as string, "outside"))).toBe(false);
  });

  test("a link in an archive can't copy a file from outside the import into the workspace", async () => {
    const source = await root("link-source");
    await seedCharacter(source, "ada", "x");
    const exported = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output: exported });
    const unpacked = await mkdtemp(join(source.runtime, "unpacked-"));
    await extract({ file: exported, cwd: unpacked });
    const secret = join(tmpdir(), `outside-secret-${String(process.pid)}`);
    await writeFile(secret, "secret");
    const blocks: Buffer[] = [];
    for (const path of (await readdir(unpacked, { recursive: true })).sort()) {
      const full = join(unpacked, path);
      const header = Buffer.alloc(512);
      if ((await stat(full)).isDirectory()) {
        new Header({ path: `${path}/`, size: 0, mode: 0o700, type: "Directory" }).encode(header);
        blocks.push(header);
        continue;
      }
      const data = Buffer.from(await Bun.file(full).arrayBuffer());
      new Header({ path, size: data.length, mode: 0o600, type: "File" }).encode(header);
      blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    const link = Buffer.alloc(512);
    new Header({ path: "workspace/stolen.txt", type: "Link", linkpath: `../${String(secret.split("/").at(-1))}`, size: 0, mode: 0o600 }).encode(link);
    const output = join(source.runtime, "linked.tar");
    await writeFile(output, Buffer.concat([...blocks, link, Buffer.alloc(1024)]));
    const target = await root("link-target");
    expect(await outcomeOf(importCharacter(context(target, new Set()), { archive: output }))).toThrow("TAR_ENTRY_ERROR: linkpath contains '..'");
    expect(existsSync(join(target.workspace as string, "ada", "stolen.txt"))).toBe(false);
  });

  test.each(["../evil", "a/b", ""])("an archive naming its character %j is refused", async (character) => {
    const target = await root("bad-name");
    const output = join(target.runtime, "bad-name.tar.gz");
    const manifest = Buffer.from(JSON.stringify({ format: "shore-character", version: 2, character, source_data: "/data" }));
    const header = Buffer.alloc(512);
    new Header({ path: "manifest.json", size: manifest.length, mode: 0o600, type: "File" }).encode(header);
    const padding = Buffer.alloc((512 - (manifest.length % 512)) % 512);
    await writeFile(output, Bun.gzipSync(Buffer.concat([header, manifest, padding, Buffer.alloc(1024)])));
    expect(await outcomeOf(importCharacter(context(target, new Set()), { archive: output }))).toThrow("invalid character name");
    expect(await readdir(join(target.config, "characters")).catch(() => [])).toEqual([]);
  });

  test.each([
    { bytes: 8, entries: 100, message: "Character exceeds the maximum size for browser export" },
    { bytes: 1024 * 1024, entries: 1, message: "Character exceeds the maximum size for browser export" },
    { bytes: 4096, entries: 100, message: "The character's database is too big" },
  ])("browser export budget $bytes bytes/$entries entries rejects before publishing an archive", async (limits) => {
    const source = await root("limited-export"); await seedCharacter(source, "ada", "preserve source");
    const output = join(source.runtime, "limited.tar");
    expect(await outcomeOf(exportCharacter({ ...context(source, new Set(["ada"])), limits }, { character: "ada", output }))).toThrow(limits.message);
    expect(await outcomeOf(access(output))).toThrow();
    expect(await readFile(join(source.workspace as string, "ada", "SOUL.md"), "utf8")).toBe("You are ada.\n");
  });

  test.each([
    { bytes: 128, entries: 100, message: "Archive exceeds the maximum size for browser import" },
    { bytes: 1024 * 1024, entries: 1, message: "maximum file count" },
  ])("browser import budget $bytes bytes/$entries entries rejects before installing data", async (limits) => {
    const source = await root("limited-source"); await seedCharacter(source, "ada", "archive history");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const target = await root("limited-target"); await seedCharacter(target, "bea", "preserve other character");
    expect(await outcomeOf(importCharacter({ ...context(target, new Set(["bea"])), limits }, { archive: output }))).toThrow(limits.message);
    expect(await outcomeOf(access(join(target.workspace as string, "ada")))).toThrow();
    const history = HistoryStore.open(join(target.data, "shore.db"));
    try { expect(history.archiveKeys("ada")).toEqual([]); expect(history.readSegment("bea", 0)[0]?.content).toBe("preserve other character"); }
    finally { history.close(); }
  });

  test("browser transfers reject links while native archives preserve their existing link support", async () => {
    const source = await root("link-source"); await seedCharacter(source, "ada", "archive history");
    await symlink("SOUL.md", join(source.workspace as string, "ada", "linked.md"));
    const output = join(source.runtime, "ada.tar");
    const limits = { bytes: 1024 * 1024, entries: 100 };
    expect(await outcomeOf(exportCharacter({ ...context(source, new Set(["ada"])), limits }, { character: "ada", output }))).toThrow("only support regular files and directories");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const target = await root("link-target");
    expect(await outcomeOf(importCharacter({ ...context(target, new Set()), limits }, { archive: output }))).toThrow("unsupported entry types");
    expect(await outcomeOf(access(join(target.workspace as string, "ada")))).toThrow();
  });

  test("a plain tar export restores one character without carrying another", async () => {
    const source = await root("source");
    await seedCharacter(source, "ada", "hello from ada");
    await seedCharacter(source, "bea", "hello from bea");
    const sourceHistory = HistoryStore.open(join(source.data, "shore.db"));
    for (const key of ["ada/side", "ada/retired", "adam/side", "bea/side"]) {
      sourceHistory.putSegment(key, 0, {
        file: "history.db", compacted_at: "2026-09-05T00:00:00Z",
      }, [userMessage(key, `archived ${key}`)]);
    }
    sourceHistory.close();
    const output = join(source.runtime, "ada.shore.tar");
    const exported = await exportCharacter(context(source, new Set(["ada", "bea"])), {
      character: "ada",
      output,
    }) as Record<string, unknown>;
    expect(exported["bytes"]).toBeGreaterThan(0);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const first = await readFile(output);
    expect(first.subarray(257, 262).toString()).toBe("ustar");
    expect(await outcomeOf(exportCharacter(context(source, new Set(["ada", "bea"])), { character: "ada", output })))
      .toThrow("Refusing to overwrite an existing file");
    expect(await readFile(output)).toEqual(first);
    expect(await outcomeOf(exportCharacter(context(source, new Set(["ada", "bea"])), { character: "cy", output: join(source.runtime, "cy.tar") })))
      .toThrow("Character not found");

    const target = await root("target");
    let refreshed = false;
    const imported = await importCharacter(
      context(target, new Set(), () => {
        refreshed = true;
      }),
      { archive: output },
    ) as Record<string, unknown>;

    expect(imported["character"]).toBe("ada");
    expect(refreshed).toBe(true);
    expect(await readFile(join(target.workspace as string, "ada", "SOUL.md"), "utf8"))
      .toBe("You are ada.\n");
    expect(await readFile(join(target.data, "ada", "threads", "main", "active.jsonl"), "utf8"))
      .toContain("hello from ada");
    const history = new Database(join(target.data, "shore.db"), { readonly: true });
    expect(history.query("SELECT DISTINCT character FROM history_messages ORDER BY character").values()).toEqual([
      ["ada"], ["ada/retired"], ["ada/side"],
    ]);
    expect(history.query("SELECT character FROM history_segments WHERE character != 'ada' ORDER BY character").values())
      .toEqual([["ada/retired"], ["ada/side"]]);
    history.close();
  });

  test("import refuses an existing character before changing it", async () => {
    const source = await root("existing-source");
    await seedCharacter(source, "ada", "archive value");
    const output = join(source.runtime, "ada.shore.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await root("existing-target");
    await seedCharacter(target, "ada", "keep me");
    expect(await outcomeOf(importCharacter(context(target, new Set(["ada"])), { archive: output })))
      .toThrow("Refusing to overwrite");
    expect(await readFile(join(target.data, "ada", "threads", "main", "active.jsonl"), "utf8")).toContain("keep me");
  });
  test("import refuses to land on anything a character left behind, even one no longer listed", async () => {
    const source = await root("leftover-source");
    await seedCharacter(source, "ada", "archive value");
    const output = join(source.runtime, "ada.shore.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    for (const leftover of ["workspace", "data", "config"] as const) {
      const target = await root(`leftover-${leftover}`);
      const path = leftover === "workspace" ? join(target.workspace as string, "ada")
        : leftover === "data" ? join(target.data, "ada") : join(target.config, "characters", "ada");
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "notes.md"), "keep me\n");
      expect(await outcomeOf(importCharacter(context(target, new Set()), { archive: output }))).toThrow("Refusing to overwrite");
      expect(await readFile(join(path, "notes.md"), "utf8")).toBe("keep me\n");
    }
  });

  test("a later import failure removes all imported thread rows and preserves other characters", async () => {
    const source = await root("rollback-source");
    await seedCharacter(source, "ada", "main");
    const store = HistoryStore.open(join(source.data, "shore.db"));
    store.putSegment("ada/retired", 0, {
      file: "history.db", compacted_at: "2026-09-05T00:00:00Z",
    }, [userMessage("ada", "retired")]);
    store.close();
    const output = join(source.runtime, "ada.shore.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const target = await root("rollback-target");
    await seedCharacter(target, "adam", "preserved");
    expect(await outcomeOf(importCharacter(context(target, new Set(["adam"]), () => { throw new Error("refresh failed"); }), { archive: output })))
      .toThrow("refresh failed");
    for (const path of [join(target.config, "characters", "ada"), join(target.workspace as string, "ada"), join(target.data, "ada")]) {
      expect(existsSync(path)).toBe(false);
    }
    const restored = HistoryStore.open(join(target.data, "shore.db"));
    expect(restored.archiveKeys("ada")).toEqual([]);
    expect(restored.readSegment("adam", 0)[0]?.content).toBe("preserved");
    restored.close();
  });

  test("an import that breaks off while any of its folders is copied, as on a full disk, leaves nothing behind, so the next one goes through", async () => {
    const source = await root("cut-short-source");
    await seedCharacter(source, "ada", "main");
    const output = join(source.runtime, "ada.shore.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const copy = fsPromises.cp;
    for (const folder of ["config", "workspace", "data", "media"]) {
      const target = await root(`cut-short-${folder}`);
      const copying = spyOn(fsPromises, "cp").mockImplementation(async (from, to, options) => {
        await copy(from, to, options);
        if (basename(String(from)) === folder) throw new Error("ENOSPC: no space left on device");
      });
      try {
        expect(await outcomeOf(importCharacter(context(target, new Set()), { archive: output })), folder).toThrow("ENOSPC");
      } finally {
        copying.mockRestore();
      }
      const places = [join(target.config, "characters", "ada"), join(target.workspace as string, "ada"), join(target.data, "ada"), join(target.data, "media", "ada")];
      expect(places.filter((path) => existsSync(path)), folder).toEqual([]);
      await importCharacter(context(target, new Set()), { archive: output });
      expect(await readFile(join(target.workspace as string, "ada", "SOUL.md"), "utf8"), folder).toBe("You are ada.\n");
    }
  });

  test("a restore that breaks off in the middle of a file leaves no half of it, and one that is tried again brings it back", async () => {
    const target = await root("half-file");
    const bytes = await legacyBackup(target, [], { "config/notes.txt": "all of the notes\n" });
    const receiving = spooling(target, new Set(), "desktop");
    for (const written of ["all of", undefined]) {
      const copying = spyOn(fsPromises, "cp").mockImplementation(async (_from, to) => {
        if (written !== undefined) await writeFile(String(to), written);
        throw new Error("ENOSPC: no space left on device");
      });
      try {
        expect(await outcomeOf(importArchive(receiving, { transfer: await uploaded(receiving, bytes) }))).toThrow("ENOSPC");
      } finally {
        copying.mockRestore();
      }
      expect(await readdir(target.config)).toEqual([]);
    }
    expect((await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).restored).toEqual(["config/notes.txt"]);
    expect(await readFile(join(target.config, "notes.txt"), "utf8")).toBe("all of the notes\n");
  });

  test("a backup's config takes the place of the one a new installation starts with, but not of one that was changed", async () => {
    const own = "[wakes]\nenabled = true\n";
    const restoring = async (there: string, backedUp: string) => {
      const target = await root("starter-config");
      await writeFile(join(target.config, "config.toml"), there);
      const receiving = spooling(target, new Set(), "desktop");
      const { restored, kept } = await importArchive(receiving, { transfer: await uploaded(receiving, await legacyBackup(target, [], { "config/config.toml": backedUp, "config/conf.d/config.toml": backedUp })) });
      return [restored, kept, await readFile(join(target.config, "config.toml"), "utf8"), (await readdir(target.config)).toSorted()];
    };
    const there = ["conf.d", "config.toml"];
    expect(await restoring(DEFAULT_CONFIG_TOML, own)).toEqual([["config/conf.d/config.toml", "config/config.toml"], [], own, there]);
    expect(await restoring(`${DEFAULT_CONFIG_TOML}\n`, own)).toEqual([["config/conf.d/config.toml"], ["config/config.toml"], `${DEFAULT_CONFIG_TOML}\n`, there]);
    expect(await restoring(DEFAULT_CONFIG_TOML, DEFAULT_CONFIG_TOML)).toEqual([["config/conf.d/config.toml"], ["config/config.toml"], DEFAULT_CONFIG_TOML, there]);
  });

  test("a download spooled for one device is that device's alone, goes once, and lands through another's upload", async () => {
    const source = await root("spooled-source"); await seedCharacter(source, "ada", "spooled history");
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const exported = await exportCharacter(sending, { character: "ada" });
    if (exported.transfer === undefined) throw new Error("A spooled export names its transfer");
    expect(() => sending.spool?.send("phone", exported.transfer ?? "")).toThrow("No download transfer");
    const bytes = await download(sending, exported.transfer);
    expect(bytes.length).toBe(exported.bytes);
    expect(bytes.length).toBeGreaterThan(4096);
    expect(() => sending.spool?.send("laptop", exported.transfer ?? "")).toThrow("No download transfer");

    const target = await root("spooled-target");
    const receiving = spooling(target, new Set(), "desktop");
    expect(await importArchive(receiving, { transfer: await uploaded(receiving, bytes) }))
      .toEqual({ characters: ["ada"], skipped: [], restored: [], kept: [] });
    expect(await readFile(join(target.workspace as string, "ada", "SOUL.md"), "utf8")).toBe("You are ada.\n");
    expect(await readdir(join(target.cache, "archive-transfers"))).toEqual([]);
  });

  test("a backup restores every missing character and global file as it was written, and leaves what exists alone", async () => {
    const source = await root("backup-source");
    await seedCharacter(source, "ada", "ada history"); await seedCharacter(source, "bea", "bea in the backup");
    await mkdir(join(source.config, "prompts")); await writeFile(join(source.config, "prompts", "style.md"), "be brief\n");
    await writeFile(join(source.config, "config.toml"), "[chat]\nmodel = \"openai:from-backup\"\n");
    await mkdir(join(source.config, "conf.d"));
    await writeFile(join(source.config, "conf.d", "10-own-time.toml"), "[wakes]\nenabled = true\nmax_idle_wakes = 9\n");
    await writeFile(join(source.config, "conf.d", "notes.txt"), "wakes on for the winter\n");
    await mkdir(join(source.data, "preferences")); await writeFile(join(source.data, "preferences", "models.toml"), "favorites = []\n");
    const pixel = join(attachmentCacheDir(source.cache, "ada"), "pixel.png");
    await mkdir(dirname(pixel), { recursive: true }); await writeFile(pixel, "png bytes");
    writeConversation(asConversation(join(source.data, "ada", "threads", "main", "active.jsonl")), `${JSON.stringify({ ...userMessage("ada", "a pixel"), images: [{ path: pixel }] })}\n`);
    const sending = spooling(source, new Set(["ada", "bea"]), "laptop");
    const backup = await exportBackup(sending);
    expect(backup.characters).toEqual(["ada", "bea"]);

    const target = await root("backup-target"); await seedCharacter(target, "bea", "bea already here");
    await writeFile(join(target.config, "config.toml"), "[chat]\nmodel = \"openai:kept\"\n");
    const receiving = spooling(target, new Set(["bea"]), "desktop");
    expect(await importArchive(receiving, { transfer: await uploaded(receiving, await download(sending, backup.transfer)) })).toEqual({
      characters: ["ada"], skipped: ["bea"], restored: ["config/conf.d/10-own-time.toml", "config/conf.d/notes.txt", "config/prompts/style.md", "data/preferences/models.toml"], kept: ["config/config.toml"],
    });
    expect(await readFile(join(target.config, "conf.d", "10-own-time.toml"), "utf8")).toBe("[wakes]\nenabled = true\nmax_idle_wakes = 9\n");
    expect(await readFile(join(target.config, "conf.d", "notes.txt"), "utf8")).toBe("wakes on for the winter\n");
    expect(await readFile(join(target.config, "config.toml"), "utf8")).toContain("openai:kept");
    expect(await readFile(join(target.config, "prompts", "style.md"), "utf8")).toBe("be brief\n");
    expect(await readFile(join(target.config, "characters", "ada", "config.toml"), "utf8")).toContain("openai:gpt-test");
    expect(await readFile(join(target.data, "bea", "threads", "main", "active.jsonl"), "utf8")).toContain("bea already here");
    const moved = join(attachmentCacheDir(target.cache, "ada"), "pixel.png");
    const shown = JSON.parse(await readFile(join(target.data, "ada", "threads", "main", "active.jsonl"), "utf8")) as Message;
    expect([shown.content, shown.images, await readFile(moved, "utf8")]).toEqual(["a pixel", [{ path: moved }], "png bytes"]);
    const history = HistoryStore.open(join(target.data, "shore.db"));
    try { expect(history.readSegment("ada", 0)[0]?.content).toBe("ada history"); expect(history.readSegment("bea", 0)[0]?.content).toBe("bea already here"); }
    finally { history.close(); }
  });

  test("a backup leaves out the config's .env unless asked, says so also when it holds the only keys, and never has the command line's sign-in", async () => {
    const source = await root("env-source"); await seedCharacter(source, "ada", "ada history");
    await writeFile(join(source.config, "notes.txt"), "kept\n");
    await writeFile(join(source.config, ".env"), "OPENAI_API_KEY=sk-envvalue1234\n", { mode: 0o600 });
    await writeFile(join(source.config, "sign-ins.toml"), "\"http://localhost:8080\" = \"signintoken1234\"\n", { mode: 0o600 });
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const plain = await exportBackup(sending);
    const plainTar = await tarEntries(await download(sending, plain.transfer));
    expect([...plainTar.values()].filter((bytes) => /sk-envvalue1234|signintoken1234/.test(bytes.toString()))).toEqual([]);
    expect([plainTar.has("config/notes.txt"), plain.secrets_left_out]).toEqual([true, true]);

    const withKeys = await exportBackup(sending, { include_secrets: true });
    const target = await root("env-included");
    const receiving = spooling(target, new Set(), "desktop");
    const taken = Object.fromEntries(await tarEntries(await download(sending, withKeys.transfer)));
    expect(Object.keys(taken).filter((path) => path.startsWith("config/")).sort()).toEqual(["config/.env", "config/characters/ada/config.toml", "config/notes.txt"]);
    const older = await packed(source, { ...taken, "config/sign-ins.toml": "\"http://localhost:8080\" = \"signintoken1234\"\n" });
    const imported = await importArchive(receiving, { transfer: await uploaded(receiving, await readFile(older)) });
    expect([withKeys.secrets_left_out, imported.secrets_left_out]).toEqual([undefined, undefined]);
    expect(await readFile(join(target.config, ".env"), "utf8")).toBe("OPENAI_API_KEY=sk-envvalue1234\n");
    expect(existsSync(join(target.config, "sign-ins.toml"))).toBe(false);
  });

  test("a backup's password and signed-in devices aren't brought back, whether or not there are some here already", async () => {
    const source = await root("access-source"); await seedCharacter(source, "ada", "ada history");
    const signIns = [PASSWORD_FILE, DEVICES_FILE];
    for (const name of signIns) await writeFile(join(source.data, name), `${name} of the backup`);
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const bytes = await download(sending, (await exportBackup(sending, { include_secrets: true })).transfer);
    const restoredOnto = async (target: ShoreDirs): Promise<(string | undefined)[]> => {
      const receiving = spooling(target, new Set(), "desktop");
      expect(await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).toEqual({ characters: ["ada"], skipped: [], restored: [], kept: [] });
      return await Promise.all(signIns.map(async (name) => existsSync(join(target.data, name)) ? await readFile(join(target.data, name), "utf8") : undefined));
    };
    const used = await root("access-used");
    for (const name of signIns) await writeFile(join(used.data, name), `${name} of this Shore`);
    expect(await restoredOnto(used)).toEqual(["password of this Shore", "devices.json of this Shore"]);
    expect(await restoredOnto(await root("access-fresh"))).toEqual([undefined, undefined]);
  });

  test("a backup leaves stored provider keys out unless asked, and importing it says so", async () => {
    const source = await root("secrets-source"); await seedCharacter(source, "ada", "ada history");
    await writeFile(join(source.data, "provider_secrets.json"), JSON.stringify({ version: 1, providers: { openrouter: { work: "sk-or-v1-secretvalue1234" } } }), { mode: 0o600 });
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const plain = await exportBackup(sending);
    const plainTar = await tarEntries(await download(sending, plain.transfer));
    expect(plainTar.has("data/provider_secrets.json")).toBe(false);
    expect([...plainTar.values()].some((bytes) => bytes.toString().includes("sk-or-v1-secretvalue1234"))).toBe(false);
    expect(plain.secrets_left_out).toBe(true);

    const target = await root("secrets-target");
    const receiving = spooling(target, new Set(), "desktop");
    expect(await importArchive(receiving, { transfer: await uploaded(receiving, plainTar.size === 0 ? Buffer.alloc(0) : await download(sending, (await exportBackup(sending)).transfer)) }))
      .toMatchObject({ characters: ["ada"], secrets_left_out: true });
    expect(existsSync(join(target.data, "provider_secrets.json"))).toBe(false);

    const withKeys = await exportBackup(sending, { include_secrets: true });
    expect(withKeys.secrets_left_out).toBeUndefined();
    const other = await root("secrets-included");
    const restoring = spooling(other, new Set(), "phone");
    const imported = await importArchive(restoring, { transfer: await uploaded(restoring, await download(sending, withKeys.transfer)) });
    expect(imported.restored).toContain("data/provider_secrets.json");
    expect(imported.secrets_left_out).toBeUndefined();
    expect((await stat(join(other.data, "provider_secrets.json"))).mode & 0o777).toBe(0o600);
  });

  test("a backup against the previous one's manifest sends only what changed and rebuilds the same database", async () => {
    const source = await root("incremental"); await seedCharacter(source, "ada", "first segment");
    await writeFile(join(source.workspace as string, "ada", "notes.md"), "one\n");
    const padding = new Database(join(source.data, "shore.db"));
    padding.run("CREATE TABLE padding (data BLOB)");
    for (let i = 0; i < 48; i++) padding.query("INSERT INTO padding VALUES (?1)").run(crypto.getRandomValues(new Uint8Array(65536)));
    padding.close();
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const full = await tarEntries(await download(sending, (await exportBackup(sending)).transfer));
    for (const path of ["workspace/ada/SOUL.md", "workspace/ada/notes.md", "data/shore.db", "manifest.json"]) expect(full.has(path)).toBe(true);

    await writeFile(join(source.workspace as string, "ada", "notes.md"), "two\n");
    const history = HistoryStore.open(join(source.data, "shore.db"));
    history.putSegment("ada", 1, { file: "segment-1.jsonl", compacted_at: "2026-09-02T00:00:00Z" }, [userMessage("ada", "second segment")]);
    history.close();
    const second = await exportBackup(sending, { base: await uploaded(sending, full.get("manifest.json") ?? Buffer.alloc(0)) });
    const delta = await tarEntries(await download(sending, second.transfer));
    expect([...delta.keys()].filter((path) => !path.startsWith("shore.db.blocks/"))).toEqual(["workspace/ada/notes.md", "manifest.json"]);
    expect(delta.get("workspace/ada/notes.md")?.toString()).toBe("two\n");
    expect(second.files_sent).toBe(1);
    expect(second.blocks_sent).toBeGreaterThan(0);
    expect(second.blocks_sent).toBeLessThan(second.blocks);

    const manifest = JSON.parse((delta.get("manifest.json") ?? "").toString()) as { database: { bytes: number; block_bytes: number } };
    const blocks: Buffer[] = [];
    const whole = full.get("data/shore.db") ?? Buffer.alloc(0);
    for (let offset = 0; offset < manifest.database.bytes; offset += manifest.database.block_bytes) {
      blocks.push(delta.get(`shore.db.blocks/${String(offset)}`) ?? whole.subarray(offset, offset + manifest.database.block_bytes));
    }
    const rebuilt = join(source.runtime, "rebuilt.db");
    await writeFile(rebuilt, Buffer.concat(blocks).subarray(0, manifest.database.bytes));
    const restored = HistoryStore.open(rebuilt);
    try { expect(restored.readSegment("ada", 1)[0]?.content).toBe("second segment"); }
    finally { restored.close(); }
  });

  test("a database snapshot holds still while another connection keeps writing and checkpointing", async () => {
    const dirs = await root("frozen");
    const path = join(dirs.data, "frozen.db");
    const writer = new Database(path);
    writer.run("PRAGMA journal_mode = WAL; CREATE TABLE rows (data BLOB)");
    const insert = writer.query("INSERT INTO rows VALUES (?1)");
    for (let i = 0; i < 200; i++) insert.run(crypto.getRandomValues(new Uint8Array(4096)));
    const frozen = await freezeDatabase(path);
    try {
      for (let i = 0; i < 200; i++) {
        insert.run(crypto.getRandomValues(new Uint8Array(4096)));
        if (i % 20 === 0) writer.run("PRAGMA wal_checkpoint(TRUNCATE)");
      }
      const blocks: Buffer[] = [];
      for await (const block of frozen.blocks(65536)) blocks.push(Buffer.from(block));
      const copy = join(dirs.runtime, "copy.db");
      await writeFile(copy, Buffer.concat(blocks));
      const snapshot = new Database(copy);
      try {
        expect(snapshot.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
        expect(snapshot.query("SELECT count(*) FROM rows").values()).toEqual([[200]]);
      } finally { snapshot.close(); }
    } finally {
      frozen.release();
      writer.close();
    }
  });

  test("a database snapshot that fails while it is being taken lets go of the database", async () => {
    const dirs = await root("frozen-fails");
    const path = join(dirs.data, "frozen.db");
    const setup = new Database(path);
    setup.run("CREATE TABLE rows (data BLOB)");
    setup.close();
    await symlink(`${path}-wal`, `${path}-wal`);
    expect(await outcomeOf(freezeDatabase(path))).toThrow("ELOOP");
    const writer = new Database(path);
    try {
      writer.run("BEGIN EXCLUSIVE");
      writer.run("INSERT INTO rows VALUES (x'00')");
      writer.run("COMMIT");
      expect(writer.query("SELECT count(*) FROM rows").values()).toEqual([[1]]);
    } finally {
      writer.close();
    }
  });

  test("a gzipped backup holding gzipped character archives still restores, with its data files and its config", async () => {
    const source = await root("gzip-backup-source"); await seedCharacter(source, "ada", "ada from a gzipped backup");
    const stage = join(source.runtime, "backup"); await mkdir(join(stage, "characters"), { recursive: true }); await mkdir(join(stage, "config")); await mkdir(join(stage, "data", "preferences"), { recursive: true });
    const inner = join(source.runtime, "ada.shore.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output: inner });
    await writeFile(join(stage, "characters", "ada.shore.tar.gz"), Bun.gzipSync(await readFile(inner)));
    await writeFile(join(stage, "manifest.json"), JSON.stringify({ format: "shore-backup", version: 1, created_at: "2026-10-20T00:00:00Z", characters: ["ada"] }));
    await writeFile(join(stage, "config", "config.toml"), "[wakes]\nenabled = true\n");
    await writeFile(join(stage, "data", "preferences", "models.toml"), "favorites = []\n");
    const backup = join(source.runtime, "shore-backup.tar.gz");
    await create({ cwd: stage, file: backup, gzip: true, portable: true }, ["manifest.json", "config", "data", "characters"]);
    const target = await root("gzip-backup-target");
    const receiving = spooling(target, new Set(), "desktop");
    expect(await importArchive(receiving, { transfer: await uploaded(receiving, await readFile(backup)) }))
      .toEqual({ characters: ["ada"], skipped: [], restored: ["config/config.toml", "data/preferences/models.toml"], kept: [] });
    expect(await readFile(join(target.config, "config.toml"), "utf8")).toBe("[wakes]\nenabled = true\n");
    expect(await readFile(join(target.data, "preferences", "models.toml"), "utf8")).toBe("favorites = []\n");
    const history = HistoryStore.open(join(target.data, "shore.db"));
    try { expect(history.readSegment("ada", 0)[0]?.content).toBe("ada from a gzipped backup"); }
    finally { history.close(); }
  });

  test("a backup whose archive under one character's name holds another is refused, naming both, and installs neither", async () => {
    const source = await root("misnamed-backup-source"); await seedCharacter(source, "ada", "ada under bea's name");
    const stage = join(source.runtime, "backup"); await mkdir(join(stage, "characters"), { recursive: true });
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output: join(stage, "characters", "bea.shore.tar") });
    await writeFile(join(stage, "manifest.json"), JSON.stringify({ format: "shore-backup", version: 1, created_at: "2026-10-20T00:00:00Z", characters: ["bea"] }));
    const backup = join(source.runtime, "shore-backup.tar");
    await create({ cwd: stage, file: backup, portable: true }, ["manifest.json", "characters"]);
    const target = await root("misnamed-backup-target");
    const receiving = spooling(target, new Set(), "desktop");
    expect(await outcomeOf(importArchive(receiving, { transfer: await uploaded(receiving, await readFile(backup)) }))).toThrow("Backup lists character bea, but archive contains ada");
    expect(await readdir(join(target.config, "characters")).catch(() => [])).toEqual([]);
  });

  test("transfers left alone for their idle time are removed, and one that is used again is not", async () => {
    const dirs = await root("swept"); await seedCharacter(dirs, "ada", "history");
    const spool = new ArchiveSpool(join(dirs.cache, "archive-transfers"), 200);
    const ctx = { ...context(dirs, new Set(["ada"])), spool, owner: "laptop" };
    try {
      setSystemTime(new Date(1_000_000));
      const kept = await spool.receive("laptop", new Blob(["kept"]).stream());
      await exportCharacter(ctx, { character: "ada" });
      const upload = await spool.receive("laptop", new Blob(["partial"]).stream());
      expect(await readdir(join(dirs.cache, "archive-transfers"))).toHaveLength(3);
      setSystemTime(new Date(1_000_200));
      await spool.sweep();
      expect(await readdir(join(dirs.cache, "archive-transfers"))).toHaveLength(3);
      spool.claim("laptop", kept.transfer);
      setSystemTime(new Date(1_000_201));
      await spool.sweep();
      expect(await readdir(join(dirs.cache, "archive-transfers"))).toHaveLength(1);
      expect(await outcomeOf(importArchive(ctx, { transfer: upload.transfer }))).toThrow("No upload transfer");
    } finally { setSystemTime(); }
  });
});

function spooling(dirs: ShoreDirs, characters: Set<string>, owner: string): ArchiveContext {
  return { ...context(dirs, characters), spool: new ArchiveSpool(join(dirs.cache, "archive-transfers")), owner };
}

async function download(ctx: ArchiveContext, transfer: string): Promise<Buffer> {
  const sent = ctx.spool?.send(ctx.owner ?? "", transfer);
  if (sent === undefined) throw new Error("This context has no spool");
  return Buffer.from(await new Response(sent.stream).arrayBuffer());
}

async function tarEntries(bytes: Buffer): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for await (const entry of readTar(bytes)) {
    if (entry.type === "File") files.set(entry.path, Buffer.from(await entry.bytes()));
  }
  return files;
}

async function uploaded(ctx: ArchiveContext, bytes: Buffer): Promise<string> {
  const received = await ctx.spool?.receive(ctx.owner ?? "", new Blob([bytes]).stream());
  if (received === undefined) throw new Error("This context has no spool");
  return received.transfer;
}

async function root(name: string): Promise<ShoreDirs> {
  const base = await mkdtemp(join(tmpdir(), `shore-${name}-`));
  const dirs: ShoreDirs = {
    config: join(base, "config"),
    data: join(base, "data"),
    cache: join(base, "cache"),
    runtime: join(base, "runtime"),
    workspace: join(base, "workspace"),
  };
  await Promise.all(Object.values(dirs).map((path) => mkdir(path as string, { recursive: true })));
  Ledger.create(join(dirs.data, "shore.db")).close();
  return dirs;
}

async function seedCharacter(dirs: ShoreDirs, character: string, text: string): Promise<void> {
  const workspace = join(dirs.workspace as string, character);
  const data = join(dirs.data, character);
  await mkdir(workspace, { recursive: true });
  await mkdir(join(data, "threads", "main"), { recursive: true });
  await mkdir(join(dirs.config, "characters", character), { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), `You are ${character}.\n`);
  await writeFile(join(dirs.config, "characters", character, "config.toml"), '[chat]\nmodel = "openai:gpt-test"\n');
  const message = userMessage(character, text);
  writeConversation(asConversation(join(data, "threads", "main", "active.jsonl")), `${JSON.stringify(message)}\n`);
  const history = HistoryStore.open(join(dirs.data, "shore.db"));
  history.putSegment(
    character,
    0,
    { file: "segment-0.jsonl", compacted_at: "2026-09-01T00:00:00Z" },
    [message],
  );
  history.close();
}

function userMessage(character: string, content: string): Message {
  return {
    msg_id: `m_${character}`,
    role: "user",
    content,
    content_blocks: [{ type: "text", text: content }],
    images: [],
    timestamp: "2026-09-01T00:00:00Z",
  };
}

function context(
  dirs: ShoreDirs,
  characters: Set<string>,
  refresh: () => void = () => {},
): ArchiveContext {
  return {
    dirs,
    characters: () => [...characters],
    hasCharacter: (name) => characters.has(name),
    withSnapshot: async (run) => await run(),
    refreshDiscovery: async () => {
      refresh();
    },
    releaseCharacter: async () => undefined,
  };
}

async function packed(dirs: ShoreDirs, files: Record<string, string | Buffer>): Promise<string> {
  const stage = await mkdtemp(join(dirs.runtime, "stage-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await writeFile(join(stage, path), text);
  }
  const output = join(dirs.runtime, `${String(Object.keys(files).length)}-${String(Date.now())}.tar`);
  await create({ cwd: stage, file: output, portable: true }, [...new Set(Object.keys(files).map((path) => path.split("/")[0] ?? path))]);
  return output;
}

async function archiveEntries(archive: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  for await (const entry of readTar(await Bun.file(archive).bytes())) {
    count += 1;
    bytes += entry.size;
  }
  return { count, bytes };
}

describe("archive checks", () => {
  test("an export keeps file times and links in the config, workspace and data folders, names no owner, brings the picture blobs, and says in its manifest what it holds", async () => {
    const dirs = await root("faithful");
    await seedCharacter(dirs, "ada", "hello");
    const old = new Date("2001-02-03T04:05:06Z");
    const folders = { config: join(dirs.config, "characters", "ada"), workspace: join(dirs.workspace as string, "ada"), data: join(dirs.data, "ada") };
    for (const folder of Object.values(folders)) {
      await writeFile(join(folder, "old.txt"), "old");
      await utimes(join(folder, "old.txt"), old, old);
      await symlink("old.txt", join(folder, "link"));
    }
    await mkdir(imageBlobDir(dirs.cache, "ada"), { recursive: true });
    await writeFile(join(imageBlobDir(dirs.cache, "ada"), "ab12.png"), "blob");
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    const owned: string[] = [];
    await extract({ file: output, cwd: unpacked, onReadEntry: (entry) => {
      if (entry.uid !== undefined || entry.gid !== undefined || entry.uname !== "" || entry.atime !== undefined) owned.push(entry.path);
    } });

    expect(owned).toEqual([]);
    for (const folder of Object.keys(folders)) {
      expect((await stat(join(unpacked, folder, "old.txt"))).mtime.toISOString()).toBe(old.toISOString());
      expect(await readlink(join(unpacked, folder, "link"))).toBe("old.txt");
    }
    expect(await readFile(join(unpacked, "media", "blobs", "ab12.png"), "utf8")).toBe("blob");
    const manifest = await readFile(join(unpacked, "manifest.json"), "utf8");
    expect(manifest).toBe(`${JSON.stringify(JSON.parse(manifest), null, 2)}\n`);
    expect((JSON.parse(manifest) as { contents: unknown }).contents).toEqual({
      config: true, workspace: true, data: true, history: true, ledger: true, call_diagnostics: true, external_memory_bank: false,
    });
  });

  test("a character with no data folder yet exports an empty one, and imports from it", async () => {
    const dirs = await root("no-data");
    await mkdir(join(dirs.config, "characters", "ada"), { recursive: true });
    await mkdir(join(dirs.workspace as string, "ada"), { recursive: true });
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    expect(await readdir(join(unpacked, "data"))).toEqual([]);
    const manifest = JSON.parse(await readFile(join(unpacked, "manifest.json"), "utf8")) as { contents: { config: boolean; data: boolean } };
    expect([manifest.contents.config, manifest.contents.data]).toEqual([false, false]);
  });

  test("a character with no workspace exports an empty one, and importing it, or a backup holding it, makes none, and never over a workspace already there", async () => {
    const dirs = await root("no-workspace");
    await mkdir(join(dirs.config, "characters", "ada"), { recursive: true });
    await writeFile(join(dirs.config, "characters", "ada", "prompt.md"), "You are ada.\n");
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    expect(await readdir(join(unpacked, "workspace"))).toEqual([]);

    const target = await root("no-workspace-target");
    await importCharacter(context(target, new Set()), { archive: output });
    expect(await readFile(join(target.config, "characters", "ada", "prompt.md"), "utf8")).toBe("You are ada.\n");
    expect(existsSync(join(target.workspace as string, "ada"))).toBe(false);

    const leftover = await root("no-workspace-leftover");
    await mkdir(join(leftover.workspace as string, "ada"), { recursive: true });
    await writeFile(join(leftover.workspace as string, "ada", "notes.md"), "keep me\n");
    expect(await outcomeOf(importCharacter(context(leftover, new Set()), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");
    expect(await readFile(join(leftover.workspace as string, "ada", "notes.md"), "utf8")).toBe("keep me\n");
    expect(existsSync(join(leftover.config, "characters", "ada"))).toBe(false);

    const sending = spooling(dirs, new Set(["ada"]), "laptop");
    const backup = await exportBackup(sending);
    const restored = await root("no-workspace-restored");
    const receiving = spooling(restored, new Set(), "desktop");
    expect((await importArchive(receiving, { transfer: await uploaded(receiving, await download(sending, backup.transfer)) })).characters).toEqual(["ada"]);
    expect(await readFile(join(restored.config, "characters", "ada", "prompt.md"), "utf8")).toBe("You are ada.\n");
    expect(existsSync(join(restored.workspace as string, "ada"))).toBe(false);
  });

  test("browser limits allow an export exactly at the entry and byte limits, and say which part went over", async () => {
    const dirs = await root("export-limits");
    await seedCharacter(dirs, "ada", "limits");
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    const database = (await stat(join(unpacked, "shore.db"))).size;
    let entries = 0;
    let bytes = 0;
    for (const folder of [join(dirs.config, "characters", "ada"), join(dirs.workspace as string, "ada"), join(dirs.data, "ada")]) {
      entries += 1;
      for (const path of await readdir(folder, { recursive: true })) {
        const entry = await lstat(join(folder, path));
        entries += 1;
        if (entry.isFile()) bytes += entry.size;
      }
    }
    const attempt = async (limits: { bytes: number; entries: number }) => {
      const temporaryDirectory = await mkdtemp(join(dirs.runtime, "limits-"));
      return await outcomeOf(exportCharacter({ ...context(dirs, new Set(["ada"])), limits: { ...limits, temporaryDirectory } }, { character: "ada", output: join(temporaryDirectory, "ada.tar") }));
    };
    expect((await attempt({ entries, bytes: bytes + database }))()).toMatchObject({ character: "ada" });
    expect(await attempt({ entries: entries - 1, bytes: bytes + database })).toThrow("Character exceeds the maximum size for browser export");
    expect(await attempt({ entries, bytes: bytes + database - 1 })).toThrow("The character's database is too big to export through the browser");
    expect(await attempt({ entries, bytes })).toThrow("The character's database is too big to export through the browser");
    expect(await attempt({ entries, bytes: bytes - 1 })).toThrow("Character exceeds the maximum size for browser export");
  });

  test("a character whose config folder is gone by the time it is exported is refused with that folder named", async () => {
    const dirs = await root("vanished");
    await seedCharacter(dirs, "ada", "hello");
    await rm(join(dirs.config, "characters", "ada"), { recursive: true });
    const output = join(dirs.runtime, "ada.tar");
    expect(await outcomeOf(exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output })))
      .toThrow(`Character config directory missing during export: ${join(dirs.config, "characters", "ada")}`);
  });

  test("an archive that isn't a readable Shore character is refused with what is wrong with it", async () => {
    const dirs = await root("manifests");
    const ctx = context(dirs, new Set());
    const manifest = (fields: Record<string, unknown>): string => JSON.stringify({ format: "shore-character", version: 2, character: "ada", source_data: "/srv/data", ...fields });
    const cases: Array<[Record<string, string>, string]> = [
      [{ "workspace/notes.md": "x" }, "Failed to read character export manifest: "],
      [{ "manifest.json": "{not json" }, "Failed to read character export manifest: "],
      [{ "manifest.json": "[]" }, "Unsupported or malformed Shore character export"],
      [{ "manifest.json": manifest({ format: "other" }) }, "Unsupported or malformed Shore character export"],
      [{ "manifest.json": manifest({ version: 1 }) }, "Unsupported or malformed Shore character export"],
      [{ "manifest.json": manifest({ character: "a/b" }) }, "Archive has an invalid character name"],
      [{ "manifest.json": manifest({ character: 5 }) }, "Archive has an invalid character name"],
      [{ "manifest.json": manifest({}) }, "Archive is missing workspace"],
      [{ "manifest.json": manifest({}), "workspace/notes.md": "x" }, "Archive is missing shore.db"],
      [{ "manifest.json": manifest({ source_data: "relative" }), "workspace/notes.md": "x", "shore.db": "" }, "Archive has an invalid source data directory"],
      [{ "manifest.json": manifest({ source_data: 7 }), "workspace/notes.md": "x", "shore.db": "" }, "Archive has an invalid source data directory"],
    ];
    for (const [files, refusal] of cases) {
      const failure = await outcomeOf(importCharacter(ctx, { archive: await packed(dirs, files) }));
      expect(failure).toThrow(refusal);
    }
    expect(existsSync(join(dirs.config, "characters", "ada"))).toBe(false);
  });

  test("a file that isn't a tar archive at all fails as one, before any manifest is looked for", async () => {
    const dirs = await root("not-tar");
    const bogus = join(dirs.runtime, "bogus.tar");
    await writeFile(bogus, "this is not a tar archive at all, just some words that go on long enough to fill a header block".repeat(8));
    let message = "";
    try {
      await importCharacter(context(dirs, new Set()), { archive: bogus });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("Failed to read character export manifest");
  });

  test("browser limits allow an archive exactly at the entry and byte limits and refuse one entry or byte more", async () => {
    const source = await root("limits-source");
    await seedCharacter(source, "ada", "limits");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const { count, bytes } = await archiveEntries(output);
    const attempt = async (limits: { bytes: number; entries: number }) => {
      const target = await root("limits-target");
      return await outcomeOf(importCharacter({ ...context(target, new Set()), limits: { ...limits, temporaryDirectory: target.runtime } }, { archive: output }));
    };
    expect((await attempt({ entries: count, bytes }))()).toMatchObject({ character: "ada", imported: true });
    expect(await attempt({ entries: count - 1, bytes })).toThrow("Archive contains unsupported entry types or exceeds the maximum file count for browser import");
    expect(await attempt({ entries: count, bytes: bytes - 1 })).toThrow("Archive exceeds the maximum size for browser import");
  });

  test("export won't overwrite an archive, and import names an archive that isn't there", async () => {
    const dirs = await root("refusals");
    await seedCharacter(dirs, "ada", "x");
    const existing = join(dirs.runtime, "taken.tar");
    await writeFile(existing, "already here");
    expect(await outcomeOf(exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output: existing }))).toThrow(`Refusing to overwrite an existing file: ${existing}`);
    expect(await readFile(existing, "utf8")).toBe("already here");
    const missing = join(dirs.runtime, "missing.tar");
    expect(await outcomeOf(importCharacter(context(dirs, new Set()), { archive: missing }))).toThrow(`Export not found: ${missing}`);
  });

  test("an imported character brings its pictures and an empty config folder, and a failed import takes them back out", async () => {
    const source = await root("media-source");
    await seedCharacter(source, "ada", "pictures");
    await rm(join(source.config, "characters", "ada", "config.toml"));
    await mkdir(join(source.data, "media", "ada", "sent"), { recursive: true });
    await writeFile(join(source.data, "media", "ada", "sent", "lamp.png"), "png bytes");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await root("media-target");
    await importCharacter(context(target, new Set()), { archive: output });
    expect(await readFile(join(target.data, "media", "ada", "sent", "lamp.png"), "utf8")).toBe("png bytes");
    expect(await readdir(join(target.config, "characters", "ada"))).toEqual([]);

    const failing = await root("media-rollback");
    expect(await outcomeOf(importCharacter(context(failing, new Set(), () => { throw new Error("refresh failed"); }), { archive: output }))).toThrow("refresh failed");
    for (const path of [join(failing.data, "media", "ada"), characterCacheDir(failing.cache, "ada"), join(failing.config, "characters", "ada")]) expect(existsSync(path)).toBe(false);
  });
});

describe("export, import and delete edges", () => {
  test("an export refused for an existing archive doesn't pause the character first", async () => {
    const source = await root("no-pause");
    await seedCharacter(source, "ada", "x");
    const output = join(source.runtime, "taken.tar");
    await writeFile(output, "already here");
    let paused = 0;
    const ctx: ArchiveContext = { ...context(source, new Set(["ada"])), withSnapshot: async (run) => { paused += 1; return await run(); } };
    expect(await outcomeOf(exportCharacter(ctx, { character: "ada", output }))).toThrow("Refusing to overwrite an existing file");
    expect(paused).toBe(0);
  });

  test("an export won't replace a file that turns up at its path while it runs, nor write through a link there that leads nowhere", async () => {
    const dirs = await root("late-file");
    await seedCharacter(dirs, "ada", "x");
    const output = join(dirs.runtime, "ada.tar");
    const racing: ArchiveContext = { ...context(dirs, new Set(["ada"])), withSnapshot: async (run) => {
      const result = await run();
      await writeFile(output, "already here");
      return result;
    } };
    expect(await outcomeOf(exportCharacter(racing, { character: "ada", output }))).toThrow(`Refusing to overwrite an existing file: ${output}`);
    expect(await readFile(output, "utf8")).toBe("already here");
    const dangling = join(dirs.runtime, "dangling.tar");
    await symlink(join(dirs.runtime, "nowhere.tar"), dangling);
    expect(await outcomeOf(exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output: dangling }))).toThrow("EEXIST");
    expect((await readdir(dirs.runtime)).sort()).toEqual(["ada.tar", "dangling.tar"]);
  });

  test("a failure while the character is held still is the one reported, even once its staging folder is gone", async () => {
    const dirs = await root("staging-gone");
    await seedCharacter(dirs, "ada", "x");
    const temporaryDirectory = join(dirs.runtime, "staging");
    await mkdir(temporaryDirectory);
    const ctx: ArchiveContext = { ...context(dirs, new Set(["ada"])), limits: { bytes: 1024 * 1024, entries: 100, temporaryDirectory }, withSnapshot: async (run) => {
      await run();
      for (const name of await readdir(temporaryDirectory)) await rm(join(temporaryDirectory, name), { recursive: true });
      throw new Error("the character could not be resumed");
    } };
    expect(await outcomeOf(exportCharacter(ctx, { character: "ada", output: join(dirs.runtime, "ada.tar") }))).toThrow("the character could not be resumed");
    expect(await readdir(dirs.runtime)).toEqual(["staging"]);
  });

  test("deleting doesn't fail when one of the character's folders goes while it is released", async () => {
    const dirs = await root("vanishing");
    await seedCharacter(dirs, "ada", "x");
    const workspace = join(dirs.workspace as string, "ada");
    const ctx: ArchiveContext = { ...context(dirs, new Set(["ada"])), releaseCharacter: async () => { await rm(workspace, { recursive: true }); } };
    await deleteCharacter(ctx, { character: "ada", confirm: "ada" });
    for (const path of [workspace, join(dirs.data, "ada"), join(dirs.config, "characters", "ada")]) expect(existsSync(path)).toBe(false);
  });

  test("an import brings the data folder's own files, and archived pictures an older release saved by full path follow the data folder when it moves", async () => {
    const source = await root("pictures-source");
    await seedCharacter(source, "ada", "x");
    await writeFile(join(source.data, "ada", "notes.txt"), "kept\n");
    const lamp = join(source.data, "media", "ada", "sent", "lamp.png");
    await mkdir(dirname(lamp), { recursive: true });
    await writeFile(lamp, "png bytes");
    const history = HistoryStore.open(join(source.data, "shore.db"));
    history.putSegment("ada", 1, { file: "segment-1.jsonl", compacted_at: "2026-09-02T00:00:00Z" }, [{ ...userMessage("ada", "a lamp"), msg_id: "m_lamp", images: [{ path: lamp }] }]);
    history.close();
    const legacy = new Database(join(source.data, "shore.db"));
    legacy.query("UPDATE history_messages SET images = ?1 WHERE msg_id = 'm_lamp'").run(JSON.stringify([{ path: lamp }]));
    legacy.close();
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await root("pictures-target");
    await importCharacter(context(target, new Set()), { archive: output });
    expect(await Bun.file(join(target.data, "ada", "notes.txt")).text()).toBe("kept\n");
    const moved = `${target.data}-moved`;
    await rename(target.data, moved);
    const reopened = HistoryStore.open(join(moved, "shore.db"));
    try {
      expect(reopened.readSegment("ada", 1)[0]?.images[0]?.path).toBe(join(moved, "media", "ada", "sent", "lamp.png"));
    } finally {
      reopened.close();
    }
  });

  test("a failed import takes out the picture cache it made, keeps one that was there, and leaves what an earlier character left in the database", async () => {
    const source = await root("cache-source");
    await seedCharacter(source, "ada", "x");
    const pixel = join(source.data, "media", "ada", "attachments", "pixel.png");
    await mkdir(dirname(pixel), { recursive: true });
    await writeFile(pixel, "png bytes");
    writeConversation(asConversation(join(source.data, "ada", "threads", "main", "active.jsonl")), `${JSON.stringify({ ...userMessage("ada", "a pixel"), images: [{ path: pixel }] })}\n`);
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const failing = () => { throw new Error("refresh failed"); };

    const fresh = await root("cache-fresh");
    expect(await outcomeOf(importCharacter(context(fresh, new Set(), failing), { archive: output }))).toThrow("refresh failed");
    expect(existsSync(characterCacheDir(fresh.cache, "ada"))).toBe(false);

    const kept = await root("cache-kept");
    await mkdir(characterCacheDir(kept.cache, "ada"), { recursive: true });
    await writeFile(join(characterCacheDir(kept.cache, "ada"), "mine.png"), "mine");
    expect(await outcomeOf(importCharacter(context(kept, new Set(), failing), { archive: output }))).toThrow("refresh failed");
    expect(await Bun.file(join(characterCacheDir(kept.cache, "ada"), "mine.png")).text()).toBe("mine");

    const leftover = await root("cache-leftover");
    const store = HistoryStore.open(join(leftover.data, "shore.db"));
    store.putSegment("ada", 0, { file: "segment-0.jsonl", compacted_at: "2026-09-01T00:00:00Z" }, [userMessage("ada", "left behind")]);
    store.close();
    await mkdir(join(leftover.workspace as string, "ada"), { recursive: true });
    expect(await outcomeOf(importCharacter(context(leftover, new Set()), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");
    const after = HistoryStore.open(join(leftover.data, "shore.db"));
    try {
      expect(after.readSegment("ada", 0)[0]?.content).toBe("left behind");
    } finally {
      after.close();
    }
  });

  test("a picture the current conversation shows from the picture cache comes along, and the imported conversation shows it from the new cache", async () => {
    const source = await root("cached-picture-source");
    await seedCharacter(source, "ada", "x");
    const pixel = join(attachmentCacheDir(source.cache, "ada"), "pixel.png");
    await mkdir(dirname(pixel), { recursive: true });
    await writeFile(pixel, "png bytes");
    writeConversation(asConversation(join(source.data, "ada", "threads", "main", "active.jsonl")), `${JSON.stringify({ ...userMessage("ada", "a pixel"), images: [{ path: pixel }] })}\n`);
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await root("cached-picture-target");
    await importCharacter(context(target, new Set()), { archive: output });
    const moved = join(attachmentCacheDir(target.cache, "ada"), "pixel.png");
    const [line] = (await readFile(join(target.data, "ada", "threads", "main", "active.jsonl"), "utf8")).trim().split("\n");
    expect((JSON.parse(line ?? "{}") as Message).images).toEqual([{ path: moved }]);
    expect(await readFile(moved, "utf8")).toBe("png bytes");
  });
});

describe("a character whose tools run as its own user", () => {
  async function isolatedRoot(name: string) {
    const dirs = await root(name);
    const home = await mkdtemp(join(dirs.runtime, "home-"));
    const workspaces = new Map<string, StandInWorkspace>();
    const workspaceOf = (character: string): StandInWorkspace => {
      const existing = workspaces.get(character);
      if (existing !== undefined) return existing;
      const made = new StandInWorkspace(join(dirs.workspace as string, character), home);
      workspaces.set(character, made);
      return made;
    };
    return { dirs, home, workspaceOf, ctx: (characters: Set<string>, refresh?: () => void): ArchiveContext => ({ ...context(dirs, characters, refresh), workspace: workspaceOf }) };
  }

  test("deleting empties its workspace through its user and removes its workspace history", async () => {
    const { dirs, home, workspaceOf, ctx } = await isolatedRoot("isolated-delete");
    await seedCharacter(dirs, "ada", "x");
    const history = join(home, ".cache", "shore", "workspace-turns", "ada.git");
    await mkdir(history, { recursive: true });
    await writeFile(join(history, "HEAD"), "ref");
    await deleteCharacter(ctx(new Set(["ada"])), { character: "ada", confirm: "ada" });
    expect(existsSync(join(dirs.workspace as string, "ada"))).toBe(false);
    expect(existsSync(history)).toBe(false);
    expect(workspaceOf("ada").calls).toEqual(["clear", "remove"]);
  });

  test("importing fills its existing empty workspace through its user, and refuses a missing or occupied one", async () => {
    const source = await root("isolated-source");
    await seedCharacter(source, "ada", "x");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const missing = await isolatedRoot("isolated-missing");
    expect(await outcomeOf(importCharacter(missing.ctx(new Set()), { archive: output }))).toThrow(`${join(missing.dirs.workspace as string, "ada")} does not exist, and ada's tools run as stand-in: create that directory owned by that user and retry the import`);
    expect(existsSync(join(missing.dirs.config, "characters", "ada"))).toBe(false);

    const occupied = await isolatedRoot("isolated-occupied");
    await mkdir(join(occupied.dirs.workspace as string, "ada"), { recursive: true });
    await writeFile(join(occupied.dirs.workspace as string, "ada", "notes.md"), "mine");
    expect(await outcomeOf(importCharacter(occupied.ctx(new Set()), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");
    expect(await readFile(join(occupied.dirs.workspace as string, "ada", "notes.md"), "utf8")).toBe("mine");

    const ready = await isolatedRoot("isolated-ready");
    await mkdir(join(ready.dirs.workspace as string, "ada"), { recursive: true });
    await importCharacter(ready.ctx(new Set()), { archive: output });
    expect(await readFile(join(ready.dirs.workspace as string, "ada", "SOUL.md"), "utf8")).toBe("You are ada.\n");

    const failing = await isolatedRoot("isolated-failing");
    await mkdir(join(failing.dirs.workspace as string, "ada"), { recursive: true });
    expect(await outcomeOf(importCharacter(failing.ctx(new Set(), () => { throw new Error("refresh failed"); }), { archive: output }))).toThrow("refresh failed");
    expect(await readdir(join(failing.dirs.workspace as string, "ada"))).toEqual([]);
    expect(failing.workspaceOf("ada").calls).toEqual(["entries", "clear"]);
  });

  test("with its workspace in its config folder, importing asks for that folder first, and then takes a character that has nothing else", async () => {
    const source = await root("inside-source");
    await seedCharacter(source, "ada", "x");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });
    const inside = async (name: string, isolated = true) => {
      const { workspace: _workspace, ...dirs } = await root(name);
      const folder = join(dirs.config, "characters", "ada");
      const workspace = new StandInWorkspace(join(folder, "workspace"), dirs.runtime);
      const released: string[] = [];
      const ctx = (characters: string[], refresh?: () => void): ArchiveContext => ({
        ...context(dirs, new Set(characters), refresh),
        releaseCharacter: async (character) => { released.push(character); },
        ...(isolated ? { workspace: () => workspace } : {}),
      });
      return { dirs, folder, workspace, released, ctx, made: async () => { await mkdir(workspace.dir, { recursive: true }); } };
    };

    const ada = await inside("inside");
    expect(await outcomeOf(importCharacter(ada.ctx([]), { archive: output }))).toThrow(`${ada.workspace.dir} does not exist, and ada's tools run as stand-in: create that directory owned by that user and retry the import`);
    expect(existsSync(ada.folder)).toBe(false);
    await ada.made();
    await importCharacter(ada.ctx(["ada"]), { archive: output });
    expect([(await readdir(ada.folder)).toSorted(), await readFile(join(ada.workspace.dir, "SOUL.md"), "utf8"), ada.released]).toEqual([["config.toml", "workspace"], "You are ada.\n", ["ada"]]);
    expect(await outcomeOf(importCharacter(ada.ctx(["ada"]), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");

    const failing = await inside("inside-failing");
    await failing.made();
    expect(await outcomeOf(importCharacter(failing.ctx(["ada"], () => { throw new Error("refresh failed"); }), { archive: output }))).toThrow("refresh failed");
    expect([await readdir(failing.folder), await readdir(failing.workspace.dir), existsSync(join(failing.dirs.data, "ada"))]).toEqual([["workspace"], [], false]);

    const used = await inside("inside-used");
    await used.made();
    await writeFile(join(used.workspace.dir, "notes.md"), "mine");
    const pictured = await inside("inside-pictured");
    await pictured.made();
    await writeFile(join(pictured.folder, "avatar.png"), "mine");
    const daemons = await inside("inside-daemons", false);
    await daemons.made();
    const held = async (folder: string): Promise<string[]> => (await readdir(folder, { recursive: true })).toSorted();
    for (const each of [used, pictured, daemons]) {
      const before = await held(each.folder);
      expect(await outcomeOf(importCharacter(each.ctx(["ada"]), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");
      expect([await held(each.folder), each.released]).toEqual([before, []]);
    }

    const elsewhere = await root("inside-elsewhere");
    await seedCharacter(elsewhere, "ada", "x");
    await mkdir(join(elsewhere.config, "characters", "ada", "workspace"));
    await writeFile(join(elsewhere.config, "characters", "ada", "workspace", "old.md"), "from before");
    const twice = join(elsewhere.runtime, "ada.tar");
    await exportCharacter(context(elsewhere, new Set(["ada"])), { character: "ada", output: twice });
    const clashing = await inside("inside-clashing");
    await clashing.made();
    expect(await outcomeOf(importCharacter(clashing.ctx(["ada"]), { archive: twice }))).toThrow("Refusing to overwrite existing character 'ada'");
    expect(await readdir(clashing.folder, { recursive: true }), "its config folder has one of that name too").toEqual(["workspace"]);

    const backup = async (each: Awaited<ReturnType<typeof inside>>, archive?: Buffer) => {
      const receiving = { ...each.ctx(["ada"]), spool: new ArchiveSpool(join(each.dirs.cache, "archive-transfers")), owner: "desktop" };
      const { characters, skipped } = await importArchive(receiving, { transfer: await uploaded(receiving, await legacyBackup(each.dirs, ["ada"], { "characters/ada.shore.tar": archive ?? Buffer.from(await Bun.file(output).bytes()) })) });
      return [characters, skipped];
    };
    const damaged = await inside("inside-damaged");
    await damaged.made();
    expect(await outcomeOf(backup(damaged, Buffer.from("not an archive")))).toThrow("TAR");
    const ready = await inside("inside-ready");
    await ready.made();
    expect(await backup(ready)).toEqual([["ada"], []]);
    for (const each of [used, pictured, daemons]) expect(await backup(each)).toEqual([[], ["ada"]]);
  });

  test("one with no workspace exports through its user and imports without a folder made for it first, but not over one already holding something", async () => {
    const source = await isolatedRoot("isolated-light-source");
    await mkdir(join(source.dirs.config, "characters", "ada"), { recursive: true });
    const output = join(source.dirs.runtime, "ada.tar");
    await exportCharacter(source.ctx(new Set(["ada"])), { character: "ada", output });
    expect(source.workspaceOf("ada").calls).toEqual(["exists"]);

    const target = await isolatedRoot("isolated-light-target");
    await importCharacter(target.ctx(new Set()), { archive: output });
    expect(existsSync(join(target.dirs.config, "characters", "ada"))).toBe(true);
    expect(existsSync(join(target.dirs.workspace as string, "ada"))).toBe(false);

    const occupied = await isolatedRoot("isolated-light-occupied");
    await mkdir(join(occupied.dirs.workspace as string, "ada"), { recursive: true });
    await writeFile(join(occupied.dirs.workspace as string, "ada", "notes.md"), "mine");
    expect(await outcomeOf(importCharacter(occupied.ctx(new Set()), { archive: output }))).toThrow("Refusing to overwrite existing character 'ada'");
    expect(await readFile(join(occupied.dirs.workspace as string, "ada", "notes.md"), "utf8")).toBe("mine");
  });

  test("one with a workspace exports what it holds through its user", async () => {
    const source = await isolatedRoot("isolated-full-source");
    await seedCharacter(source.dirs, "ada", "x");
    const output = join(source.dirs.runtime, "ada.tar");
    await exportCharacter(source.ctx(new Set(["ada"])), { character: "ada", output });
    expect(source.workspaceOf("ada").calls).toEqual(["exists"]);
    const unpacked = await mkdtemp(join(source.dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    expect(await readFile(join(unpacked, "workspace", "SOUL.md"), "utf8")).toBe("You are ada.\n");
  });

  test("a browser export through its user counts what its workspace holds, and refuses a link in it or a byte too many", async () => {
    const source = await isolatedRoot("isolated-limits");
    await seedCharacter(source.dirs, "ada", "x");
    const config = (await stat(join(source.dirs.config, "characters", "ada", "config.toml"))).size;
    const limited = (bytes: number): ArchiveContext => ({ ...source.ctx(new Set(["ada"])), limits: { bytes, entries: 10_000, temporaryDirectory: source.dirs.runtime } });
    const output = (name: string): string => join(source.dirs.runtime, `${name}.tar`);

    expect((await exportCharacter(limited(1 << 30), { character: "ada", output: output("roomy") })).character).toBe("ada");
    expect(await outcomeOf(exportCharacter(limited(config + 5), { character: "ada", output: output("tight") }))).toThrow("Character exceeds the maximum size for browser export");
    await symlink("SOUL.md", join(source.dirs.workspace as string, "ada", "link"));
    expect(await outcomeOf(exportCharacter(limited(1 << 30), { character: "ada", output: output("linked") }))).toThrow("Browser exports only support regular files and directories");
  });

  test("an export refuses a workspace reader that sends a path out of the workspace", async () => {
    const source = await isolatedRoot("isolated-escape");
    await seedCharacter(source.dirs, "ada", "x");
    const header = new Header({ path: "../escaped.txt", mode: 0o644, size: 1, mtime: new Date(0), type: "File" });
    header.encode();
    const crafted = join(source.dirs.runtime, "escape.tar");
    await writeFile(crafted, Buffer.concat([header.block ?? Buffer.alloc(0), Buffer.from("x"), Buffer.alloc(511 + 1024)]));
    const home = await mkdtemp(join(source.dirs.runtime, "home-"));
    const ctx: ArchiveContext = { ...source.ctx(new Set(["ada"])), workspace: (character) => new Reading(join(source.dirs.workspace as string, character), home, `cat ${crafted}`) };

    expect(await outcomeOf(exportCharacter(ctx, { character: "ada", output: join(source.dirs.runtime, "ada.tar") }))).toThrow("..");
    expect(existsSync(join(source.dirs.runtime, "ada.tar"))).toBe(false);
  });

  test("an import never writes over a file that turns up in the character's data folder while it runs", async () => {
    const source = await root("racing-source");
    await seedCharacter(source, "ada", "x");
    await writeFile(join(source.data, "ada", "notes.txt"), "from the export\n");
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await isolatedRoot("racing-target");
    await mkdir(join(target.dirs.workspace as string, "ada"), { recursive: true });
    const notes = join(target.dirs.data, "ada", "notes.txt");
    const racing = new Racing(join(target.dirs.workspace as string, "ada"), target.home, async () => {
      await mkdir(dirname(notes), { recursive: true });
      await writeFile(notes, "turned up\n");
    });
    expect(await outcomeOf(importCharacter({ ...target.ctx(new Set()), workspace: () => racing }, { archive: output }))).toThrow("EEXIST");
    expect(await readFile(notes, "utf8")).toBe("turned up\n");
  });
});

test("an archive transfer needs the spool, the device it belongs to, and a transfer id", async () => {
  const dirs = await root("no-spool");
  const spool = new ArchiveSpool(join(dirs.cache, "archive-transfers"));
  for (const ctx of [context(dirs, new Set()), { ...context(dirs, new Set()), spool }, { ...context(dirs, new Set()), owner: "desktop" }]) {
    expect(await outcomeOf(importArchive(ctx, { transfer: crypto.randomUUID() }))).toThrow("Browser-based export and import are unavailable");
  }
  const receiving = spooling(dirs, new Set(), "desktop");
  for (const transfer of [undefined, ""]) {
    expect(await outcomeOf(importArchive(receiving, { transfer }))).toThrow("Missing transfer id");
  }
});

class Reading extends StandInWorkspace {
  readonly #script: string;

  constructor(dir: string, home: string, script: string) {
    super(dir, home);
    this.#script = script;
  }

  override async spawn(_program: string, _args: readonly string[], options: Pick<CharacterRunOptions, "cwd" | "env"> = {}): Promise<ChildProcessWithoutNullStreams> {
    return await super.spawn("sh", ["-c", this.#script], options);
  }
}

class Racing extends StandInWorkspace {
  readonly #race: () => Promise<void>;

  constructor(dir: string, home: string, race: () => Promise<void>) {
    super(dir, home);
    this.#race = race;
  }

  override async call<K extends WorkspaceOp>(op: K, args: OpArgs<K>, signal?: AbortSignal): Promise<OpResult<K>> {
    if (op === "entries") await this.#race();
    return await super.call(op, args, signal);
  }
}

async function legacyBackup(dirs: ShoreDirs, characters: string[], files: Record<string, string | Buffer>, folders: string[] = []): Promise<Buffer> {
  const stage = await mkdtemp(join(dirs.runtime, "legacy-"));
  for (const folder of folders) await mkdir(join(stage, folder), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await writeFile(join(stage, path), content);
  }
  await writeFile(join(stage, "manifest.json"), JSON.stringify({ format: "shore-backup", version: 1, created_at: "2026-10-20T00:00:00Z", characters }));
  const output = join(dirs.runtime, `${crypto.randomUUID()}.tar`);
  await create({ cwd: stage, file: output, portable: true }, await readdir(stage));
  return await readFile(output);
}

async function exportOf(name: string, character: string): Promise<Buffer> {
  const source = await root(name);
  await seedCharacter(source, character, `${character} history`);
  const output = join(source.runtime, `${character}.tar`);
  await exportCharacter(context(source, new Set([character])), { character, output });
  return await readFile(output);
}

async function refusalOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
    return "no failure";
  } catch (error) {
    return error instanceof CommandError ? `${error.code}: ${error.message}` : String(error);
  }
}

describe("argument checks", () => {
  test("a character is named by a usable name, and archives by an absolute path", async () => {
    const dirs = await root("arguments");
    await seedCharacter(dirs, "ada", "x");
    const ctx = context(dirs, new Set(["ada"]));

    for (const character of ["a/b", 5, undefined]) {
      expect(await refusalOf(exportCharacter(ctx, { character, output: join(dirs.runtime, "x.tar") }))).toBe("invalid_request: Missing or invalid character name");
    }
    for (const output of ["relative.tar", "", 5]) {
      expect(await refusalOf(exportCharacter(ctx, { character: "ada", output }))).toBe("invalid_request: output must be an absolute path");
    }
    for (const archive of ["relative.tar", 5]) {
      expect(await refusalOf(importCharacter(ctx, { archive }))).toBe("invalid_request: archive must be an absolute path");
    }
    expect(await readdir(dirs.runtime)).toEqual([]);
  });

  test("an export says what it wrote and that the character stayed live", async () => {
    const dirs = await root("exported");
    await seedCharacter(dirs, "ada", "x");
    const output = join(dirs.runtime, "ada.tar");
    expect(await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output })).toEqual({
      character: "ada", archive: output, bytes: (await stat(output)).size, live: true, call_diagnostics: "included", external_memory: "rebuild_from_archived_segments",
    });
  });
});

describe("export contents", () => {
  test("a config folder holding only hidden files and a data folder holding only folders both count as having something", async () => {
    const dirs = await root("hidden");
    await mkdir(join(dirs.config, "characters", "ada"), { recursive: true });
    await writeFile(join(dirs.config, "characters", "ada", ".hidden"), "x");
    await mkdir(join(dirs.data, "ada", "threads", "main"), { recursive: true });
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    const manifest = JSON.parse(await readFile(join(unpacked, "manifest.json"), "utf8")) as { contents: { config: boolean; data: boolean } };
    expect([manifest.contents.config, manifest.contents.data]).toEqual([true, true]);
  });

  test("a workspace kept inside the character's config folder goes in the archive once, as the workspace", async () => {
    const dirs: ShoreDirs = { ...await root("in-config"), workspace: undefined };
    await mkdir(join(dirs.config, "characters", "ada", "workspace"), { recursive: true });
    await writeFile(join(dirs.config, "characters", "ada", "config.toml"), "[chat]\n");
    await writeFile(join(dirs.config, "characters", "ada", "workspace", "SOUL.md"), "You are ada.\n");
    const output = join(dirs.runtime, "ada.tar");
    await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output });
    const unpacked = await mkdtemp(join(dirs.runtime, "unpacked-"));
    await extract({ file: output, cwd: unpacked });
    expect([await readdir(join(unpacked, "config")), await readdir(join(unpacked, "workspace"))]).toEqual([["config.toml"], ["SOUL.md"]]);
  });

  test("an import keeps the times and links of the config, workspace and data folders", async () => {
    const source = await root("kept-times-source");
    await seedCharacter(source, "ada", "x");
    const old = new Date("2001-02-03T04:05:06Z");
    const folders = (dirs: ShoreDirs) => [join(dirs.config, "characters", "ada"), join(dirs.workspace as string, "ada"), join(dirs.data, "ada")];
    for (const folder of folders(source)) {
      await writeFile(join(folder, "old.txt"), "old");
      await utimes(join(folder, "old.txt"), old, old);
      await symlink("old.txt", join(folder, "link"));
    }
    const output = join(source.runtime, "ada.tar");
    await exportCharacter(context(source, new Set(["ada"])), { character: "ada", output });

    const target = await root("kept-times-target");
    await importCharacter(context(target, new Set()), { archive: output });
    for (const folder of folders(target)) {
      expect((await stat(join(folder, "old.txt"))).mtime.toISOString()).toBe(old.toISOString());
      expect(await readlink(join(folder, "link"))).toBe("old.txt");
    }
  });

  test("a picture the conversation shows that is gone from the cache is left out, and a browser export refuses one that isn't a regular file", async () => {
    const dirs = await root("cached-gone");
    await seedCharacter(dirs, "ada", "x");
    const cache = attachmentCacheDir(dirs.cache, "ada");
    await mkdir(cache, { recursive: true });
    const show = (path: string) => { writeConversation(asConversation(join(dirs.data, "ada", "threads", "main", "active.jsonl")), `${JSON.stringify({ ...userMessage("ada", "a pixel"), images: [{ path }] })}\n`); };
    show(join(cache, "gone.png"));
    expect((await exportCharacter(context(dirs, new Set(["ada"])), { character: "ada", output: join(dirs.runtime, "gone.tar") })).character).toBe("ada");

    await writeFile(join(dirs.runtime, "real.png"), "png bytes");
    await symlink(join(dirs.runtime, "real.png"), join(cache, "linked.png"));
    show(join(cache, "linked.png"));
    const limited: ArchiveContext = { ...context(dirs, new Set(["ada"])), limits: { bytes: 1 << 30, entries: 10_000, temporaryDirectory: dirs.runtime } };
    expect(await outcomeOf(exportCharacter(limited, { character: "ada", output: join(dirs.runtime, "linked.tar") }))).toThrow("Browser exports only support regular files and directories");
  });

  test("an archive that says it expands beyond 4 TiB is refused for that, and one of exactly 4 TiB is not", async () => {
    const dirs = await root("huge");
    const declaring = async (size: number): Promise<string> => {
      const header = new Header({ path: "data/huge.bin", mode: 0o644, size, mtime: new Date(0), type: "File" });
      header.encode();
      const archive = join(dirs.runtime, `${String(size)}.tar`);
      await writeFile(archive, Buffer.concat([header.block ?? Buffer.alloc(0), Buffer.alloc(1024)]));
      return archive;
    };
    const tib = 4 * 1024 * 1024 * 1024 * 1024;
    expect(await refusalOf(importCharacter(context(dirs, new Set()), { archive: await declaring(tib + 1) }))).toBe("invalid_request: Archive exceeds the 4 TiB extraction limit");
    expect(await refusalOf(importCharacter(context(dirs, new Set()), { archive: await declaring(tib) }))).not.toContain("4 TiB");
  });
});

describe("browser transfers", () => {
  test("an export or backup that fails is reported, and leaves nothing in the spool or open", async () => {
    const dirs = await root("failed-transfers");
    await seedCharacter(dirs, "ada", "x");
    const spool = join(dirs.cache, "archive-transfers");
    const stuck: ArchiveContext = { ...spooling(dirs, new Set(["ada"]), "laptop"), withSnapshot: async () => { throw new Error("ada could not be paused"); } };
    expect(await refusalOf(exportBackup(stuck))).toBe("Error: ada could not be paused");
    expect(await readdir(spool)).toEqual([]);
    expect(handlesUnder(dirs.cache)).toBe(0);

    await rm(join(dirs.config, "characters", "ada"), { recursive: true });
    expect(await refusalOf(exportCharacter(spooling(dirs, new Set(["ada"]), "laptop"), { character: "ada" }))).toBe(`invalid_request: Character config directory missing during export: ${join(dirs.config, "characters", "ada")}`);
    expect(await readdir(spool)).toEqual([]);
  });

  test("a backup against an uploaded manifest takes the upload out of the spool", async () => {
    const dirs = await root("based");
    await seedCharacter(dirs, "ada", "x");
    const sending = spooling(dirs, new Set(["ada"]), "laptop");
    const full = await tarEntries(await download(sending, (await exportBackup(sending)).transfer));
    const second = await exportBackup(sending, { base: await uploaded(sending, full.get("manifest.json") ?? Buffer.alloc(0)) });
    expect(await readdir(join(dirs.cache, "archive-transfers"))).toEqual([second.transfer]);
  });
});

describe("older backups", () => {
  test("one that isn't well formed is refused as such", async () => {
    const dirs = await root("legacy-malformed");
    const receiving = spooling(dirs, new Set(), "desktop");
    const manifest = (fields: Record<string, unknown>): string => JSON.stringify({ format: "shore-backup", version: 1, created_at: "2026-10-20T00:00:00Z", characters: ["ada"], ...fields });
    const cases: [string, string][] = [
      [manifest({ version: 3 }), "invalid_request: Unsupported or malformed Shore backup"],
      [manifest({ characters: "ada" }), "invalid_request: Unsupported or malformed Shore backup"],
      [manifest({ characters: [5] }), "invalid_request: Unsupported or malformed Shore backup"],
      [manifest({ characters: ["../ada"] }), "invalid_request: Unsupported or malformed Shore backup"],
      [manifest({ characters: ["ada", "ada"] }), "invalid_request: Unsupported or malformed Shore backup"],
      [manifest({ version: 2 }), "invalid_request: Malformed Shore backup manifest"],
      ["null", "invalid_request: Unsupported or malformed Shore character export"],
    ];
    for (const [text, refusal] of cases) {
      const archive = await packed(dirs, { "manifest.json": text });
      expect([text, await refusalOf(importArchive(receiving, { transfer: await uploaded(receiving, await readFile(archive)) }))]).toEqual([text, refusal]);
    }
  });

  test("one holding a character both plain and gzipped restores the plain one", async () => {
    const dirs = await root("legacy-both");
    const receiving = spooling(dirs, new Set(), "desktop");
    const bytes = await legacyBackup(dirs, ["ada"], { "characters/ada.shore.tar": await exportOf("legacy-both-source", "ada"), "characters/ada.shore.tar.gz": "not gzip at all" });
    expect((await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).characters).toEqual(["ada"]);
  });

  test("one holding the command line's sign-in doesn't bring it back", async () => {
    const dirs = await root("legacy-sign-in");
    const receiving = spooling(dirs, new Set(), "desktop");
    const bytes = await legacyBackup(dirs, ["ada"], { "characters/ada.shore.tar": await exportOf("legacy-sign-in-ada", "ada"), "config/sign-ins.toml": "", "config/notes.txt": "kept" });
    expect((await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).restored).toEqual(["config/notes.txt"]);
  });

  test("restoring several characters fills folders already there, makes the empty ones it holds, and stages one character at a time", async () => {
    const dirs = await root("legacy-several");
    await mkdir(join(dirs.config, "prompts"), { recursive: true });
    await writeFile(join(dirs.config, "prompts", "old.md"), "mine\n");
    const staged: number[] = [];
    let refreshes = 0;
    const spool = join(dirs.cache, "archive-transfers");
    const receiving: ArchiveContext = {
      ...spooling(dirs, new Set(), "desktop"),
      refreshDiscovery: async () => { refreshes += 1; },
      withSnapshot: async (run) => {
        const [transfer = ""] = await readdir(spool);
        staged.push((await readdir(join(spool, transfer))).filter((name) => name.startsWith("shore-import-")).length);
        return await run();
      },
    };
    const bytes = await legacyBackup(dirs, ["ada", "bea"], {
      "characters/ada.shore.tar": await exportOf("legacy-several-ada", "ada"),
      "characters/bea.shore.tar": await exportOf("legacy-several-bea", "bea"),
      "config/prompts/new.md": "theirs\n",
    }, ["config/empty"]);

    expect(await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).toEqual({ characters: ["ada", "bea"], skipped: [], restored: ["config/prompts/new.md"], kept: [] });
    expect(staged).toEqual([2, 2]);
    expect(refreshes).toBe(2);
    expect(existsSync(join(dirs.config, "empty"))).toBe(true);
    expect(await readFile(join(dirs.config, "prompts", "old.md"), "utf8")).toBe("mine\n");
  });

  test("restoring refreshes the character list once for what it installed, or once for files alone, and not at all for nothing", async () => {
    const counted = async (name: string, present: string[], characters: string[], files: Record<string, string | Buffer>, before: (dirs: ShoreDirs) => Promise<void> = async () => {}) => {
      const dirs = await root(name);
      await before(dirs);
      let refreshes = 0;
      const receiving: ArchiveContext = { ...spooling(dirs, new Set(present), "desktop"), refreshDiscovery: async () => { refreshes += 1; } };
      const result = await importArchive(receiving, { transfer: await uploaded(receiving, await legacyBackup(dirs, characters, files)) });
      return { result, refreshes };
    };
    const note = { "config/note.toml": "x = 1\n" };

    expect(await counted("refresh-files", ["bea"], ["bea"], note)).toEqual({ result: { characters: [], skipped: ["bea"], restored: ["config/note.toml"], kept: [] }, refreshes: 1 });
    expect(await counted("refresh-nothing", ["bea"], ["bea"], note, async (dirs) => { await writeFile(join(dirs.config, "note.toml"), "mine\n"); }))
      .toEqual({ result: { characters: [], skipped: ["bea"], restored: [], kept: ["config/note.toml"] }, refreshes: 0 });
    expect(await counted("refresh-one", ["bea"], ["ada", "bea"], { ...note, "characters/ada.shore.tar": await exportOf("refresh-one-ada", "ada") }))
      .toEqual({ result: { characters: ["ada"], skipped: ["bea"], restored: ["config/note.toml"], kept: [] }, refreshes: 1 });
  });

  test("a character that fails is the failure, and one that fails after others were restored says which were, keeping the kind of failure", async () => {
    const dirs = await root("legacy-later");
    const ada = await exportOf("legacy-later-ada", "ada");
    const misnamed = spooling(dirs, new Set(), "desktop");
    expect(await refusalOf(importArchive(misnamed, { transfer: await uploaded(misnamed, await legacyBackup(dirs, ["bea"], { "characters/bea.shore.tar": ada })) })))
      .toBe("invalid_request: Backup lists character bea, but archive contains ada");
    expect(await refusalOf(importArchive(misnamed, { transfer: await uploaded(misnamed, await legacyBackup(dirs, ["ada", "bea"], { "characters/ada.shore.tar": ada, "characters/bea.shore.tar": ada })) })))
      .toBe("invalid_request: Restored ada, then bea failed: Backup lists character bea, but archive contains ada");
    expect(existsSync(join(dirs.config, "characters", "ada"))).toBe(true);

    const other = await root("legacy-later-refresh");
    let installs = 0;
    const refusing: ArchiveContext = { ...spooling(other, new Set(), "desktop"), refreshDiscovery: async () => { installs += 1; if (installs === 2) throw new Error("refresh failed"); } };
    expect(await refusalOf(importArchive(refusing, { transfer: await uploaded(refusing, await legacyBackup(other, ["ada", "bea"], { "characters/ada.shore.tar": ada, "characters/bea.shore.tar": await exportOf("legacy-later-bea", "bea") })) })))
      .toBe("internal_error: Restored ada, then bea failed: refresh failed");
  });
});

describe("full backups", () => {
  test("restoring one brings missing data folders and stored keys, private, keeps what is there, reads its database without leaving a log beside it, and leaves nothing open", async () => {
    const source = await root("tree-source");
    await seedCharacter(source, "ada", "x");
    await mkdir(join(source.data, "plugins"), { recursive: true });
    await writeFile(join(source.data, "provider_secrets.json"), "{}", { mode: 0o644 });
    const sending = spooling(source, new Set(["ada"]), "laptop");
    const bytes = await download(sending, (await exportBackup(sending, { include_secrets: true })).transfer);

    const fresh = await root("tree-fresh");
    const spool = join(fresh.cache, "archive-transfers");
    const beside: string[] = [];
    const open: number[] = [];
    const receiving: ArchiveContext = {
      ...spooling(fresh, new Set(), "desktop"),
      withSnapshot: async (run) => {
        const [transfer = ""] = await readdir(spool);
        for (const stage of await readdir(join(spool, transfer))) {
          const data = await readdir(join(spool, transfer, stage, "data")).catch((): string[] => []);
          if (!data.includes("shore.db")) continue;
          beside.push(...data.filter((name) => name.startsWith("shore.db")));
          open.push(handlesUnder(join(spool, transfer, stage, "data")));
        }
        return await run();
      },
    };
    expect(await importArchive(receiving, { transfer: await uploaded(receiving, bytes) })).toEqual({ characters: ["ada"], skipped: [], restored: ["data/provider_secrets.json"], kept: [] });
    expect([beside, open]).toEqual([["shore.db"], [0]]);
    expect([existsSync(join(fresh.data, "plugins")), existsSync(join(fresh.data, "preferences"))]).toEqual([true, false]);
    expect((await stat(join(fresh.data, "provider_secrets.json"))).mode & 0o777).toBe(0o600);
    expect(handlesUnder(fresh.cache)).toBe(0);

    const kept = await root("tree-kept");
    await mkdir(join(kept.data, "plugins"), { recursive: true });
    await writeFile(join(kept.data, "provider_secrets.json"), "mine");
    const keeping = spooling(kept, new Set(), "desktop");
    expect(await importArchive(keeping, { transfer: await uploaded(keeping, bytes) })).toEqual({ characters: ["ada"], skipped: [], restored: [], kept: ["data/provider_secrets.json"] });
    expect(await readFile(join(kept.data, "provider_secrets.json"), "utf8")).toBe("mine");
  });

  test("one without its database is refused", async () => {
    const dirs = await root("tree-no-database");
    const receiving = spooling(dirs, new Set(), "desktop");
    const manifest = JSON.stringify({ format: "shore-backup", version: 2, created_at: "2026-10-20T00:00:00Z", characters: [], source: { data: "/data", cache: "/cache" }, entries: [], database: { bytes: 0, block_bytes: 16384, blocks: [] } });
    const archive = await packed(dirs, { "manifest.json": manifest });
    expect(await refusalOf(importArchive(receiving, { transfer: await uploaded(receiving, await readFile(archive)) }))).toBe("invalid_request: Backup is missing data/shore.db");
  });
});
