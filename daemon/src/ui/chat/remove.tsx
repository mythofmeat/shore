import { useId, useState } from "react"
import { Link } from "@tanstack/react-router"
import { DialogForm } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { DialogClose, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { useCharacter, useLive } from "@/data/live"
import { deleteMessage, purge, pushUndo, type Purging } from "@/data/messages"
import { threadLabel } from "@/data/threads"
import type { Message, Purged, PurgeCommit, PurgeReader } from "@/data/types"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { asks } from "./asks"

const leftovers = ({ pushed, moved, readers, handovers }: Purged) =>
  pushed.length + moved.length + readers.length + handovers.length

async function purgeAndTell(what: Purging) {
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

export function Remove({ message, close }: { message: Message; close: () => void }) {
  const id = useId()
  const [everywhere, setEverywhere] = useState(false)
  const reply = message.role === "assistant"
  return (
    <DialogForm
      title="Delete this message?"
      description="It leaves the thread, and the character no longer sees it."
      action={everywhere ? "Purge" : "Delete"}
      destructive
      close={close}
      submit={async () => {
        if (everywhere) return purgeAndTell({ refs: [message.msg_id] })
        const { note } = await deleteMessage(message)
        if (note !== undefined) toast.add({ title: note })
      }}
    >
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={id}>Purge it everywhere</FieldLabel>
          <FieldDescription>
            {reply
              ? "Also wipes its tool calls, pictures and stored copies. This can’t be undone."
              : "Also wipes every reply up to your next message, with their tool calls, pictures and stored copies. This can’t be undone."}
          </FieldDescription>
        </FieldContent>
        <Switch id={id} checked={everywhere} onCheckedChange={setEverywhere} />
      </Field>
    </DialogForm>
  )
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

function ThreadLink({ id }: { id: string }) {
  const character = useCharacter()
  const thread = useLive((live) => live.threads.find((each) => each.id === id))
  return (
    <DialogClose
      nativeButton={false}
      render={
        <Link
          to="/c/$character/t/$thread"
          params={{ character, thread: id }}
          className="underline underline-offset-3 hover:text-foreground"
        />
      }
    >
      {thread ? threadLabel(thread) : id}
    </DialogClose>
  )
}

export function Leftovers({ purged }: { purged: Purged }) {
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
                <ThreadLink id={thread} />, {dayAndTime(at)}: {tool} {how[matched]}
              </p>
            ))}
          </section>
        )}
        {handovers.length === 0 ? null : (
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">Summaries written since, which may still mention it</h3>
            {handovers.map(({ thread, segment }) => (
              <p key={`${thread} ${segment}`} className="text-muted-foreground">
                <ThreadLink id={thread} />, part {segment}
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
