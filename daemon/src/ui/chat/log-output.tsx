import { Fragment } from "react"
import { Button } from "@/components/ui/button"
import { useAction, useOperation } from "@/data/operations"
import { run } from "@/data/shore"
import { chatLogMessageId, messageCopyLabel } from "@/data/transcript"
import type { MessageCopy } from "@/data/types"

function Copy({ copy }: { copy: MessageCopy }) {
  const { thread, segment: index, excluded } = copy
  const toggle = useAction(() =>
    run("segments", { action: excluded ? "include" : "exclude", index: index ?? 0, thread }),
  )
  return (
    <span className="ml-2 inline-flex items-center gap-1 font-sans text-muted-foreground">
      {messageCopyLabel(copy)}
      {index === null ? null : (
        <Button
          variant="outline"
          size="xs"
          disabled={toggle.isPending}
          aria-label={`${excluded ? "Let search find" : "Leave out of search"} part ${index} of ${thread}`}
          onClick={() => toggle.mutate()}
        >
          {excluded ? "Let search find it" : "Leave out of search"}
        </Button>
      )}
    </span>
  )
}

export function LogOutput({ output }: { output: string }) {
  const lines = output.split("\n")
  const ids = [...new Set(lines.flatMap((line) => chatLogMessageId(line) ?? []))]
  const { data } = useOperation("segments", { action: "find", msg_ids: ids }, { enabled: ids.length > 0 })
  const found = data !== undefined && "found" in data ? data.found : []
  return lines.map((line, row) => {
    const id = chatLogMessageId(line)
    return (
      <Fragment key={row}>
        {line}
        {found
          .filter((message) => message.msg_id === id)
          .flatMap(({ copies }) => copies)
          .map((copy) => (
            <Copy key={`${copy.thread} ${copy.segment}`} copy={copy} />
          ))}
        {row < lines.length - 1 ? "\n" : null}
      </Fragment>
    )
  })
}
