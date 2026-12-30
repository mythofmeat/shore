import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseApp, launch, read, type Read } from "../src/open_with.ts";

const LISTING = "Default application for “text/markdown”: neovide.desktop\nRegistered applications:\n\tneovide.desktop\n\torg.kde.kate.desktop\nRecommended applications:\n\tneovide.desktop\n";
const PATH = "/tmp/shore-x/message.md";

function desktop(answers: Record<string, string>, listing: string | null = LISTING): { run: Read; asked: string[][] } {
  const asked: string[][] = [];
  const run: Read = async (command, args) => {
    if (command === "gio") {
      expect(args).toEqual(["mime", "text/markdown"]);
      if (listing === null) throw new Error("gio: not found");
      return listing;
    }
    expect([command, args[0]]).toEqual(["gdbus", "call"]);
    asked.push(args);
    const answer = answers[args[args.indexOf("--dest") + 1]?.replace("org.freedesktop.impl.portal.desktop.", "") ?? ""];
    if (answer === undefined) throw new Error("ServiceUnknown");
    return answer;
  };
  return { run, asked };
}

test("the desktop's own dialog offers every app for text, the usual one marked, and says which was chosen", async () => {
  const { run, asked } = desktop({ kde: "(uint32 0, {'activation_token': <'kwin-2'>, 'choice': <'org.kde.kate'>})\n" });
  expect(await chooseApp(PATH, "KDE", run)).toEqual({ app: "org.kde.kate", token: "kwin-2" });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.slice(0, -5)).toEqual([
    "call", "--session", "--timeout", "86400", "--dest", "org.freedesktop.impl.portal.desktop.kde", "--object-path", "/org/freedesktop/portal/desktop",
    "--method", "org.freedesktop.impl.portal.AppChooser.ChooseApplication",
  ]);
  expect(asked[0]?.at(-5)).toMatch(/^\/org\/freedesktop\/portal\/desktop\/request\/shore\/\d+$/);
  expect(asked[0]?.slice(-4)).toEqual(["", "", "@as ['neovide', 'org.kde.kate']", "{'content_type': <'text/markdown'>, 'filename': <'message.md'>, 'last_choice': <'neovide'>}"]);
});

test("cancelling the dialog chooses nothing, and asks no other desktop", async () => {
  const { run, asked } = desktop({ kde: "(uint32 1, @a{sv} {})\n", gtk: "(uint32 0, {'choice': <'neovide'>})\n" });
  expect([await chooseApp(PATH, "KDE", run), asked.length]).toEqual([null, 1]);
});

test("a desktop without a dialog of its own shows GTK's, and with neither there is no choice to make", async () => {
  const { run, asked } = desktop({ gtk: "(uint32 0, {'choice': <'neovide'>})\n" });
  expect(await chooseApp(PATH, "ubuntu:GNOME", run)).toEqual({ app: "neovide", token: "" });
  expect(asked.map((args) => args[5])).toEqual(["ubuntu", "gnome", "gtk"].map((name) => `org.freedesktop.impl.portal.desktop.${name}`));
  const none = desktop({});
  expect([await chooseApp(PATH, "", none.run), none.asked.length]).toEqual([undefined, 1]);
});

test("confirming without choosing takes the usual app, or none where there is no usual one", async () => {
  const answer = "(uint32 0, {'activation_token': <''>, 'choice': <''>})\n";
  expect(await chooseApp(PATH, "KDE", desktop({ kde: answer }).run)).toEqual({ app: "neovide", token: "" });
  const unlisted = desktop({ kde: answer }, null);
  expect(await chooseApp("/tmp/it's.md", "KDE", unlisted.run)).toBeUndefined();
  expect(unlisted.asked[0]?.slice(-2)).toEqual(["@as []", "{'content_type': <'text/markdown'>, 'filename': <'it\\'s.md'>}"]);
});

test("read gives what a command prints, and fails when it does", async () => {
  expect(await read("echo", ["hello"])).toBe("hello\n");
  await expect(read("false", [])).rejects.toThrow();
});

const path = process.env["PATH"] ?? "";
let folder = "";
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "shore-open-with-")); });
afterEach(() => {
  process.env["PATH"] = path;
  rmSync(folder, { recursive: true, force: true });
});

test("launch starts the chosen app on the file, and says so when it can't", async () => {
  const command = join(folder, "gtk-launch");
  writeFileSync(command, `#!/bin/sh\necho "$1|$2|$XDG_ACTIVATION_TOKEN" > "${folder}/started"\n[ "$1" != missing ] || exit 2\n`);
  chmodSync(command, 0o755);
  process.env["PATH"] = `${folder}:${path}`;
  await launch({ app: "org.kde.kate", token: "kwin-2" }, PATH);
  expect(readFileSync(join(folder, "started"), "utf8")).toBe(`org.kde.kate|${PATH}|kwin-2\n`);
  await expect(launch({ app: "missing", token: "" }, PATH)).rejects.toThrow("gtk-launch missing exited with 2");
  process.env["PATH"] = folder;
  rmSync(command);
  await expect(launch({ app: "org.kde.kate", token: "" }, PATH)).rejects.toThrow("gtk-launch");
});
