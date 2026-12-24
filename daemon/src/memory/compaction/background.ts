const pushes = new Set<Promise<void>>();

export function pushInBackground(push: Promise<void>): void {
  pushes.add(push);
  void push.then(() => pushes.delete(push));
}

export async function settleBackgroundPushes(): Promise<void> {
  while (pushes.size > 0) await Promise.allSettled(pushes);
}
