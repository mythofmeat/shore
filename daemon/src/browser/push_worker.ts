export interface PushMessage { readonly title: string; readonly body: string; readonly navigate: string }
export interface PushClick { readonly open: string }

export interface WorkerWindow {
  readonly url: string;
  focus(): Promise<unknown>;
  postMessage(click: PushClick): void;
}

export interface WorkerScope {
  readonly registration: { showNotification(title: string, options: { body: string; icon: string; badge: string; tag: string; renotify: boolean; data: string }): Promise<void> };
  readonly clients: { matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly WorkerWindow[]>; openWindow(url: string): Promise<unknown> };
}

export function pushMessage(text: string): PushMessage {
  let sent: unknown;
  try { sent = (JSON.parse(text) as { notification?: unknown } | null)?.notification; } catch {}
  const { title, body, navigate } = (sent ?? {}) as Record<string, unknown>;
  return {
    title: typeof title === "string" && title !== "" ? title : "Shore",
    body: typeof body === "string" ? body : "",
    navigate: typeof navigate === "string" ? navigate : "/workspace",
  };
}

export async function showPush(scope: WorkerScope, text: string, icon: string): Promise<void> {
  const { title, body, navigate } = pushMessage(text);
  await scope.registration.showNotification(title, { body, icon, badge: icon, tag: navigate, renotify: true, data: navigate });
}

export async function openPushed(scope: WorkerScope, url: string): Promise<void> {
  const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  const shore = windows.find((client) => !new URL(client.url).pathname.startsWith("/api/"));
  if (shore === undefined) {
    await scope.clients.openWindow(url);
    return;
  }
  shore.postMessage({ open: url });
  await shore.focus();
}
