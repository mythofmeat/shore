import { create } from "zustand"
import { client } from "./operations"
import { connection, run, workspace } from "./shore"
import { latestCharacter } from "./threads"

export async function openCharacter(name: string) {
  if (workspace.getSnapshot().character === name) return
  await workspace.openCharacter(name)
  if (workspace.getSnapshot().character !== name) throw new Error(`Couldn’t open ${name}. Try again.`)
}

export async function createCharacter(name: string, prompt: string) {
  await run("create_character", prompt === "" ? { name } : { name, prompt })
  await workspace.refreshNavigation()
}

async function leaveCharacter(name: string) {
  const live = workspace.getSnapshot()
  if (live.character !== name) return
  const next = latestCharacter({ ...live, characters: live.characters.filter((each) => each.name !== name) })
  if (next !== undefined) await openCharacter(next)
}

export async function deleteCharacter(name: string, archive: string) {
  const { character: open } = workspace.getSnapshot()
  await leaveCharacter(name)
  try {
    const deleted = await run("delete_character", {
      character: name,
      confirm: name,
      ...(archive === "" ? {} : { archive }),
    })
    if (workspace.getSnapshot().character === name) connection.reconnect()
    else await workspace.refreshNavigation()
    return deleted.archive
  } catch (error) {
    if (open !== null) await openCharacter(open)
    throw error
  }
}

export const useUnsavedPrompts = create<Record<string, string>>()(() => ({}))

export const forgetPrompt = (name: string) => useUnsavedPrompts.setState(({ [name]: _, ...others }) => others, true)

export async function savePrompt(name: string, content: string) {
  client.setQueriesData({ queryKey: ["character_prompt", { name }] }, await run("character_prompt", { name, content }))
  if (useUnsavedPrompts.getState()[name] === content) forgetPrompt(name)
}
