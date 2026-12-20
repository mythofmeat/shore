import { ChevronRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useDoing } from "@/data/live"
import { useAction, useOperation } from "@/data/operations"
import { run } from "@/data/shore"
import type { ThreadPinStatus, ThreadView } from "@/data/types"
import { fileSize } from "@/data/words"

const bytes = (text: string) => new TextEncoder().encode(text).length

function Part({ name, text, note }: { name: string; text: string; note?: string | undefined }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex min-h-9 w-full items-center gap-2 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
        <span className="first-letter:uppercase">{name}</span>
        {note ? <span className="text-signal">{note}</span> : null}
        <span className="ml-auto text-muted-foreground tabular-nums">{fileSize(bytes(text))}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre className="mb-3 rounded-md bg-muted/60 p-3 font-mono text-xs break-words whitespace-pre-wrap">{text}</pre>
      </CollapsibleContent>
    </Collapsible>
  )
}

function pinNote({ pin, bytes: size, shown, changed }: ThreadPinStatus) {
  if (shown === "nothing") return pin.startsWith("!") ? "runs with the next message" : "empty, or not found"
  const about = fileSize(size)
  if (shown === "cut") return `${about}, cut short because it’s too long`
  if (shown === "left_out") return `${about}, left out because it’s too long`
  return changed ? `${about}, changed since` : about
}

export function SystemPrompt({ thread }: { thread: ThreadView }) {
  const name = thread.id
  const { data } = useOperation("thread_prompt", { name })
  const refresh = useAction(() => run("thread_prompt_refresh", { name }))
  const replying = useDoing()(thread) !== undefined
  return (
    <>
      <DialogHeader>
        <DialogTitle>System prompt</DialogTitle>
        <DialogDescription>
          What the model reads before the messages in this thread. It’s read again when the prompt cache runs out or the
          thread is summed up.
        </DialogDescription>
      </DialogHeader>
      {data === undefined ? (
        <Spinner />
      ) : (
        <div className="max-h-dialog scrollbar-thin overflow-y-auto">
          {data.pins.length === 0 ? null : (
            <section className="pb-4">
              <h3 className="pb-1 font-medium">Project files</h3>
              {data.pins.map((pin) => (
                <p key={pin.pin} className="flex justify-between gap-4 py-0.5">
                  <code className="truncate font-mono text-xs leading-5">{pin.pin}</code>
                  <span className="shrink-0 text-muted-foreground">{pinNote(pin)}</span>
                </p>
              ))}
            </section>
          )}
          <div className="divide-y">
            {data.parts.map(({ label, text, changed }) => (
              <Part key={label} name={label} text={text} note={changed ? "changed since" : undefined} />
            ))}
            {data.handover === null ? null : <Part name="Summary of what came before" text={data.handover} />}
          </div>
          {data.parts.length === 0 ? <p className="text-muted-foreground">This thread has none.</p> : null}
        </div>
      )}
      <div className="flex items-center justify-between gap-4">
        <p className="text-muted-foreground">Reading it again now makes the next message cost more, once.</p>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={replying || refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? <Spinner /> : null}
          Read it again now
        </Button>
      </div>
    </>
  )
}
