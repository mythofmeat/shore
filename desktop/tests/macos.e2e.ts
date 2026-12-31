import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCharacter, electronCommand, exited, expect, signIn, test } from "./fixtures.ts";

test("the menu bar has macOS's own menus, with Shore's commands in them", async ({ launch }) => {
  const { app } = await launch();
  const menus = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => [item.label, item.submenu?.items.map((entry) => entry.label).filter((label) => label !== "")]));
  expect(menus?.map(([label]) => label)).toEqual(["Shore", "File", "Edit", "View", "Window"]);
  expect(menus?.[0]?.[1]).toEqual(["About Shore", "Settings…", "Change Server Address…", "Services", "Hide Shore", "Hide Others", "Show All", "Quit Shore"]);
  expect(menus?.[1]?.[1]).toEqual(["Close Window"]);
  expect(menus?.[3]?.[1]?.[0]).toBe("Reload");
});

test("closing keeps Shore in the Dock, which brings the window back, and quitting ends it", async ({ launch, profile }) => {
  const { app, page } = await launch();
  await expect(page.getByLabel("Address")).toBeVisible();
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => ({ visible: window.isVisible(), fullScreen: window.isFullScreen() })));
  const close = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  await close();
  await expect.poll(windows).toEqual([{ visible: false, fullScreen: false }]);
  await app.evaluate(({ app }) => { app.emit("activate"); });
  await expect.poll(windows).toEqual([{ visible: true, fullScreen: false }]);

  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setFullScreen(true); });
  await expect.poll(windows).toEqual([{ visible: true, fullScreen: true }]);
  await close();
  await expect.poll(windows).toEqual([{ visible: false, fullScreen: false }]);

  const { command, args, env } = electronCommand(profile);
  const second = spawn(command, args, { env, stdio: "ignore" });
  expect(await exited(second)).toBe(0);
  await expect.poll(windows).toEqual([{ visible: true, fullScreen: false }]);

  const quit = exited(app.process());
  await app.evaluate(({ app }) => { setTimeout(() => { app.quit(); }, 0); });
  expect(await quit).toBe(0);
});

test("the page's notifications go to the main process, and the Dock badge follows the unread count", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await app.evaluate(({ ipcMain }) => {
    const posted: unknown[][] = [];
    Object.assign(globalThis, { posted });
    ipcMain.removeAllListeners("page:notify");
    ipcMain.on("page:notify", (_event, ...args: unknown[]) => { posted.push(args); });
  });
  expect(await page.evaluate(async () => [Notification.permission, await Notification.requestPermission()])).toEqual(["granted", "granted"]);
  await page.evaluate(() => { new Notification("Nova", { body: "hello" }).close(); });
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { posted: unknown[][] }).posted)).toEqual([["Nova", "hello"]]);

  const badge = () => app.evaluate(({ app }) => app.dock?.getBadge());
  await page.evaluate(() => { document.title = "(3) Nova · Shore"; });
  await expect.poll(badge).toBe("3");
  await page.evaluate(() => { document.title = "Nova · Shore"; });
  await expect.poll(badge).toBe("");
});

test("Cmd+G asks for an app and opens the message box in it, and a save there comes back to the box", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await signIn(page);
  await createCharacter(page, "Inkwell");
  const choose = (...filePaths: string[]) => app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async (...asked: unknown[]) => { Object.assign(globalThis, { asked: asked.at(-1) }); return { canceled: chosen.length === 0, filePaths: chosen }; };
  }, filePaths);
  const files = async () => (await readdir(tmpdir())).filter((name) => /^shore-\w{6}$/.test(name));
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("a first thought");
  await choose();
  await box.press("Meta+g");
  await expect.poll(() => app.evaluate(() => (globalThis as { asked?: unknown }).asked)).toEqual({ defaultPath: "/Applications", properties: ["openFile"], filters: [{ name: "Applications", extensions: ["app"] }] });
  await expect.poll(files).toEqual([]);

  await choose("/System/Applications/TextEdit.app");
  try {
    await box.press("Meta+g");
    await expect.poll(() => spawnSync("/usr/bin/pgrep", ["-x", "TextEdit"]).status).toBe(0);
    const file = join(tmpdir(), (await files())[0] ?? "", "message.md");
    expect(await readFile(file, "utf8")).toBe("a first thought\n");
    await writeFile(file, "and a second\n");
    await expect(box).toHaveValue("and a second");
  } finally {
    spawnSync("/usr/bin/pkill", ["-x", "TextEdit"]);
  }
});
