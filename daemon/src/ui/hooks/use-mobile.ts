import { useSyncExternalStore } from "react"

const phone = window.matchMedia("(max-width: 767px)")

function subscribe(notify: () => void) {
  phone.addEventListener("change", notify)
  return () => phone.removeEventListener("change", notify)
}

export const useIsMobile = () => useSyncExternalStore(subscribe, () => phone.matches)
