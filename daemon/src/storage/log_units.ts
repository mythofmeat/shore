export function megabytes(bytes: number): string {
  return (bytes / 1_048_576).toFixed(1);
}

export function secondsSince(started: number): string {
  return ((performance.now() - started) / 1000).toFixed(1);
}
