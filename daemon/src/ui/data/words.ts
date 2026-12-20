const units = { m: "minute", h: "hour", d: "day", w: "week" }
const alone = { m: "every minute", h: "hourly", d: "daily", w: "weekly" }

export function everyWords(every: string) {
  const [, count, letter] = /^(\d+)([mhdw])$/.exec(every) ?? []
  if (letter === undefined) return `every ${every}`
  const unit = letter as keyof typeof units
  return count === "1" ? alone[unit] : `every ${count} ${units[unit]}s`
}

export const many = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`
