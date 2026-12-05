export interface PushMessage { readonly title: string; readonly body: string }

export interface WorkerWindow {
  readonly focused?: boolean;
  focus?(): Promise<unknown>;
}

export interface WorkerScope {
  readonly registration: { showNotification(title: string, options: { body: string; icon: string; badge: string; tag: string; renotify: boolean }): Promise<void> };
  readonly clients: { matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly WorkerWindow[]>; openWindow(url: string): Promise<unknown> };
}

const FALLBACK: PushMessage = { title: "Shore", body: "" };

export function pushMessage(text: string): PushMessage {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return FALLBACK; }
  if (typeof value !== "object" || value === null) return FALLBACK;
  const { title, body } = value as Record<string, unknown>;
  return { title: typeof title === "string" && title !== "" ? title : FALLBACK.title, body: typeof body === "string" ? body : "" };
}

async function windows(scope: WorkerScope): Promise<readonly WorkerWindow[]> {
  return await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
}

export async function showPush(scope: WorkerScope, text: string, icon: string): Promise<void> {
  if ((await windows(scope)).some((client) => client.focused === true)) return;
  const message = pushMessage(text);
  await scope.registration.showNotification(message.title, { body: message.body, icon, badge: icon, tag: message.title, renotify: true });
}

export async function openShore(scope: WorkerScope): Promise<void> {
  const open = (await windows(scope)).find((client) => client.focus !== undefined);
  if (open?.focus !== undefined) await open.focus();
  else await scope.clients.openWindow("/workspace");
}
