import { useState } from "react"
import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  explain,
  giveReasons,
  rate,
  stopExplaining,
  unrate,
  useExplaining,
  useReasons,
  wholeMark,
  type Rated,
} from "@/data/marks"
import { useAction } from "@/data/operations"
import type { AttemptMarks, MarkKind, MarkView } from "@/data/types"

const thumbs = { like: ThumbsUpIcon, dislike: ThumbsDownIcon }
const names = { like: "Like", dislike: "Dislike" }

export const reasonsOf = ({ tags, reason }: MarkView) => [...tags, ...(reason === null ? [] : [reason])].join(", ")

function Tags({
  kind,
  held,
  chosen,
  choose,
}: {
  kind: MarkKind
  held: string[]
  chosen: string[]
  choose: (tags: string[]) => void
}) {
  const offered = [...new Set([...useReasons(kind), ...held])]
  if (offered.length === 0) return null
  return (
    <ToggleGroup
      aria-label="Reasons"
      multiple
      size="sm"
      variant="outline"
      className="flex-wrap"
      value={chosen}
      onValueChange={choose}
    >
      {offered.map((tag) => (
        <ToggleGroupItem key={tag} value={tag}>
          {tag}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function Reasons({ rated, mark }: { rated: Rated; mark: MarkView }) {
  const [tags, setTags] = useState(mark.tags)
  const [reason, setReason] = useState(mark.reason ?? "")
  const save = useAction(() => giveReasons(rated, mark.phrase, { kind: mark.kind, tags, reason }))
  const remove = useAction(() => unrate(rated, mark.phrase))
  const busy = save.isPending || remove.isPending
  const title = mark.kind === "like" ? "What was good about it?" : "What was wrong with it?"

  return (
    <PopoverContent align="start" className="w-80 gap-3 p-3" aria-label={title}>
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate()
        }}
      >
        <Field className="gap-2">
          <FieldLabel htmlFor="rating-reason">{title}</FieldLabel>
          <Tags kind={mark.kind} held={mark.tags} chosen={tags} choose={setTags} />
          <Textarea
            id="rating-reason"
            autoFocus
            className="min-h-16"
            placeholder="In your own words (optional)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return
              event.preventDefault()
              save.mutate()
            }}
          />
        </Field>
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => remove.mutate()}>
            Remove
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </PopoverContent>
  )
}

function Thumb({ kind, rated, attempt }: { kind: MarkKind; rated: Rated; attempt: AttemptMarks | undefined }) {
  const explaining = useExplaining(rated)
  const press = useAction(() => rate(rated, kind))
  const mark = wholeMark(attempt)
  const on = mark?.kind === kind
  const Icon = thumbs[kind]
  return (
    <Popover
      open={on && explaining?.phrase === null}
      onOpenChange={(open) => (open ? press.mutate() : stopExplaining())}
    >
      <PopoverTrigger render={<IconButton label={names[kind]} aria-pressed={on} disabled={press.isPending} />}>
        <Icon className={on ? "fill-current" : undefined} />
      </PopoverTrigger>
      {on ? <Reasons rated={rated} mark={mark} /> : null}
    </Popover>
  )
}

export function Thumbs({ rated, attempt }: { rated: Rated; attempt: AttemptMarks | undefined }) {
  return (
    <>
      <Thumb kind="like" rated={rated} attempt={attempt} />
      <Thumb kind="dislike" rated={rated} attempt={attempt} />
    </>
  )
}

function PhraseMark({ rated, mark }: { rated: Rated; mark: MarkView }) {
  const explaining = useExplaining(rated)
  const Icon = thumbs[mark.kind]
  const why = reasonsOf(mark)
  return (
    <Popover
      open={explaining?.phrase === mark.phrase}
      onOpenChange={(open) => (open ? explain(rated, mark.phrase) : stopExplaining())}
    >
      <PopoverTrigger
        render={<Button variant="ghost" size="sm" className="-ml-2.5 max-w-full font-normal text-muted-foreground" />}
      >
        <Icon role="img" aria-label={mark.kind === "like" ? "Liked" : "Disliked"} />
        <span className="truncate">
          “{mark.phrase}”{why === "" ? "" : `: ${why}`}
        </span>
      </PopoverTrigger>
      <Reasons rated={rated} mark={mark} />
    </Popover>
  )
}

export function PhraseMarks({ rated, attempt }: { rated: Rated; attempt: AttemptMarks | undefined }) {
  const marks = attempt?.marks.filter(({ phrase }) => phrase !== null) ?? []
  if (marks.length === 0) return null
  return (
    <div className="flex flex-col items-start">
      {marks.map((mark) => (
        <PhraseMark key={mark.phrase} rated={rated} mark={mark} />
      ))}
    </div>
  )
}
