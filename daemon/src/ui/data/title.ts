import { useEffect } from "react"
import { useLive, useWindowFocused } from "./live"
import { unreadEverywhere } from "./threads"

export function useTitle(...names: string[]) {
  const focused = useWindowFocused()
  const unread = useLive((live) => unreadEverywhere(live, focused))
  const title = [...names.filter((name) => name !== ""), "Shore"].slice(0, 2).join(" · ")
  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) ${title}` : title
  }, [unread, title])
}
