export function randomUUID(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (Number(bytes[6]) & 0x0f) | 0x40;
  bytes[8] = (Number(bytes[8]) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type TextEditor = (id: string, text: string) => Promise<string | null>;

export function textEditor(): TextEditor | undefined {
  return (globalThis as { __shoreEditText?: TextEditor }).__shoreEditText;
}

export function isDesktopApp(): boolean {
  if ((globalThis as { __shoreDesktop?: unknown }).__shoreDesktop === true) return true;
  return typeof navigator !== "undefined" && /\bElectron\b/i.test(navigator.userAgent);
}
