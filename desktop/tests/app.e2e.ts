import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { connected, createCharacter, electronCommand, exited, expect, signIn, test } from "./fixtures.ts";

async function closedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  return port;
}

async function chooseInMenu(app: ElectronApplication, label: string): Promise<void> {
  await app.evaluate(({ Menu }, wanted) => {
    Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? []).find((item) => item.label === wanted)?.click();
  }, label);
}

function isRunning(pid: number): boolean {
  try { return process.kill(pid, 0); } catch { return false; }
}

async function endRestartedApp(profile: string): Promise<void> {
  const holder = await readlink(join(profile, "shore-desktop", "SingletonLock")).catch(() => "");
  const pid = Number(holder.split("-").at(-1));
  if (pid === 0 || !isRunning(pid)) return;
  process.kill(pid);
  await expect.poll(() => isRunning(pid)).toBe(false);
}

test("first run asks for the daemon's address, then stays signed in", async ({ daemon, launch }) => {
  const first = await launch();
  const address = first.page.getByLabel("Address");
  await expect(address).toBeFocused();
  expect(await first.page.evaluate(() => ["shoreDesktop" in window, Notification.permission])).toEqual([true, "denied"]);
  expect(await first.page.evaluate(() => document.fonts.check("14px Geist"))).toBe(true);
  await address.fill("ftp://example.com");
  await first.page.getByRole("button", { name: "Continue" }).click();
  await expect(first.page.getByRole("alert")).toHaveText("Use an http:// or https:// address.");
  await address.fill(`127.0.0.1:${String(daemon.port)}`);
  await first.page.getByRole("button", { name: "Continue" }).click();
  await signIn(first.page);
  expect(await first.page.evaluate(() => "shoreDesktop" in window)).toBe(false);
  expect((await first.settings()).address).toBe(daemon.origin);
  await first.app.close();

  const second = await launch();
  await connected(second.page);
  expect(new URL(second.page.url()).origin).toBe(daemon.origin);
});

test("chats through the app, and the window title follows the conversation", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await signIn(page);
  await createCharacter(page, "Nova");
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("hello from the desktop app");
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("hello from the desktop app");
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle())).toBe("main · Nova");
});

test("right-clicking selected reply text offers Quote, which puts it in the message box", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await signIn(page);
  await createCharacter(page, "Quill");
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("quote me please");
  await box.press("Enter");
  const reply = page.locator("article.message.assistant .prose p").last();
  await expect(reply).toContainText("quote me please");
  await app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (this: Electron.Menu) { (globalThis as { shown?: Electron.Menu }).shown = this; };
  });
  const shown = () => app.evaluate(() => (globalThis as { shown?: Electron.Menu }).shown?.items.map((item) => item.label || item.role) ?? []);
  await reply.click({ clickCount: 3 });
  await reply.click({ button: "right" });
  await expect.poll(shown).toEqual(["Copy", "Quote"]);
  await app.evaluate(() => { (globalThis as { shown?: Electron.Menu }).shown?.items.find((item) => item.label === "Quote")?.click(); });
  await expect(box).toHaveValue(/^> Answer \d+: quote me please\n\n$/);
  await expect(box).toBeFocused();
});

