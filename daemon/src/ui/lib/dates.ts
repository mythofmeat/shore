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
    if (days > -7 && days < 0) return days === -1 ? "Yesterday" : format(new Date(at), "EEEE")
    return days === 0 ? time(at) : format(new Date(at), thisYear(at) ? "d MMM" : "d MMM yyyy")
  }

  function when(at: string) {
    const days = daysAway(at)
    if (days < 0 || days > 6) return onDay(at)
    const day = days === 0 ? "" : days === 1 ? "tomorrow " : `${format(new Date(at), "EEEE")} `
    return `${day}at ${time(at)}`
  }

  return { dayName, onDay, shortDay, when, dayAndTime: (at: string) => `${dayName(at)}, ${time(at)}` }
}

export type Dates = ReturnType<typeof datesSeenOn>
