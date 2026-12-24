import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "./bridge.ts";

declare const location: { readonly protocol: string; hash: string };
declare function dispatchEvent(event: Event): boolean;

if (location.protocol === "file:") {
  const bridge: DesktopBridge = {
    connect: (address) => ipcRenderer.invoke("shell:connect", address) as Promise<string | null>,
    cancel: () => { ipcRenderer.send("shell:cancel"); },
    retry: () => { ipcRenderer.send("shell:retry"); },
    edit: () => { ipcRenderer.send("shell:edit"); },
  };
  contextBridge.exposeInMainWorld("shoreDesktop", bridge);
} else {
  contextBridge.executeInMainWorld({
    func: (raise: () => void) => {
      const scope = globalThis as unknown as { focus(): void; __shoreDesktop?: boolean };
      scope.__shoreDesktop = true;
      const focus = scope.focus.bind(scope);
      scope.focus = () => { raise(); focus(); };
    },
    args: [() => { ipcRenderer.send("page:focus"); }],
  });
  contextBridge.executeInMainWorld({
    func: (edit: (id: string, text: string) => Promise<string | null>, listen: (edited: (id: string, text: string) => void) => void) => {
      (globalThis as { __shoreEditText?: typeof edit }).__shoreEditText = edit;
      listen((id, text) => { dispatchEvent(new CustomEvent("shore:text-edited", { detail: { id, text } })); });
    },
    args: [
      (id: string, text: string) => ipcRenderer.invoke("page:edit-text", id, text) as Promise<string | null>,
      (edited: (id: string, text: string) => void) => { ipcRenderer.on("page:text-edited", (_event, id: string, text: string) => { edited(id, text); }); },
    ],
  });
  if (process.platform === "darwin") {
    contextBridge.executeInMainWorld({
      func: (notify: (title: string, body: string) => void) => {
        class AppleScriptNotification {
          static readonly permission = "granted";
          static requestPermission(): Promise<string> { return Promise.resolve("granted"); }
          onclick: (() => void) | null = null;
          constructor(title: string, options?: { body?: string }) { notify(String(title), String(options?.body ?? "")); }
          close(): void {}
        }
        Object.defineProperty(globalThis, "Notification", { value: AppleScriptNotification, configurable: true, writable: true });
      },
      args: [(title: string, body: string) => { ipcRenderer.send("page:notify", title, body); }],
    });
  }
  addEventListener("shore:quote-ready", () => { ipcRenderer.send("page:quote-ready"); });
  addEventListener("shore:quote-unready", () => { ipcRenderer.send("page:quote-unready"); });
  ipcRenderer.on("page:quote", () => { dispatchEvent(new Event("shore:quote-selection")); });
  ipcRenderer.on("page:open-settings", () => { location.hash = "#settings/models"; });
}
