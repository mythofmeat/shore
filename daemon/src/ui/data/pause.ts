import { useLive } from "./live"
import { useAction } from "./operations"
import { workspace } from "./shore"

export function usePause() {
  const { halt, ready } = useLive((live) => ({ halt: live.halt, ready: live.status === "ready" }))
  const { mutate, isPending } = useAction((paused: boolean) => workspace.setHalted(paused))
  return {
    paused: halt?.halted === true,
    since: halt?.since,
    disabled: !ready || halt === null || isPending,
    pause: () => mutate(true),
    resume: () => mutate(false),
  }
}
