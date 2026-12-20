import { useId } from "react"
import { Choice, Choices, type Option } from "@/components/choice"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { ValueInput } from "@/components/value-input"
import { saveConfig, type ConfigSetting as Entry } from "@/data/configuration"
import { useReady } from "@/data/live"
import { useAction } from "@/data/operations"
import { lines } from "@/data/words"
import { Setting } from "../setting"

const UNSET = ""
const ON_OFF: Record<string, string> = { true: "On", false: "Off" }

const Described = ({ text }: { text: string }) =>
  text.split("`").map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <code key={`${index} ${part}`} className="font-mono text-xs">
        {part}
      </code>
    ),
  )

function Control({ id, entry }: { id: string; entry: Entry }) {
  const ready = useReady()
  const { kind, options, value, values, secret, hidden, unit } = entry
  async function save(text: string) {
    const title = await saveConfig(entry, text)
    if (title !== undefined) toast.add({ title })
  }
  const saving = useAction(save)
  const disabled = !ready || saving.isPending
  const shown = saving.isPending ? saving.variables : value

  if (kind === "switch") {
    return (
      <Switch
        id={id}
        checked={shown === "true"}
        disabled={disabled}
        onCheckedChange={(on) => saving.mutate(String(on))}
      />
    )
  }
  if (kind === "choice") {
    const offered: Option<string>[] = options.map((option) => ({ value: option, label: ON_OFF[option] ?? option }))
    return (
      <Choice
        id={id}
        className="w-full sm:w-52"
        value={shown}
        disabled={disabled}
        change={saving.mutate}
        options={shown === UNSET ? [{ value: UNSET, label: "Not set" }, ...offered] : offered}
      />
    )
  }
  if (kind === "choices") {
    return (
      <Choices
        id={id}
        className="w-full sm:w-52"
        value={saving.isPending ? (JSON.parse(saving.variables) as string[]) : values}
        disabled={disabled}
        change={(next) => saving.mutate(JSON.stringify(next))}
        options={options}
      />
    )
  }
  if (kind === "lines") {
    return (
      <ValueInput
        id={id}
        className="w-full sm:w-64"
        multiline
        placeholder="None"
        disabled={!ready}
        value={values.join("\n")}
        save={(text) => save(JSON.stringify(lines(text)))}
      />
    )
  }
  return (
    <ValueInput
      id={id}
      className="w-full sm:w-52"
      placeholder={hidden ? "Set, but not shown" : "Not set"}
      suggestions={options}
      secret={secret}
      unit={unit === "bytes" || unit === "fraction" ? "" : unit}
      disabled={!ready}
      value={value}
      save={save}
    />
  )
}

export function ConfigSetting({ entry, whole = false }: { entry: Entry; whole?: boolean }) {
  const id = useId()
  return (
    <Setting
      id={id}
      name={whole ? entry.key : entry.name}
      note={<Described text={entry.note} />}
      code
      wide={entry.kind !== "switch"}
    >
      <Control id={id} entry={entry} />
    </Setting>
  )
}
