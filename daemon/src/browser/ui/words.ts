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

export function firstLine(text: string, most: number): string {
  const line = Array.from(text.trim().split("\n")[0] ?? "");
  return line.length <= most ? line.join("") : `${line.slice(0, most - 1).join("")}…`;
}
