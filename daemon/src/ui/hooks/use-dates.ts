import { startOfToday } from "date-fns"
import { create } from "zustand"
import { datesSeenOn, type Dates } from "@/lib/dates"

const OFTEN = 30_000

const useToday = create<Date>()(() => startOfToday())

setInterval(() => {
  const today = startOfToday()
  if (today.getTime() !== useToday.getState().getTime()) useToday.setState(today, true)
}, OFTEN)

export const useDates = (): Dates => datesSeenOn(useToday())