test("Ctrl+G asks which app to open the message box in, and each save there comes back to the box, or to the message being edited", async ({ daemon, launch, profile }) => {
  const bin = join(profile, "bin");
  const answer = join(profile, "answer");
  await mkdir(bin);
  await Promise.all(Object.entries({
    gio: "exit 1",
    gdbus: `echo asked >> "${profile}/asked"; cat "${answer}"`,
    "gtk-launch": `[ "$1" = ink ] || exit 2; echo "$2" >> "${profile}/opened"`,
  }).map(([name, script]) => writeFile(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })));
  const choose = (app: string) => writeFile(answer, `(uint32 0, {'choice': <'${app}'>})\n`);
  const lines = async (name: string) => (await readFile(join(profile, name), "utf8").catch(() => "")).split("\n").slice(0, -1);
  const { app, page } = await launch({ address: daemon.origin, env: { PATH: `${bin}:${process.env["PATH"] ?? ""}` } });
  await signIn(page);
  await createCharacter(page, "Inkwell");
  await choose("ink");
  const opened = async (count: number): Promise<string> => {
    await expect.poll(async () => (await lines("opened")).length).toBe(count);
    return (await lines("opened")).at(-1) ?? "";
  };
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("a first thought");
  await box.press("Control+g");
  const draft = await opened(1);
  expect(await readFile(draft, "utf8")).toBe("a first thought\n");
  await writeFile(draft, "a first thought\n\nand a second\n");
  await expect(box).toHaveValue("a first thought\n\nand a second");
  await page.reload();
  await expect(box).toHaveValue("a first thought\n\nand a second");
  await writeFile(draft, "after a reload\n");
  await expect(box).toHaveValue("after a reload");
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("after a reload");
  await expect(box).toHaveValue("");

  await box.press("ArrowUp");
  const editing = page.getByLabel("Edit message", { exact: true });
  await expect(editing).toBeFocused();
  await editing.press("Control+g");
  const message = await opened(2);
  expect(await readFile(message, "utf8")).toBe("after a reload\n");
  await writeFile(message, "after an edit\n");
  await expect(editing).toHaveValue("after an edit");
  await expect(box).toHaveValue("");

  const left = async () => (await readdir(tmpdir())).filter((name) => /^shore-\w{6}$/.test(name)).length;
  const before = await left();
  await choose("gone");
  await editing.press("Control+g");
  await expect(page.getByText("Failed to open your editor: gtk-launch gone exited with 2")).toBeVisible();
  await writeFile(answer, "(uint32 1, @a{sv} {})\n");
  await editing.press("Control+g");
  await expect.poll(async () => (await lines("asked")).length).toBe(4);
  await expect.poll(left).toBe(before);
  expect(await lines("opened")).toEqual([draft, message]);

  await rm(answer);
  await app.evaluate(({ shell }) => { shell.openPath = async (path: string) => { Object.assign(globalThis, { usual: path }); return ""; }; });
  await editing.press("Control+g");
  const usual = () => app.evaluate(() => (globalThis as { usual?: string }).usual ?? "");
  await expect.poll(usual).toMatch(/message\.md$/);
  expect(await readFile(await usual(), "utf8")).toBe("after an edit\n");
  await app.close();
  expect([existsSync(draft), existsSync(message)]).toEqual([false, false]);
});

test("right-clicking a thread opens the page's own menu, with no native menu on top of it", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await signIn(page);
  await createCharacter(page, "Sable");
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("hello");
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("hello");
  await app.evaluate(({ webContents }) => {
    const seen = { count: 0 };
    Object.assign(globalThis, { nativeMenus: seen });
    for (const contents of webContents.getAllWebContents()) contents.on("context-menu", () => { seen.count += 1; });
  });
  const nativeMenus = async () => await app.evaluate(() => (globalThis as unknown as { nativeMenus: { count: number } }).nativeMenus.count);

  await page.getByRole("navigation", { name: "Sable threads" }).locator(".thread-row .sidebar-item").click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Options for main" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Options for main" })).toBeHidden();
  expect(await nativeMenus()).toBe(0);

  await page.locator("article.message.assistant .message-body").last().click({ button: "right" });
  await expect.poll(nativeMenus).toBe(1);
});

test("plain HTTP to another host still gets a secure context and notifications", async ({ daemon, launch, profile }) => {
  const { app, page } = await launch({ address: `http://shore.test:${String(daemon.port)}` });
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => [isSecureContext, Notification.permission])).toEqual([true, "granted"]);
  expect(await page.evaluate(() => Notification.requestPermission())).toBe("granted");
  await signIn(page);

  const asked: string[] = [];
  const server = createHttpServer((request, response) => {
    asked.push(`${request.headers.host ?? ""}${request.url ?? ""}`);
    response.writeHead(200, { "content-type": "text/html" }).end("<script>if (location.pathname === '/') fetch(`/${isSecureContext}/${Notification.permission}`)</script>");
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const other = `shore.test:${String((server.address() as AddressInfo).port)}`;
  try {
    await chooseInMenu(app, "Change Server Address…");
    await expect(page.getByLabel("Address")).toHaveValue(`http://shore.test:${String(daemon.port)}`);
    await page.getByLabel("Address").fill(other);
    const ended = exited(app.process());
    await page.getByRole("button", { name: "Continue" }).click().catch(() => {});
    expect(await ended).toBe(0);
    await expect.poll(() => asked).toContain(`${other}/true/granted`);
  } finally {
    await endRestartedApp(profile);
    server.close();
  }
});

test("links open in the system browser and the window stays on the daemon", async ({ daemon, launch }) => {
  const { app, page } = await launch({ address: daemon.origin });
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url: string) => { opened.push(url); };
  });
  await page.evaluate(() => {
    window.open("https://example.com/from-window-open");
    window.open("file:///etc/passwd");
    location.href = "https://example.org/from-navigation";
  });
  await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(["https://example.com/from-window-open", "https://example.org/from-navigation"]);
  expect(app.windows()).toHaveLength(1);
  expect(new URL(page.url()).origin).toBe(daemon.origin);
});

