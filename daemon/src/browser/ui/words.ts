export function counted(count: number, one: string): string {
  return `${String(count)} ${one}${count === 1 ? "" : "s"}`;
}

export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

export function sentenceCase(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function threadsAndWakes(threads: number, quiet: number): string {
  return listed([...(threads === 0 ? [] : [counted(threads, "thread")]), ...(quiet === 0 ? [] : [counted(quiet, "quiet wake")])]);
}
