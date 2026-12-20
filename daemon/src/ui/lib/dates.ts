import { differenceInCalendarDays, format, isSameYear } from "date-fns"

const FAR = 60

export const time = (at: string) => format(new Date(at), "HH:mm")

export function datesSeenOn(today: Date) {
  const daysAway = (at: string) => differenceInCalendarDays(new Date(at), today)
  const thisYear = (at: string) => isSameYear(new Date(at), today)

  function dayName(at: string) {
    const days = daysAway(at)
    if (days === 0) return "Today"
    if (days === -1) return "Yesterday"
    if (days === 1) return "Tomorrow"
    return format(new Date(at), thisYear(at) || Math.abs(days) < FAR ? "EEEE d MMMM" : "d MMMM yyyy")
  }

  function onDay(at: string) {
    const days = daysAway(at)
    if (Math.abs(days) <= 1) return dayName(at).toLowerCase()
    return `on ${format(new Date(at), thisYear(at) ? "d MMMM" : "d MMMM yyyy")}`
  }

  function shortDay(at: string) {
    const days = daysAway(at)
    if (days === 0) return time(at)
    if (days === -1) return "Yesterday"
    return format(new Date(at), days > -7 && days < 0 ? "EEEE" : thisYear(at) ? "d MMM" : "d MMM yyyy")
  }

  function soon(at: string) {
    const days = daysAway(at)
    if (days === 0) return `at ${time(at)}`
    if (days === 1) return `tomorrow at ${time(at)}`
    return days > 1 && days < 7 ? `${format(new Date(at), "EEEE")} at ${time(at)}` : onDay(at)
  }

  return { dayName, onDay, shortDay, soon, dayAndTime: (at: string) => `${dayName(at)}, ${time(at)}` }
}

export type Dates = ReturnType<typeof datesSeenOn>
