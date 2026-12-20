import { toast } from "@/components/ui/toast"
import { history, threadAddress } from "@/data/addresses"
import { perform, run, workspace } from "@/data/shore"
import { namedThread, threadLabel } from "@/data/threads"
import type { ThreadView } from "@/data/types"

function change(work: () => Promise<unknown>) {
  perform(() =>
    work().catch(async (error: unknown) => {
      await workspace.refreshThreads()
      throw error
    }),
  )
}

export function pinThread({ id }: ThreadView, pinned: boolean) {
  change(async () => workspace.applyThreadListing(await run("thread_pin", { name: id, pinned })))
}

export function moveThread({ id }: ThreadView, project: string | null) {
  change(async () => workspace.applyThreadListing(await run("thread_project", { name: id, project })))
}

export function hideThread(thread: ThreadView, hidden: boolean) {
  change(async () => {
    workspace.applyThreadListing(await run("thread_hide", { name: thread.id, hidden }))
    if (!hidden) return
    const notice = toast.add({
      title: `“${threadLabel(thread)}” is now under Hidden`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(notice)
          hideThread(thread, false)
        },
      },
    })
  })
}

export function markWaiting({ id }: ThreadView) {
  change(() => run("mark_thread_later", { name: id }))
}

export function markDone({ id }: ThreadView) {
  workspace.noteThreadDone(id)
  change(() => run("mark_thread_read", { name: id, done: true }))
}

export function unarchiveThread(thread: ThreadView) {
  change(async () => {
    const { character, projects } = workspace.getSnapshot()
    const project = projects.find(({ id }) => id === thread.project)
    const listing = await run("unarchive_thread", { name: thread.id })
    workspace.applyThreadListing(listing)
    if (project?.archived !== undefined) {
      toast.add({ title: `“${threadLabel(thread)}” is back, and so is its project ${project.name}` })
    }
    const isOpen = workspace.getSnapshot().thread === thread.id
    const renamed = listing.threads.some(({ id }) => id === thread.id) ? undefined : thread.archived_name
    if (character !== null && isOpen && renamed !== undefined) history.replace(threadAddress(character, renamed))
  })
}

export async function renameThread({ id, label = "" }: ThreadView, title: string) {
  if (title !== label) await run("thread_label", { name: id, label: title === "" ? null : title })
  await workspace.refreshThreads()
}

export async function suggestTitle({ id }: ThreadView) {
  await run("thread_label", { name: id, auto: true })
  await workspace.refreshThreads()
}

export async function archiveThreads(threads: ThreadView[], exclude: boolean) {
  const name = threads.map(({ id }) => id)
  await run("archive_thread", exclude ? { name, exclude } : { name }).finally(() => workspace.refreshThreads())
}

export async function forkThread({ id }: ThreadView, title: string, turns: number | undefined) {
  const { character, threads } = workspace.getSnapshot()
  const named = namedThread(
    title,
    threads.map((thread) => thread.id),
  )
  const { fork } = await run("fork_thread", { name: named.id, from: id, ...(turns === undefined ? {} : { turns }) })
  if (named.label !== undefined) await run("thread_label", { name: fork.thread, label: named.label })
  if (character !== null) history.push(threadAddress(character, fork.thread))
}
