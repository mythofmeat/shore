import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, session, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent, type NativeImage } from "electron";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { externalUrl, needsSecureOverride, parseAddress, sameOrigin } from "./address.ts";
import { describeHttpFailure, describeLoadFailure, retryDelay, type Failure } from "./failure.ts";
import { applicationMenuTemplate, contextMenuTemplate, trayMenuTemplate, type MenuActions } from "./menus.ts";
import { dockBadge, notificationArgs, OSASCRIPT } from "./notify.ts";
import { chooseApp, launch, read } from "./open_with.ts";
import { readSettings, writeSettings, ZOOM_LIMIT, type Settings } from "./settings.ts";
import { textFile, type TextFile } from "./text_file.ts";
import { unreadCount } from "./title.ts";

const MAC = process.platform === "darwin";
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const SHELL_PAGE = join(ROOT, "shell", "shell.html");
const ICON = join(ROOT, "assets", "shore.png");
const TRAY_ICON = join(ROOT, "assets", "tray.png");
const TRAY_UNREAD_ICON = join(ROOT, "assets", "tray-unread.png");
const TRAY_TEMPLATE = join(ROOT, "assets", "tray-template.png");
const TRAY_UNREAD_TEMPLATE = join(ROOT, "assets", "tray-unread-template.png");
const ADDRESS_FLAG = "--address=";
const PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write", "fullscreen"]);
const ERR_ABORTED = -3;

async function openInChosenApp(path: string, window: BrowserWindow): Promise<boolean> {
  if (MAC) {
    const { filePaths: [chosen] } = await dialog.showOpenDialog(window, { defaultPath: "/Applications", properties: ["openFile"], filters: [{ name: "Applications", extensions: ["app"] }] });
    if (chosen === undefined) return false;
    await read("/usr/bin/open", ["-a", chosen, path]);
    return true;
  }
  const choice = await chooseApp(path, process.env["XDG_CURRENT_DESKTOP"] ?? "", read);
  if (choice === null) return false;
  if (choice === undefined) {
    const failure = await shell.openPath(path);
    if (failure !== "") throw new Error(failure);
  } else {
    await launch(choice, path);
  }
  return true;
}

function trayImage(unread: boolean): NativeImage {
  if (!MAC) return nativeImage.createFromPath(unread ? TRAY_UNREAD_ICON : TRAY_ICON);
  const image = nativeImage.createFromPath(unread ? TRAY_UNREAD_TEMPLATE : TRAY_TEMPLATE);
  image.setTemplateImage(true);
  return image;
}

class Desktop {
  #settings: Settings;
  #address: string | null;
  #window: BrowserWindow | null = null;
  #tray: Tray | null = null;
  #quitting = false;
  #navigation = 0;
  #attempt = 0;
  #unread = false;
  #quotable = false;
  readonly #textFiles = new Set<TextFile>();
  readonly #secureOrigin: string | null;

