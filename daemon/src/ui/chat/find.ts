import { useEffect, useRef } from "react"
import { useNavigate, useParams, useSearch } from "@tanstack/react-router"
import { create } from "zustand"
import { useMessageScroller } from "@/components/ui/message-scroller"
import { toast } from "@/components/ui/toast"
import { beginNow, lookEarlier, messageAt } from "@/data/find"
import { useLive } from "@/data/live"
import { report } from "@/data/shore"
import type { Message } from "@/data/types"

const POINTED_OUT = 2400

export const usePointedOut = create<{ message: string | undefined }>()(() => ({ message: undefined }))

function pointOut(message: string) {
  usePointedOut.setState({ message })
  setTimeout(
    () => usePointedOut.setState((state) => (state.message === message ? { message: undefined } : state)),
    POINTED_OUT,
  )
}

export function useFind(messages: Message[], drawn: number) {
  const place = useSearch({ from: "/c/$character/t/$thread" })
  const navigate = useNavigate({ from: "/c/$character/t/$thread" })
  const { scrollToMessage } = useMessageScroller()
  const { character, thread } = useParams({ from: "/c/$character/t/$thread" })
  const settled = useLive(
    (live) =>
      live.status === "ready" && live.opening === null && live.character === character && live.thread === thread,
  )
  const looking = useRef(false)
  const wanted = Object.keys(place).length > 0

  useEffect(() => {
    if (!wanted || !settled || looking.current || beginNow(place)) return
    const forget = () => void navigate({ search: {}, replace: true })
    const message = messageAt(place, messages)
    if (message !== undefined) {
      if (!scrollToMessage(message.msg_id, { align: "center", behavior: "auto" })) return
      pointOut(message.msg_id)
      forget()
      return
    }
    looking.current = true
    lookEarlier(place)
      .then((more) => {
        if (more) return
        forget()
        toast.add({ title: "That message isn’t in this thread any more." })
      }, report)
      .finally(() => (looking.current = false))
  }, [wanted, settled, place, messages, drawn, navigate, scrollToMessage])
}
