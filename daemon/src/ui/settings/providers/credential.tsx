import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  GaugeIcon,
  KeyRoundIcon,
  LogInIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PowerIcon,
  PowerOffIcon,
  Trash2Icon,
} from "lucide-react"
import { Gauge } from "@/components/gauge"
import { Options } from "@/components/options"
import { Row, RowAside } from "@/components/row"
import { RowButton } from "@/components/row-button"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { useReady } from "@/data/live"
import { useAction } from "@/data/operations"
import {
  credentialSource,
  credentialStanding,
  isKey,
  moveCredential,
  pinCredential,
  signsInItself,
  troubleOf,
  turnCredential,
} from "@/data/providers"
import { dollars } from "@/data/spending"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { cn } from "@/lib/utils"
import { useCheck } from "./actions"
import { asks, type Held } from "./asks"
import { Standing } from "./standing"

const ONLY_LOGIN = "subscription"

function CredentialMenu({ provider, credential }: Held) {
  const ready = useReady()
  const check = useCheck(provider)
  const act = useAction((work: () => Promise<unknown>) => work())
  const held = { provider, credential }
  const { enabled, pinned, standing } = credential
  const key = isKey(credential)
  const own = signsInItself(provider)
  const keys = provider.credentials.filter(isKey)
  const at = keys.findIndex(({ name }) => name === credential.name)
  const removable = key || (!own && credential.name !== ONLY_LOGIN)

  return (
    <>
      <DropdownMenuItem disabled={!ready} onClick={() => check.mutate(credential)}>
        <CircleCheckIcon />
        Check that it works
      </DropdownMenuItem>
      {key ? null : (
        <DropdownMenuItem disabled={!ready} onClick={() => asks.signIn.openWithPayload(held)}>
          <LogInIcon />
          {standing === "signed_out" ? "Sign in…" : "Sign in again…"}
        </DropdownMenuItem>
      )}
      {own ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!ready || (!pinned && (!enabled || standing === "signed_out"))}
            onClick={() => act.mutate(() => pinCredential(provider, pinned ? null : credential))}
          >
            {pinned ? <PinOffIcon /> : <PinIcon />}
            {pinned ? "Let Shore choose" : "Only use this one"}
          </DropdownMenuItem>
          {key && keys.length > 1 ? (
            <>
              <DropdownMenuItem
                disabled={!ready || at === 0}
                onClick={() => act.mutate(() => moveCredential(provider, credential, -1))}
              >
                <ArrowUpIcon />
                Move up
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!ready || at === keys.length - 1}
                onClick={() => act.mutate(() => moveCredential(provider, credential, 1))}
              >
                <ArrowDownIcon />
                Move down
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem
            disabled={!ready}
            onClick={() => act.mutate(() => turnCredential(provider, credential, !enabled))}
          >
            {enabled ? <PowerOffIcon /> : <PowerIcon />}
            {enabled ? "Turn off" : "Turn on"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!ready} onClick={() => asks.limitKey.openWithPayload(held)}>
            <GaugeIcon />
            Limit…
          </DropdownMenuItem>
        </>
      )}
      {removable ? (
        <>
          <DropdownMenuItem disabled={!ready} onClick={() => asks.renameKey.openWithPayload(held)}>
            <PencilIcon />
            Rename…
          </DropdownMenuItem>
          {credential.kind === "api_key" ? (
            <DropdownMenuItem disabled={!ready} onClick={() => asks.replaceKey.openWithPayload(held)}>
              <KeyRoundIcon />
              Replace…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={!ready}
            onClick={() => asks.removeKey.openWithPayload(held)}
          >
            <Trash2Icon />
            Remove…
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  )
}

const windowNames: Record<string, string> = { session: "5-hour session", weekly: "Week" }

export function Credential({ provider, credential }: Held) {
  const { shortDay, soon } = useDates()
  const { name, enabled, pinned, usage, limit, windows, checked_at: checked, standing } = credential
  const trouble = troubleOf(credential)
  const facts = [
    credentialSource(provider, credential),
    usage === null ? "" : `${dollars(usage.cost_usd)} in 30 days, over ${many(usage.calls, "call")}`,
    checked === null ? "" : `Checked ${shortDay(checked)}`,
  ].filter(Boolean)
  const menu = <CredentialMenu provider={provider} credential={credential} />
  const signedOut = standing === "signed_out" && enabled
  return (
    <Row
      menu={menu}
      action={
        signedOut ? (
          <RowButton label={`Sign ${name} in`} onClick={() => asks.signIn.openWithPayload({ provider, credential })}>
            Sign in
          </RowButton>
        ) : (
          <Options name={name} menu={menu} />
        )
      }
      below={
        windows.length === 0 && limit === null ? null : (
          <div className="flex flex-col gap-1 px-2 pb-2.5">
            {windows.map((window) => (
              <Gauge
                key={window.window}
                name={windowNames[window.label] ?? window.label}
                used={window.percent_used}
                near={window.at_limit}
                note={[
                  window.limit_set ? `stops at ${Math.round(window.limit * 100)}%` : "",
                  window.resets_at === null ? "" : `starts over ${soon(window.resets_at)}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
              />
            ))}
            {limit === null ? null : (
              <Gauge
                name={`${dollars(limit.spent_usd)} of ${dollars(limit.cost_usd)} this ${limit.period}`}
                used={limit.spent_usd / limit.cost_usd}
                near={limit.at_limit}
                note={`starts over ${soon(limit.resets_at)}`}
              />
            )}
          </div>
        )
      }
    >
      <div className="flex min-w-0 flex-1 gap-3 px-2 py-2.5">
        <div className="min-w-0 flex-1">
          <p className={cn("flex items-center gap-1.5", !enabled && "text-muted-foreground")}>
            <span className="truncate">{name}</span>
            {pinned ? <PinIcon className="size-3.5 text-muted-foreground" aria-label="The only one used" /> : null}
          </p>
          <p className="text-sm text-pretty text-muted-foreground">{facts.join(" · ")}</p>
          {trouble === undefined ? null : <p className="text-sm text-destructive">{trouble}</p>}
        </div>
        <RowAside covered>
          <Standing {...credentialStanding(credential)} />
        </RowAside>
      </div>
    </Row>
  )
}