  constructor(readonly settingsPath: string) {
    this.#settings = readSettings(settingsPath);
    this.#address = this.#settings.address;
    const requested = process.argv.find((arg) => arg.startsWith(ADDRESS_FLAG));
    if (requested !== undefined) {
      const parsed = parseAddress(requested.slice(ADDRESS_FLAG.length));
      if (parsed.ok) this.#address = parsed.origin;
      else console.error(`shore-desktop: ${parsed.message}`);
    }
    const address = this.#address;
    this.#secureOrigin = address !== null && needsSecureOverride(address) ? address : null;
    if (this.#secureOrigin !== null) app.commandLine.appendSwitch("unsafely-treat-insecure-origin-as-secure", this.#secureOrigin);
  }

  start(): void {
    app.on("second-instance", () => { this.#show(); });
    app.on("activate", () => { this.#show(); });
    app.on("before-quit", () => { this.#quitting = true; });
    app.on("will-quit", () => { for (const file of this.#textFiles) file.close(); });
    ipcMain.handle("shell:connect", (event, input: unknown) => this.#connect(event, input));
    ipcMain.on("shell:cancel", (event) => { if (this.#fromShell(event) && this.#address !== null) this.#showDaemon(); });
    ipcMain.on("shell:retry", (event) => { if (this.#fromShell(event)) this.#showDaemon(); });
    ipcMain.on("shell:edit", (event) => { if (this.#fromShell(event)) this.#showConnect(); });
    ipcMain.on("page:focus", (event) => { if (this.#onDaemon(event.senderFrame?.url ?? "")) this.#show(); });
    ipcMain.on("page:quote-ready", (event) => { if (this.#onDaemon(event.senderFrame?.url ?? "")) this.#quotable = true; });
    ipcMain.on("page:quote-unready", (event) => { if (this.#onDaemon(event.senderFrame?.url ?? "")) this.#quotable = false; });
    ipcMain.handle("page:edit-text", (event, id: unknown, text: unknown) => this.#editText(event, id, text));
    ipcMain.on("page:notify", (event, title: unknown, body: unknown) => {
      if (this.#onDaemon(event.senderFrame?.url ?? "")) this.#notify(title, body);
    });
    void app.whenReady().then(() => { this.#ready(); });
  }

  #ready(): void {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
      callback(PERMISSIONS.has(permission) && this.#onDaemon(details.requestingUrl));
    });
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => PERMISSIONS.has(permission) && this.#onDaemon(origin));
    this.#tray = this.#createTray();
    this.#refreshMenus();
    this.#window = this.#createWindow();
    this.#showDaemon();
  }

  readonly #menuActions: MenuActions = {
    show: () => { this.#show(); },
    changeAddress: () => { this.#show(); this.#showConnect(); },
    openSettings: () => {
      this.#show();
      const contents = this.#window?.webContents;
      if (contents !== undefined && this.#onDaemon(contents.getURL())) contents.send("page:open-settings");
    },
    reload: () => { this.#reload(); },
    setCloseToTray: (enabled) => { this.#save({ closeToTray: enabled }); this.#refreshMenus(); },
    zoom: (step) => { this.#zoom(step); },
    quit: () => { app.quit(); },
  };

  #refreshMenus(): void {
    Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(this.#settings.closeToTray, this.#menuActions, MAC)));
    this.#tray?.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(this.#settings.closeToTray, this.#menuActions, MAC)));
  }

  #createWindow(): BrowserWindow {
    const { width, height, x, y, maximized } = this.#settings.window;
    const window = new BrowserWindow({
      width, height, ...(x === undefined || y === undefined ? {} : { x, y }), minWidth: 360, minHeight: 420, title: "Shore", icon: ICON, backgroundColor: "#111214", autoHideMenuBar: true,
      webPreferences: { preload: join(ROOT, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, spellcheck: true },
    });
    if (maximized) window.maximize();
    const contents = window.webContents;
    contents.setWindowOpenHandler(({ url }) => { this.#openExternal(url); return { action: "deny" }; });
    contents.on("will-navigate", (event) => {
      if (this.#onDaemon(event.url) || this.#isShell(event.url)) return;
      event.preventDefault();
      this.#openExternal(event.url);
    });
    contents.on("will-redirect", (event) => {
      if (this.#onDaemon(event.url)) return;
      event.preventDefault();
      if (event.isMainFrame) {
        const parsed = parseAddress(event.url);
        this.#failAfterLoad({
          title: "Server redirects to another address",
          detail: `This address redirected to ${event.url}. Switch to that address if it is your Shore server.`,
          retryable: false,
          ...(parsed.ok ? { redirect: parsed.origin } : {}),
        });
      }
    });
    contents.on("did-fail-load", (_event, code, description, url, mainFrame) => {
      if (mainFrame && code !== ERR_ABORTED && this.#onDaemon(url)) this.#failAfterLoad(describeLoadFailure(description));
    });
    contents.on("did-navigate", (_event, url, status) => {
      this.#quotable = false;
      if (!this.#onDaemon(url)) return;
      if (status >= 400) { this.#showFailure(describeHttpFailure(status)); return; }
      this.#attempt = 0;
      contents.setZoomLevel(this.#settings.zoom);
      contents.navigationHistory.clear();
    });
    contents.on("render-process-gone", (_event, details) => {
      if (details.reason !== "clean-exit") this.#showFailure({ title: "Shore closed unexpectedly", detail: "The page stopped responding. Click Try again to reload.", retryable: false });
    });
    contents.on("zoom-changed", (_event, direction) => { this.#zoom(direction === "in" ? 1 : -1); });
    contents.on("page-title-updated", (_event, title) => { this.#updateUnread(title); });
    contents.on("context-menu", (_event, params) => {
      const template = contextMenuTemplate(params, {
        replaceMisspelling: (word) => { contents.replaceMisspelling(word); },
        addToDictionary: (word) => { contents.session.addWordToSpellCheckerDictionary(word); },
        openExternal: (url) => { this.#openExternal(url); },
        copyText: (text) => { clipboard.writeText(text); },
        copyImage: () => { contents.copyImageAt(params.x, params.y); },
        saveImage: (url) => { contents.downloadURL(url); },
        quote: () => { contents.send("page:quote"); },
      }, this.#quotable && this.#onDaemon(contents.getURL()));
      if (template.length > 0) Menu.buildFromTemplate(template).popup({ window });
    });
    window.on("close", (event) => {
      const bounds = window.getNormalBounds();
      this.#save({ window: { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, maximized: window.isMaximized() } });
      if (this.#quitting || (!MAC && (!this.#settings.closeToTray || this.#tray === null))) return;
      event.preventDefault();
      if (MAC && window.isFullScreen()) {
        window.once("leave-full-screen", () => { window.hide(); });
        window.setFullScreen(false);
      } else {
        window.hide();
      }
    });
    window.on("closed", () => { this.#window = null; });
    return window;
  }

  #createTray(): Tray | null {
    try {
      const tray = new Tray(trayImage(false));
      tray.setToolTip("Shore");
      if (!MAC) tray.on("click", () => { this.#toggle(); });
      return tray;
    } catch (error) {
      console.error("shore-desktop: system tray unavailable; closing the window will quit", error);
      return null;
    }
  }

  #updateUnread(title: string): void {
    const count = unreadCount(title);
    if (MAC) app.dock?.setBadge(dockBadge(count));
    const tray = this.#tray;
    if (tray === null) return;
    tray.setToolTip(title);
    const unread = count > 0;
    if (unread === this.#unread) return;
    this.#unread = unread;
    tray.setImage(trayImage(unread));
  }

  #notify(title: unknown, body: unknown): void {
    if (!MAC || typeof title !== "string" || typeof body !== "string") return;
    execFile(OSASCRIPT, notificationArgs(title, body), (error) => { if (error !== null) console.error("shore-desktop: failed to send notification", error); });
    if (this.#window?.isFocused() !== true) app.dock?.bounce("informational");
  }

  #show(): void {
    const window = this.#window;
    if (window === null) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  #toggle(): void {
    if (this.#window?.isVisible() === true && !this.#window.isMinimized()) this.#window.hide();
    else this.#show();
  }

  #showDaemon(): void {
    const address = this.#address;
    const contents = this.#window?.webContents;
    if (address === null) { this.#showConnect(); return; }
    if (contents === undefined) return;
    this.#navigation += 1;
    const navigation = this.#navigation;
    void (async () => {
      if (!this.#onDaemon(contents.getURL())) await contents.loadFile(SHELL_PAGE, { query: { view: "connecting", address } }).catch(() => {});
      if (navigation === this.#navigation) await contents.loadURL(`${address}/`).catch(() => {});
    })();
  }

  #showShell(query: Record<string, string>): void {
    this.#navigation += 1;
    this.#window?.loadFile(SHELL_PAGE, { query }).catch(() => {});
  }

  #showConnect(): void {
    this.#showShell({ view: "connect", address: this.#address ?? "", ...(this.#address === null ? {} : { canCancel: "1" }) });
  }

  #failAfterLoad(failure: Failure): void {
    const navigation = this.#navigation;
    this.#window?.webContents.once("did-stop-loading", () => { if (navigation === this.#navigation) this.#showFailure(failure); });
  }

  #showFailure(failure: Failure): void {
    this.#attempt += 1;
    this.#showShell({
      view: "unreachable",
      address: this.#address ?? "",
      title: failure.title,
      detail: failure.detail,
      ...(failure.retryable === false ? {} : { retry: String(retryDelay(this.#attempt)) }),
      ...(failure.redirect === undefined ? {} : { redirect: failure.redirect }),
    });
  }

  #reload(): void {
    const contents = this.#window?.webContents;
    if (contents === undefined || !this.#onDaemon(contents.getURL())) { this.#showDaemon(); return; }
    this.#navigation += 1;
    contents.reload();
  }

  #zoom(step: -1 | 0 | 1): void {
    const contents = this.#window?.webContents;
    if (contents === undefined) return;
    const level = step === 0 ? 0 : Math.min(ZOOM_LIMIT, Math.max(-ZOOM_LIMIT, contents.getZoomLevel() + step / 2));
    contents.setZoomLevel(level);
    if (this.#onDaemon(contents.getURL())) this.#save({ zoom: level });
  }

  #connect(event: IpcMainInvokeEvent, input: unknown): string | null {
    if (!this.#fromShell(event) || typeof input !== "string") return "Server address can only be changed from the connection page.";
    const parsed = parseAddress(input);
    if (!parsed.ok) return parsed.message;
    this.#address = parsed.origin;
    this.#save({ address: parsed.origin });
    this.#attempt = 0;
    if (needsSecureOverride(parsed.origin) && parsed.origin !== this.#secureOrigin) {
      app.relaunch({ args: process.argv.slice(1).filter((arg) => !arg.startsWith(ADDRESS_FLAG)) });
      app.quit();
    } else {
      this.#showDaemon();
    }
    return null;
  }

  async #editText(event: IpcMainInvokeEvent, id: unknown, text: unknown): Promise<string | null> {
    const window = this.#window;
    if (window === null || !this.#onDaemon(event.senderFrame?.url ?? "") || typeof id !== "string" || typeof text !== "string") return "Text can only be edited from Shore.";
    const file = textFile(text, (edited) => {
      const contents = this.#window?.webContents;
      if (contents !== undefined && this.#onDaemon(contents.getURL())) contents.send("page:text-edited", id, edited);
    });
    this.#textFiles.add(file);
    let failure: string | null = null;
    try {
      if (await openInChosenApp(file.path, window)) return null;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    this.#textFiles.delete(file);
    file.close();
    return failure;
  }

  #openExternal(url: string): void {
    const target = externalUrl(url);
    if (target !== null) shell.openExternal(target).catch(() => {});
  }

  #onDaemon(url: string): boolean {
    return this.#address !== null && sameOrigin(url, this.#address);
  }

  #isShell(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "file:" && fileURLToPath(parsed) === SHELL_PAGE;
    } catch { return false; }
  }

  #fromShell(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const url = event.senderFrame?.url;
    return url !== undefined && this.#isShell(url);
  }

  #save(patch: Partial<Settings>): void {
    this.#settings = { ...this.#settings, ...patch };
    try { writeSettings(this.settingsPath, this.#settings); } catch (error) { console.error("shore-desktop: failed to save settings", error); }
  }
}

if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "shore-desktop"));
if (app.requestSingleInstanceLock()) new Desktop(join(app.getPath("userData"), "settings.json")).start();
else app.quit();