test("an unreachable daemon explains itself, retries, and the address can change", async ({ daemon, launch }) => {
  const port = await closedPort();
  const { page, settings } = await launch({ address: `127.0.0.1:${String(port)}` });
  await expect(page.getByRole("heading", { name: "Connection refused" })).toBeVisible();
  await expect(page.getByText(`http://127.0.0.1:${String(port)}`, { exact: true })).toBeVisible();
  await expect(page.getByText(/^Retrying in [12]s$/)).toBeVisible();
  await expect(page.getByText(/^Retrying in (?:10|[6-9])s$/)).toBeVisible();
  await page.getByRole("button", { name: "Change address" }).click();
  await expect(page.getByLabel("Address")).toHaveValue(`http://127.0.0.1:${String(port)}`);
  await page.getByLabel("Address").fill(daemon.origin);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  expect((await settings()).address).toBe(daemon.origin);
});

test("a port that answers without speaking HTTP is recognized as not being Shore's listener", async ({ launch }) => {
  const server = createTcpServer((socket) => { socket.end(`${JSON.stringify({ type: "hello", v: 1, server_name: "shore-daemon", characters: [] })}\n`); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  try {
    const { page } = await launch({ address: `127.0.0.1:${String((server.address() as AddressInfo).port)}` });
    await expect(page.getByRole("heading", { name: "Not a Shore server" })).toBeVisible();
  } finally {
    server.close();
  }
});

test("a starting daemon and a redirect elsewhere are explained", async ({ daemon, launch }) => {
  let redirect = false;
  const server = createHttpServer((_request, response) => {
    if (redirect) response.writeHead(302, { location: `${daemon.origin}/elsewhere` }).end();
    else response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "unavailable", message: "The daemon is not ready" }));
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  try {
    const { page, settings } = await launch({ address: `127.0.0.1:${String((server.address() as AddressInfo).port)}` });
    await expect(page.getByRole("heading", { name: "Shore is starting up" })).toBeVisible();
    redirect = true;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "Server redirects to another address" })).toBeVisible();
    await expect(page.getByText(`${daemon.origin}/elsewhere`, { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Change address" }).click();
    await expect(page.getByLabel("Address")).toBeFocused();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: `Use ${daemon.origin}` }).click();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    expect((await settings()).address).toBe(daemon.origin);
  } finally {
    server.close();
  }
});

test("with Close to Tray off, closing the window ends the app", async ({ daemon, launch, profile }) => {
  await mkdir(join(profile, "shore-desktop"), { recursive: true });
  await writeFile(join(profile, "shore-desktop", "settings.json"), JSON.stringify({ address: daemon.origin, closeToTray: false }));
  const { app, page, settings } = await launch();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setSize(900, 700); });
  await chooseInMenu(app, "Zoom In");
  const ended = exited(app.process());
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); }).catch(() => {});
  expect(await ended).toBe(0);
  expect((await settings()).closeToTray).toBe(false);

  const next = await launch();
  await expect(next.page.getByLabel("Password", { exact: true })).toBeVisible();
  const left = () => next.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => [...window.getSize(), window.webContents.getZoomLevel()]));
  await expect.poll(left).toEqual([[900, 700, 0.5]]);
});

test("KWin draws the frame, closing keeps Shore running, and a notification click or second launch brings it back", async ({ daemon, launch, profile }) => {
  const { app, page, settings } = await launch({ address: daemon.origin });
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.setSize(900, 700);
    return { outer: window?.getBounds(), inner: window?.getContentBounds() };
  });
  expect(bounds.outer).toEqual(bounds.inner);
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible()));
  const close = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  await close();
  await expect.poll(visible).toEqual([false]);
  expect((await settings()).window).toMatchObject({ width: 900, height: 700, maximized: false });

  await app.evaluate(({ nativeImage, Tray }, path) => {
    const unread = nativeImage.createFromPath(path).toDataURL();
    const { setImage } = Tray.prototype;
    Tray.prototype.setImage = function (this: Electron.Tray, image: Electron.NativeImage) {
      Object.assign(globalThis, { tray: this, marked: image.toDataURL() === unread });
      setImage.call(this, image);
    };
  }, join(import.meta.dirname, "..", "assets", "tray-unread.png"));
  const marked = () => app.evaluate(() => (globalThis as { marked?: boolean }).marked);
  await page.evaluate(() => { document.title = "(1) Nova · Shore"; });
  await expect.poll(marked).toBe(true);
  await app.evaluate(() => { (globalThis as { tray?: Electron.Tray }).tray?.emit("click"); });
  await expect.poll(visible).toEqual([true]);
  await page.evaluate(() => { document.title = "Nova · Shore"; });
  await expect.poll(marked).toBe(false);
  await close();
  await expect.poll(visible).toEqual([false]);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript("window.focus()", true));
  await expect.poll(visible).toEqual([true]);
  await close();
  await expect.poll(visible).toEqual([false]);

  const { command, args, env } = electronCommand(profile);
  const second = spawn(command, args, { env, stdio: "ignore" });
  expect(await exited(second)).toBe(0);
  await expect.poll(visible).toEqual([true]);
});
