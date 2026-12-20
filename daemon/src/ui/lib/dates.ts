import { differenceInCalendarDays, differenceInSeconds, format, formatDistanceToNowStrict, isThisYear } from "date-fns"

export function dayName(at: string) {
  const days = differenceInCalendarDays(new Date(at), new Date())
  if (days === 0) return "Today"
  if (days === -1) return "Yesterday"
  if (days === 1) return "Tomorrow"
  return format(new Date(at), isThisYear(new Date(at)) || Math.abs(days) < 60 ? "EEEE d MMMM" : "d MMMM yyyy")
}

export const time = (at: string) => format(new Date(at), "HH:mm")

export const since = (at: string) =>
  Math.abs(differenceInSeconds(new Date(), new Date(at))) < 60
    ? "just now"
    : formatDistanceToNowStrict(new Date(at), { addSuffix: true })

export function shortDay(at: string) {
  const days = differenceInCalendarDays(new Date(at), new Date())
  if (days === 0) return time(at)
  if (days === -1) return "Yesterday"
  return format(new Date(at), days > -7 && days < 0 ? "EEEE" : isThisYear(new Date(at)) ? "d MMM" : "d MMM yyyy")
}
