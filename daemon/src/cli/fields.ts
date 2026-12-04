export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function field(data: unknown, key: string): unknown {
  return isRecord(data) && Object.hasOwn(data, key) ? data[key] : undefined;
}

export function present(data: unknown, key: string): unknown {
  return field(data, key) ?? undefined;
}

export function text(data: unknown, key: string): string {
  return textOr(data, key, "");
}

export function natural(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function whole(data: unknown, key: string): number {
  return natural(field(data, key)) ?? 0;
}

export function signed(data: unknown, key: string): number | undefined {
  const value = field(data, key);
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

export function decimal(data: unknown, key: string): number {
  const value = field(data, key);
  return typeof value === "number" ? value : 0;
}

export function listed(data: unknown, key: string): readonly unknown[] {
  const value = field(data, key);
  return Array.isArray(value) ? value : [];
}

export function textOr(data: unknown, key: string, fallback: string): string {
  const value = field(data, key);
  return typeof value === "string" ? value : fallback;
}
