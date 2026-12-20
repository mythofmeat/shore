import { useId } from "react"
import { Choice } from "@/components/choice"
import { ValueInput } from "@/components/value-input"
import { useReady } from "@/data/live"
import {
  optionName,
  saveModelSetting,
  useSaveModelSetting,
  type ModelSetting as Entry,
  type SettingScope,
} from "@/data/model-settings"
import { Setting } from "../setting"

const USUAL = ""

export function ModelSetting({ model, entry, scope }: { model: string; entry: Entry; scope: SettingScope }) {
  const id = useId()
  const ready = useReady()
  const choose = useSaveModelSetting(model, entry, scope)
  const { key, name, note, kind, options, stored, usual } = entry
  const shown = choose.isPending ? choose.variables : stored
  return (
    <Setting id={id} name={name} note={note} wide>
      {kind === "choice" ? (
        <Choice
          id={id}
          className="w-full sm:w-52"
          value={shown}
          change={choose.mutate}
          disabled={!ready || choose.isPending}
          options={[
            { value: USUAL, label: usual === "" ? "Default" : `Default (${optionName(key, usual)})` },
            ...options.map((value) => ({ value, label: optionName(key, value) })),
          ]}
        />
      ) : (
        <ValueInput
          id={id}
          className="w-full sm:w-52"
          value={stored}
          placeholder={usual === "" ? "Default" : `Default (${usual})`}
          suggestions={options}
          numeric={kind === "number"}
          multiline={kind === "json"}
          disabled={!ready}
          save={(text) => saveModelSetting(model, entry, scope, text)}
        />
      )}
    </Setting>
  )
}
