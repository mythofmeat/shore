import { PowerIcon, PowerOffIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { useReady } from "@/data/live"
import type { ProviderStatus } from "@/data/types"
import { useFetchModels, useTurn } from "./actions"
import { asks } from "./asks"

export function ProviderMenu({ provider }: { provider: ProviderStatus }) {
  const ready = useReady()
  const fetch = useFetchModels()
  const turn = useTurn(provider)
  return (
    <>
      {provider.enabled && provider.discovery_enabled ? (
        <DropdownMenuItem disabled={!ready} onClick={() => fetch.mutate(provider)}>
          <RefreshCwIcon />
          Fetch its models
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem disabled={!ready} onClick={() => turn.mutate(!provider.enabled)}>
        {provider.enabled ? <PowerOffIcon /> : <PowerIcon />}
        {provider.enabled ? "Turn off" : "Turn on"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" disabled={!ready} onClick={() => asks.remove.openWithPayload(provider)}>
        <Trash2Icon />
        Remove…
      </DropdownMenuItem>
    </>
  )
}
