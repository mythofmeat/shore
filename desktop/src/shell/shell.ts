import type { DesktopBridge } from "../bridge.ts";

declare global {
  interface Window { shoreDesktop?: DesktopBridge }
}

const params = new URLSearchParams(location.search);

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing required element #${id}`);
  return found as T;
}

function bridge(): DesktopBridge {
  if (window.shoreDesktop === undefined) throw new Error("Desktop bridge is unavailable");
  return window.shoreDesktop;
}

function showConnect(): void {
  const form = element<HTMLFormElement>("connect");
  const input = element<HTMLInputElement>("address");
  const submit = element<HTMLButtonElement>("connect-submit");
  const cancel = element<HTMLButtonElement>("connect-cancel");
  const error = element("connect-error");
  const report = (message: string) => { error.textContent = message; error.hidden = message === ""; };
  form.hidden = false;
  input.value = params.get("address") ?? "";
  if (params.get("canCancel") === "1") {
    cancel.hidden = false;
    cancel.addEventListener("click", () => { bridge().cancel(); });
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit.disabled = true;
    report("");
    void bridge().connect(input.value).then((problem) => {
      if (problem === null) return;
      submit.disabled = false;
      report(problem);
      input.focus();
    });
  });
  input.focus();
  input.select();
}

function showConnecting(): void {
  element("connecting").hidden = false;
  element("connecting-address").textContent = params.get("address") ?? "";
  element("connecting-edit").addEventListener("click", () => { bridge().edit(); });
}

function showUnreachable(): void {
  element("unreachable").hidden = false;
  element("failure-title").textContent = params.get("title") ?? "Couldn’t connect to Shore";
  element("failure-detail").textContent = params.get("detail") ?? "";
  element("failure-address").textContent = params.get("address") ?? "";
  const countdown = element("countdown");
  const retryButton = element<HTMLButtonElement>("retry");
  const redirectButton = element<HTMLButtonElement>("use-redirect");
  const redirect = params.get("redirect");
  let timer: number | undefined;
  const clearTimer = () => { if (timer !== undefined) { window.clearInterval(timer); timer = undefined; } };
  const retry = () => {
    clearTimer();
    countdown.hidden = false;
    countdown.textContent = "Retrying…";
    bridge().retry();
  };
  const retryParam = params.get("retry");
  if (retryParam !== null && Number(retryParam) > 0) {
    let remaining = Math.max(1, Number(retryParam));
    const render = () => { countdown.textContent = remaining > 0 ? `Retrying in ${String(remaining)}s` : "Retrying…"; };
    countdown.hidden = false;
    render();
    timer = window.setInterval(() => { remaining -= 1; if (remaining > 0) render(); else retry(); }, 1000);
  }
  if (redirect !== null && redirect !== "") {
    redirectButton.hidden = false;
    redirectButton.textContent = `Use ${redirect}`;
    retryButton.classList.remove("primary");
    redirectButton.addEventListener("click", () => {
      clearTimer();
      redirectButton.disabled = true;
      void bridge().connect(redirect);
    });
  }
  retryButton.addEventListener("click", retry);
  element("edit").addEventListener("click", () => { clearTimer(); bridge().edit(); });
}

const view = params.get("view");
if (view === "unreachable") showUnreachable();
else if (view === "connecting") showConnecting();
else showConnect();
