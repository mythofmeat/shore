export interface Repeat {
  choice: string
  count: string
  unit: string
}

const common = ["1h", "1d", "1w"]

export function repeatFrom(every: string | undefined): Repeat {
  const other = { count: every?.slice(0, -1) ?? "2", unit: every?.slice(-1) ?? "d" }
  if (every === undefined) return { choice: "never", ...other }
  return { choice: common.includes(every) ? every : "other", ...other }
}

export function everyFrom({ choice, count, unit }: Repeat) {
  if (choice === "never") return undefined
  return choice === "other" ? `${count}${unit}` : choice
}

export const unfinished = ({ choice, count }: Repeat) => choice === "other" && Number(count) === 0
