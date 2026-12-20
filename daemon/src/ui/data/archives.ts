import { useQuery } from "@tanstack/react-query"
import { validWebArchiveInfo, validWebArchiveList } from "../../browser/validators.generated.js"
import { downloadFile } from "./download"
import { run, workspace } from "./shore"
import type { WebArchiveInfo } from "./types"
import { fileSize } from "./words"

const OFTEN = 1_000
const LONG = 60_000
const UNEXPECTED = "Shore sent something this page doesn’t understand. Reload the page."

const handled = new Set<string>()

async function post(path: string, options: { body?: BodyInit; headers?: HeadersInit; signal?: AbortSignal } = {}) {
  const response = await fetch(`/api/archives${path}`, { method: "POST", credentials: "same-origin", ...options })
  if (response.ok) return response
  const problem: unknown = await response.json().catch(() => null)
  if (typeof problem === "object" && problem !== null && "message" in problem && typeof problem.message === "string") {
    throw new Error(problem.message)
  }
  throw new Error("That didn’t work. Try again.")
}

const soon = () => AbortSignal.timeout(LONG)

async function archiveIn(response: Response): Promise<WebArchiveInfo> {
  const archive: unknown = await response.json()
  if (!validWebArchiveInfo(archive)) throw new Error(UNEXPECTED)
  handled.add(archive.id)
  return archive
}

async function list() {
  const answer: unknown = await (await post("/list", { signal: soon() })).json()
  if (!validWebArchiveList(answer)) throw new Error(UNEXPECTED)
  return answer
}

const aMoment = () =>
  new Promise((resolve) => {
    setTimeout(resolve, OFTEN)
  })

const isBusy = ({ phase }: WebArchiveInfo) => phase === "uploading" || phase === "exporting" || phase === "importing"

async function finished(archive: WebArchiveInfo): Promise<WebArchiveInfo> {
  if (!isBusy(archive)) return archive
  await aMoment()
  const next = (await list()).archives.find(({ id }) => id === archive.id)
  if (next === undefined) throw new Error("It took too long, and was given up.")
  return finished(next)
}

const drop = ({ id }: WebArchiveInfo) => post(`/${id}/remove`, { signal: soon() }).catch(() => undefined)

async function listedIfItFails<Result>({ id }: Pick<WebArchiveInfo, "id">, work: () => Promise<Result>) {
  try {
    return await work()
  } catch (error) {
    handled.delete(id)
    throw error
  }
}

async function outcome(started: WebArchiveInfo) {
  const archive = await finished(started)
  if (archive.phase === "failed") {
    await drop(archive)
    throw new Error(archive.error ?? "That didn’t work. Try again.")
  }
  return archive
}

export const saveArchive = (archive: WebArchiveInfo) =>
  listedIfItFails(archive, async () => {
    const file = await (await post(`/${archive.id}/download`)).blob()
    if (file.size !== archive.bytes) throw new Error("Only part of the file arrived. Try again.")
    downloadFile(archive.filename, file)
    await drop(archive)
  })

export async function exportCharacter(character: string) {
  const response = await post("/export", {
    body: JSON.stringify({ character }),
    headers: { "content-type": "application/json" },
    signal: soon(),
  })
  const started = await archiveIn(response)
  await saveArchive(await listedIfItFails(started, () => outcome(started)))
}

export async function importArchive({ id }: Pick<WebArchiveInfo, "id">) {
  const archive = await listedIfItFails({ id }, async () => {
    const ended = await outcome(await archiveIn(await post(`/${id}/import`, { signal: soon() })))
    if (ended.phase !== "uncertain") return ended
    throw new Error("It isn’t known whether that worked. Look for the character before you try again.")
  })
  await workspace.refreshNavigation()
  await drop(archive)
  return archive.result?.name === "import_character" ? archive.result.data.character : archive.filename
}

export async function uploadArchive(file: File, signal: AbortSignal) {
  const { max_upload_bytes: most } = await list()
  if (file.size > most) {
    throw new Error(
      `${file.name} is ${fileSize(file.size)}, and a browser can send up to ${fileSize(most)}. Put it on the machine Shore runs on and import it from there.`,
    )
  }
  const headers = {
    "content-type": "application/octet-stream",
    "x-shore-filename": encodeURIComponent(file.name),
  }
  return archiveIn(await post("", { body: file, headers, signal }))
}

export const removeArchive = async ({ id }: WebArchiveInfo) => {
  await post(`/${id}/remove`, { signal: soon() })
}

export function useLeftArchives() {
  const { data, error } = useQuery({
    queryKey: ["archives"],
    queryFn: list,
    refetchInterval: ({ state }) => (state.data?.archives.some(isBusy) ? OFTEN : false),
    meta: { saysItself: true },
  })
  return { archives: (data?.archives ?? []).filter(({ id }) => !handled.has(id)), error }
}

export async function exportToPath(character: string, output: string) {
  return (await run("export_character", { character, output })).archive
}

export async function importFromPath(archive: string) {
  const { character } = await run("import_character", { archive })
  await workspace.refreshNavigation()
  return character
}
