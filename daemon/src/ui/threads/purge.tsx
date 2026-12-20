import { useId, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { TextLink } from "@/components/text-link"
import { Button } from "@/components/ui/button"
import { DialogClose, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { useCharacter, useLive } from "@/data/live"
import { purge, pushUndo, type Purging } from "@/data/messages"
import { openCharacter } from "@/data/characters"
import { threadLabel } from "@/data/threads"
import type { Purged, PurgeCommit, PurgeReader } from "@/data/types"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { asks } from "./asks"

const leftovers = ({ pushed, moved, readers, handovers }: Purged) =>
  pushed.length + moved.length + readers.length + handovers.length

export async function purgeAndTell(what: Purging) {
  const { purged, notes } = await purge(what)
  for (const note of notes) toast.add({ title: note })
  if (leftovers(purged) > 0) {
    asks.purged.openWithPayload(purged)
    return
  }
  const { messages } = purged.removed
  toast.add({
    title: `Purged ${many(messages, "message")} and everything stored about ${messages === 1 ? "it" : "them"}`,
  })
}

export function Purge({ name, what, close }: { name: string; what: Purging; close: () => void }) {
  return (
    <DialogForm
      title={`Purge ${name}?`}
      description="Wipes its messages, with their tool calls, pictures and stored copies. This can’t be undone."
      action="Purge"
      destructive
      close={close}
      submit={() => purgeAndTell(what)}
    />
  )
}

export function RollBack({ character, close }: { character: string; close: () => void }) {
  const id = useId()
  const [since, setSince] = useState("")
  return (
    <DialogForm
      title={`Roll ${character} back?`}
      description="Wipes every message in every thread from this moment on, with the replies, summaries, pictures and stored copies. This can’t be undone."
      action="Roll back"
      destructive
      disabled={Number.isNaN(Date.parse(since))}
      close={close}
      submit={async () => {
        await openCharacter(character)
        return purgeAndTell({ since: new Date(since).toISOString() })
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Back to</FieldLabel>
        <Input
          id={id}
          type="datetime-local"
          autoFocus
          value={since}
          onChange={(event) => setSince(event.target.value)}
        />
      </Field>
    </DialogForm>
  )
}

const how: Record<PurgeReader["matched"], string> = {
  id: "looked up a purged message",
  time: "looked at the purged stretch of time",
  text: "quoted purged text",
}

function Commits({ title, commits }: { title: string; commits: PurgeCommit[] }) {
  if (commits.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">{title}</h3>
      {commits.map((commit) => {
        const undo = pushUndo(commit)
        return (
          <div key={`${commit.repo} ${commit.ref}`} className="flex flex-col gap-1">
            <span className="break-all text-muted-foreground">
              {commit.repo}, {commit.ref.replace(/^refs\/(heads|remotes)\//, "")}, {commit.from.slice(0, 12)} to{" "}
              {commit.to.slice(0, 12)}
            </span>
            {undo === undefined ? null : (
              <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs break-all">{undo}</code>
            )}
          </div>
        )
      })}
    </section>
  )
}

function ThreadLink({ id, close }: { id: string; close: () => void }) {
  const character = useCharacter()
  const thread = useLive((live) => live.threads.find((each) => each.id === id))
  return (
    <TextLink to="/c/$character/t/$thread" params={{ character, thread: id }} onClick={close}>
      {thread ? threadLabel(thread) : id}
    </TextLink>
  )
}

export function Leftovers({ purged, close }: { purged: Purged; close: () => void }) {
  const { pushed, moved, readers, handovers, removed } = purged
  const { dayAndTime } = useDates()
  return (
    <>
      <DialogHeader>
        <DialogTitle>Purged {many(removed.messages, "message")}, but some traces are left</DialogTitle>
      </DialogHeader>
      <div className="flex max-h-dialog scrollbar-thin flex-col gap-5 overflow-y-auto">
        <Commits title="Commits already pushed. To undo one, run the command below it." commits={pushed} />
        <Commits title="Branches that changed since" commits={moved} />
        {readers.length === 0 ? null : (
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">Later turns that read it, and may still mention it</h3>
            {readers.map(({ thread, msg_id: id, at, tool, matched }) => (
              <p key={`${thread} ${id} ${tool}`} className="text-muted-foreground">
                <ThreadLink id={thread} close={close} />, {dayAndTime(at)}: {tool} {how[matched]}
              </p>
            ))}
          </section>
        )}
        {handovers.length === 0 ? null : (
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">Summaries written since, which may still mention it</h3>
            {handovers.map(({ thread, segment }) => (
              <p key={`${thread} ${segment}`} className="text-muted-foreground">
                <ThreadLink id={thread} close={close} />, part {segment}
              </p>
            ))}
          </section>
        )}
      </div>
      <DialogFooter>
        <DialogClose render={<Button />}>Done</DialogClose>
      </DialogFooter>
    </>
  )
}
