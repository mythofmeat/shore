import { AppWindowIcon, KeyRoundIcon, PlusIcon, SquareTerminalIcon } from "lucide-react"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { Loading } from "@/components/loading"
import { Nothing, Page, Rows, Section } from "@/components/page"
import { Row, RowWords } from "@/components/row"
import { RowButton } from "@/components/row-button"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { signOut, signOutDevice, useDevices, useOperationLabels, usePasswordSet } from "@/data/devices"
import { useAction } from "@/data/operations"
import type { WebDevice } from "@/data/types"
import { useDates } from "@/hooks/use-dates"
import { Setting } from "../setting"
import { asks } from "./asks"
import { NewKey } from "./new-key"
import { Password } from "./password"
import { SignInElsewhere } from "./sign-in"

const kinds = {
  browser: { name: "Browser", Icon: AppWindowIcon },
  cli: { name: "Command line", Icon: SquareTerminalIcon },
  automation: { name: "", Icon: KeyRoundIcon },
}

function Device({ device }: { device: WebDevice }) {
  const { when } = useDates()
  const labels = useOperationLabels()
  const leave = useAction(async () => {
    await signOutDevice(device)
    toast.add({ title: `Signed out ${device.name}` })
  })
  const { name: kind, Icon } = kinds[device.kind]
  const key = device.kind === "automation"
  const used = device.last_used_at
  const facts = [
    key ? labels(device.operations ?? []) : kind,
    device.current ? "This one" : used ? `Last used ${when(new Date(used).toISOString())}` : "Never used",
  ]
  const end = () => {
    if (device.current) asks.signOut.openWithPayload({})
    else if (key) asks.deleteKey.openWithPayload(device)
    else leave.mutate()
  }
  return (
    <Row
      action={
        <RowButton label={key ? `Delete ${device.name}` : `Sign out ${device.name}`} onClick={end}>
          {key ? "Delete" : "Sign out"}
        </RowButton>
      }
    >
      <div className="flex min-w-0 flex-1 gap-3 px-2 py-2.5">
        <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" />
        <RowWords name={device.name} facts={facts.filter(Boolean).join(" · ")} />
      </div>
    </Row>
  )
}

function PasswordRow() {
  const set = usePasswordSet()
  if (set === undefined) return null
  return (
    <Section title="Password">
      <Rows>
        <Setting
          name={set ? "Signing in needs the password" : "There’s no password yet"}
          note="Browsers, the desktop app and the command line use the same one."
        >
          <Button variant="outline" onClick={() => asks.password.openWithPayload({ set })}>
            {set ? "Change…" : "Choose one…"}
          </Button>
        </Setting>
      </Rows>
    </Section>
  )
}

const lastUsed = (device: WebDevice) => (device.current ? Infinity : (device.last_used_at ?? 0))

export function DevicesPage() {
  const { data, error } = useDevices()
  const devices = (data?.devices ?? []).toSorted((one, other) => lastUsed(other) - lastUsed(one))
  const keys = devices.filter(({ kind }) => kind === "automation")
  return (
    <Page
      title="Devices"
      actions={
        <Button size="sm" onClick={() => asks.signIn.openWithPayload({})}>
          <PlusIcon />
          Sign in another device
        </Button>
      }
    >
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {data === undefined && !error ? <Loading /> : null}
      {data === undefined ? null : (
        <>
          <Section title="Signed in">
            <div>
              {devices
                .filter(({ kind }) => kind !== "automation")
                .map((device) => (
                  <Device key={device.id} device={device} />
                ))}
            </div>
          </Section>
          <PasswordRow />
          <Section
            title="Keys for scripts"
            actions={
              <Button
                variant="ghost"
                size="sm"
                className="font-normal text-muted-foreground"
                onClick={() => asks.newKey.openWithPayload({})}
              >
                <PlusIcon />
                New key
              </Button>
            }
          >
            {keys.length === 0 ? (
              <Nothing>There are none. A key lets a script use Shore, only for what you choose.</Nothing>
            ) : null}
            <div>
              {keys.map((device) => (
                <Device key={device.id} device={device} />
              ))}
            </div>
          </Section>
        </>
      )}
      <PayloadDialog handle={asks.signIn}>{() => <SignInElsewhere />}</PayloadDialog>
      <PayloadDialog handle={asks.password}>{({ set }, close) => <Password set={set} close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.newKey} className="sm:max-w-md">
        {() => <NewKey />}
      </PayloadDialog>
      <PayloadDialog handle={asks.signOut}>
        {(_, close) => (
          <DialogForm
            title="Sign out here?"
            description="You’ll need the password, or a link from another device, to come back."
            action="Sign out"
            destructive
            close={close}
            submit={signOut}
          />
        )}
      </PayloadDialog>
      <PayloadDialog handle={asks.deleteKey}>
        {(device, close) => (
          <DialogForm
            title={`Delete ${device.name}?`}
            description="Whatever uses this key can’t reach Shore any more."
            action="Delete"
            destructive
            close={close}
            submit={() => signOutDevice(device)}
          />
        )}
      </PayloadDialog>
    </Page>
  )
}
