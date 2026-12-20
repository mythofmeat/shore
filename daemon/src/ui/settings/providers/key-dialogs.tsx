import { useId, useState } from "react"
import { Choice } from "@/components/choice"
import { DialogForm } from "@/components/form-dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  addKey,
  limitLogin,
  limitSpending,
  providerName,
  removeCredential,
  renameCredential,
  replaceKey,
  signsInItself,
  type NewKey,
  type Period,
} from "@/data/providers"
import type { CredentialStatus, ProviderStatus } from "@/data/types"
import type { Held } from "./asks"
import { KeyFields, noKey } from "./key-fields"

type Closes = { close: () => void }

const trimmed = (key: NewKey): NewKey => ({ ...key, text: key.text.trim() })

function useKey() {
  const [key, setKey] = useState(noKey)
  const [refused, setRefused] = useState(false)
  const save = async (work: (key: NewKey) => Promise<unknown>) => {
    try {
      await work(trimmed(key))
    } catch (error) {
      setRefused(true)
      throw error
    }
  }
  return { fields: { value: key, change: setKey, refused }, empty: key.text.trim() === "", save }
}

export function AddKey({ provider, close }: { provider: ProviderStatus } & Closes) {
  const id = useId()
  const [name, setName] = useState("")
  const { fields, empty, save } = useKey()
  return (
    <DialogForm
      title={`Add a key for ${providerName(provider.name)}`}
      action="Add"
      disabled={empty}
      close={close}
      submit={() => save((key) => addKey(provider.name, key, name.trim()))}
    >
      <KeyFields {...fields} variable="" />
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Name (optional)</FieldLabel>
        <Input
          id={`${id}-name`}
          spellCheck={false}
          placeholder={provider.credentials.length === 0 ? "default" : "work"}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </DialogForm>
  )
}

export function ReplaceKey({ provider, credential, close }: Held & Closes) {
  const { fields, empty, save } = useKey()
  return (
    <DialogForm
      title={`Replace ${credential.name}`}
      action="Replace"
      disabled={empty}
      close={close}
      submit={() => save((key) => replaceKey(provider, credential, key))}
    >
      <KeyFields {...fields} label="New key" />
    </DialogForm>
  )
}

export function RenameKey({ provider, credential, close }: Held & Closes) {
  const id = useId()
  const [name, setName] = useState(credential.name)
  const unchanged = name.trim() === "" || name.trim() === credential.name
  return (
    <DialogForm
      title={`Rename ${credential.name}`}
      description={signsInItself(provider) ? undefined : "What it has spent so far stays under the old name."}
      action="Rename"
      disabled={unchanged}
      close={close}
      submit={() => renameCredential(provider, credential, name.trim())}
    >
      <Field>
        <FieldLabel htmlFor={id}>Name</FieldLabel>
        <Input id={id} autoFocus spellCheck={false} value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
    </DialogForm>
  )
}

const periods: { value: Period; label: string }[] = [
  { value: "hour", label: "An hour" },
  { value: "day", label: "A day" },
  { value: "week", label: "A week" },
  { value: "month", label: "A month" },
]

const positive = (text: string) => Number.isFinite(Number(text)) && Number(text) > 0

function SpendingLimit({ provider, credential, close }: Held & Closes) {
  const id = useId()
  const [cost, setCost] = useState(credential.limit === null ? "" : String(credential.limit.cost_usd))
  const [period, setPeriod] = useState<Period>(credential.limit?.period ?? "month")
  const none = cost.trim() === ""
  return (
    <DialogForm
      title={`Limit ${credential.name}`}
      description="Once it’s reached, Shore uses the next key. If there isn’t one, replies fail."
      action={none && credential.limit !== null ? "Remove the limit" : "Save"}
      disabled={none ? credential.limit === null : !positive(cost)}
      close={close}
      submit={() =>
        none ? limitSpending(provider, credential) : limitSpending(provider, credential, Number(cost), period)
      }
    >
      <div className="flex gap-3">
        <Field className="flex-1">
          <FieldLabel htmlFor={`${id}-cost`}>US dollars</FieldLabel>
          <Input
            id={`${id}-cost`}
            autoFocus
            inputMode="decimal"
            placeholder="No limit"
            value={cost}
            onChange={(event) => setCost(event.target.value)}
          />
        </Field>
        <Field className="flex-1">
          <FieldLabel htmlFor={`${id}-period`}>Every</FieldLabel>
          <Choice id={`${id}-period`} className="w-full" value={period} options={periods} change={setPeriod} />
        </Field>
      </div>
    </DialogForm>
  )
}

const windows = [
  { window: "session", label: "Of each 5-hour session", usual: "95" },
  { window: "weekly", label: "Of each week", usual: "98" },
]

const limitIn = (credential: CredentialStatus, label: string) => {
  const found = credential.windows.find((each) => each.label === label)
  return found?.limit_set === true ? String(Math.round(found.limit * 100)) : ""
}

const percentage = (text: string) => text.trim() === "" || (positive(text) && Number(text) <= 100)

function LoginLimit({ provider, credential, close }: Held & Closes) {
  const id = useId()
  const [limits, setLimits] = useState(() =>
    Object.fromEntries(windows.map(({ window }) => [window, limitIn(credential, window)])),
  )
  const texts = Object.entries(limits)
  return (
    <DialogForm
      title={`Limit ${credential.name}`}
      description="Once one is reached, Shore uses another login that has room. If none does, replies fail."
      action="Save"
      disabled={!texts.every(([, text]) => percentage(text))}
      close={close}
      submit={() =>
        limitLogin(
          provider,
          credential,
          Object.fromEntries(texts.map(([window, text]) => [window, text.trim() === "" ? null : Number(text) / 100])),
        )
      }
    >
      {windows.map(({ window, label, usual }) => (
        <Field key={window}>
          <FieldLabel htmlFor={`${id}-${window}`}>{label}, in percent</FieldLabel>
          <Input
            id={`${id}-${window}`}
            inputMode="decimal"
            placeholder={usual}
            value={limits[window] ?? ""}
            onChange={(event) => setLimits({ ...limits, [window]: event.target.value })}
          />
        </Field>
      ))}
      <FieldDescription>
        Left empty, Shore moves on just before the end if another login has room, and otherwise keeps going until Claude
        refuses.
      </FieldDescription>
    </DialogForm>
  )
}

export const LimitKey = (props: Held & Closes) =>
  props.credential.kind === "login" ? <LoginLimit {...props} /> : <SpendingLimit {...props} />

const goodbyes = {
  api_key: "Its key is deleted from the machine Shore runs on.",
  env: "The environment variable itself stays as it is.",
  login: "Shore signs out of it.",
  none: "",
}

export function RemoveKey({ provider, credential, close }: Held & Closes) {
  return (
    <DialogForm
      title={`Remove ${credential.name}?`}
      description={`${providerName(provider.name)} can’t use it any more. ${goodbyes[credential.kind]}`}
      action="Remove"
      destructive
      close={close}
      submit={() => removeCredential(provider, credential)}
    />
  )
}
