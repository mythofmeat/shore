import { useId, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { Choice } from "@/components/choice"
import { DialogForm } from "@/components/form-dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { addKey, CUSTOM, providerName, usePresets } from "@/data/providers"
import { run } from "@/data/shore"
import { messageOf } from "@/data/words"
import { KeyFields, noKey } from "./key-fields"

const SPEAKS_OPENAI = "openai"

export function AddProvider({ close }: { close: () => void }) {
  const id = useId()
  const navigate = useNavigate()
  const listing = usePresets()
  const [chosen, setChosen] = useState<string>()
  const presets = (listing?.presets ?? []).filter(({ name: each, configured }) => !configured || each === chosen)
  const [name, setName] = useState("")
  const [sdk, setSdk] = useState(SPEAKS_OPENAI)
  const [address, setAddress] = useState("")
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState(noKey)
  const [added, setAdded] = useState<string>()
  const [refused, setRefused] = useState(false)

  const choice = chosen ?? presets[0]?.name ?? CUSTOM
  const preset = presets.find((each) => each.name === choice)
  const provider = preset === undefined ? name.trim() : choice
  const takesKey = preset === undefined ? !open : preset.credential_kind === "api_key"
  const missingAddress = preset === undefined && sdk === SPEAKS_OPENAI && address.trim() === ""

  async function submit() {
    setChosen(choice)
    if (added === undefined) {
      await run("add_provider", {
        name: provider,
        ...(preset === undefined
          ? {
              sdk,
              ...(address.trim() === "" ? {} : { base_url: address.trim() }),
              ...(open ? { no_auth: true } : {}),
            }
          : {}),
      })
      setAdded(provider)
    }
    if (takesKey && key.text.trim() !== "") {
      try {
        await addKey(provider, { ...key, text: key.text.trim() }, "")
      } catch (error) {
        setRefused(true)
        throw new Error(`${providerName(provider)} is added, but not its key. ${messageOf(error)}`, { cause: error })
      }
    }
    await navigate({ to: "/settings/providers/$provider", params: { provider } })
  }

  return (
    <DialogForm
      title="Add a provider"
      action={added === undefined ? "Add" : "Save the key"}
      disabled={listing === undefined || provider === "" || missingAddress}
      close={close}
      submit={submit}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-provider`}>Provider</FieldLabel>
        <Choice
          id={`${id}-provider`}
          className="w-full"
          value={choice}
          disabled={added !== undefined}
          change={setChosen}
          options={[
            ...presets.map((each) => ({ value: each.name, label: providerName(each.name) })),
            { value: CUSTOM, label: "Another one, or a local server" },
          ]}
        />
        {preset !== undefined && !takesKey ? <FieldDescription>You sign in once it’s added.</FieldDescription> : null}
      </Field>
      {preset === undefined ? (
        <>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input
              id={`${id}-name`}
              spellCheck={false}
              placeholder="local"
              disabled={added !== undefined}
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-sdk`}>Protocol</FieldLabel>
            <Choice
              id={`${id}-sdk`}
              className="w-full"
              value={sdk}
              disabled={added !== undefined}
              change={setSdk}
              options={(listing?.sdks ?? []).map((each) => ({ value: each, label: each }))}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-address`}>Address</FieldLabel>
            <Input
              id={`${id}-address`}
              spellCheck={false}
              placeholder="http://localhost:11434/v1"
              disabled={added !== undefined}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldLabel htmlFor={`${id}-open`}>It doesn’t need a key</FieldLabel>
            <Switch id={`${id}-open`} checked={open} disabled={added !== undefined} onCheckedChange={setOpen} />
          </Field>
        </>
      ) : null}
      {takesKey ? (
        <KeyFields
          label="Key (you can add it later)"
          value={key}
          change={setKey}
          refused={refused}
          variable={preset?.api_key_env ?? "LLM_API_KEY"}
        />
      ) : null}
    </DialogForm>
  )
}
