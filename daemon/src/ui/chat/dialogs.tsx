import { useState } from "react"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { PictureDialog } from "@/components/picture"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { toast } from "@/components/ui/toast"
import { percentFull, sumUp, useContextUse } from "@/data/context"
import { saveHandover } from "@/data/earlier"
import { useCharacter } from "@/data/live"
import { addSystemMessage } from "@/data/messages"
import { useReasons } from "@/data/marks"
import { anotherTake } from "@/data/sending"
import { perform } from "@/data/shore"
import { AllAnswers } from "./all-answers"
import { asks } from "./asks"
import { Pictures } from "./pictures"
import { Leftovers, Purge, Remove } from "./remove"
import { SystemPrompt } from "./system-prompt"

function Take({ close }: { close: () => void }) {
  const [reason, setReason] = useState("")
  const [tags, setTags] = useState<string[]>([])
  const offered = useReasons("dislike")
  return (
    <DialogForm
      title="Another take"
      description="The character sees the answers so far and tries something else. What you say here is kept as a dislike of the current answer."
      action="Ask"
      close={close}
      submit={async () => perform(() => anotherTake(reason.trim(), tags))}
    >
      {offered.length > 0 ? (
        <Field>
          <FieldLabel id="take-tags">What was wrong?</FieldLabel>
          <ToggleGroup
            aria-labelledby="take-tags"
            multiple
            size="sm"
            variant="outline"
            className="flex-wrap"
            value={tags}
            onValueChange={setTags}
          >
            {offered.map((tag) => (
              <ToggleGroupItem key={tag} value={tag}>
                {tag}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor="take-reason">Anything else? (optional)</FieldLabel>
        <Textarea id="take-reason" autoFocus value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
    </DialogForm>
  )
}

function SumUp({ close }: { close: () => void }) {
  const name = useCharacter()
  const use = useContextUse()
  const full = use === undefined ? 0 : percentFull(use)
  const [focus, setFocus] = useState("")
  const [keep, setKeep] = useState("")
  return (
    <DialogForm
      title="Sum up this thread"
      description={`${name} writes a summary and carries on from it. Everything before stays readable at the top of the thread.${full > 0 ? ` The thread is ${full}% full.` : ""}`}
      action="Sum it up"
      close={close}
      submit={async () =>
        perform(async () => {
          toast.add({ title: await sumUp(focus.trim(), keep === "" ? undefined : Number(keep)) })
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="sum-up-focus">What matters most? (optional)</FieldLabel>
        <Textarea id="sum-up-focus" autoFocus value={focus} onChange={(event) => setFocus(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="sum-up-keep">Turns to keep word for word (optional)</FieldLabel>
        <Input
          id="sum-up-keep"
          inputMode="numeric"
          className="w-24"
          value={keep}
          onChange={(event) => setKeep(event.target.value.replace(/\D/g, ""))}
        />
      </Field>
    </DialogForm>
  )
}

function Handover({ text, close }: { text: string; close: () => void }) {
  const name = useCharacter()
  const [draft, setDraft] = useState(text)
  return (
    <DialogForm
      title={text === "" ? "Write a summary" : "Edit the summary"}
      action="Save"
      disabled={draft.trim() === text.trim()}
      close={close}
      submit={() => saveHandover(draft.trim())}
    >
      <Field>
        <FieldLabel htmlFor="handover">What came before</FieldLabel>
        <Textarea
          id="handover"
          autoFocus
          className="max-h-96 min-h-60"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <FieldDescription>
          {name} reads this in place of the earlier messages, from the next message on. Leave it empty to remove it.
        </FieldDescription>
      </Field>
    </DialogForm>
  )
}

function SystemMessage({ close }: { close: () => void }) {
  const [text, setText] = useState("")
  return (
    <DialogForm
      title="Add a system message"
      description="It’s added to the thread without asking for a reply."
      action="Add"
      disabled={text.trim() === ""}
      close={close}
      submit={() => addSystemMessage(text.trim())}
    >
      <Textarea aria-label="System message" autoFocus value={text} onChange={(event) => setText(event.target.value)} />
    </DialogForm>
  )
}

export function ChatDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.remove}>
        {(message, close) => <Remove message={message} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.purge}>
        {({ name, what }, close) => <Purge name={name} what={what} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.purged} className="sm:max-w-2xl">
        {(purged) => <Leftovers purged={purged} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.answers} className="sm:max-w-3xl">
        {(message, close) => <AllAnswers message={message} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.take}>{(_, close) => <Take close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.sumUp}>{(_, close) => <SumUp close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.handover} className="sm:max-w-2xl">
        {({ text }, close) => <Handover text={text} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.pictures} className="sm:max-w-3xl">
        {() => <Pictures />}
      </PayloadDialog>
      <PayloadDialog handle={asks.prompt} className="sm:max-w-3xl">
        {(thread) => <SystemPrompt thread={thread} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.system}>{(_, close) => <SystemMessage close={close} />}</PayloadDialog>
      <PictureDialog />
    </>
  )
}
