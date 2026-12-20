const units = { m: "minute", h: "hour", d: "day", w: "week" }
const alone = { m: "every minute", h: "hourly", d: "daily", w: "weekly" }

export function everyWords(every: string) {
  const [, count, letter] = /^(\d+)([mhdw])$/.exec(every) ?? []
  if (letter === undefined) return `every ${every}`
  const unit = letter as keyof typeof units
  return count === "1" ? alone[unit] : `every ${count} ${units[unit]}s`
}

export const many = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`

export function fileSize(bytes: number) {
  if (bytes < 1024) return many(bytes, "byte")
  const kilobytes = bytes / 1024
  return kilobytes < 1024 ? `${Number(kilobytes.toFixed(1))} KB` : `${Number((kilobytes / 1024).toFixed(1))} MB`
}

export const listed = (items: string[]) => new Intl.ListFormat("en").format(items)

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

export const firstLine = (text: string) => text.trim().split("\n")[0] ?? ""

export const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")

export function matching(query: string) {
  const wanted = query.trim().toLowerCase()
  return (...texts: (string | undefined)[]) => texts.some((text) => text?.toLowerCase().includes(wanted))
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
