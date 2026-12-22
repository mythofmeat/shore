export function oneAtATime(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  const start = (): Promise<void> => {
    const run = work().finally(() => { if (running === run) running = undefined; });
    running = run;
    return run;
  };
  const again = (): Promise<void> => { next = undefined; return start(); };
  return () => {
    if (running === undefined) return start();
    next ??= running.then(again, again);
    return next;
  };
}
