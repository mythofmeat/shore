import { INTERFACE_KEY } from "../../browser/interface_version.ts"
import { workspace } from "./shore"

export function switchToV3() {
  const { character, thread } = workspace.getSnapshot()
  localStorage.setItem(INTERFACE_KEY, "v3")
  location.assign(
    character === null ? "/" : `/workspace/${encodeURIComponent(character)}/${encodeURIComponent(thread ?? "main")}`,
  )
}
