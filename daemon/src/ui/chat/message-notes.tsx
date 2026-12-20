import { usePreferences } from "@/data/preferences"
import type { MessageNote } from "@/data/types"

type Places = MessageNote["place"][]

export function MessageNotes({ notes, places }: { notes: MessageNote[] | undefined; places?: Places }) {
  const shown = usePreferences((preferences) => preferences.showNotes)
  const here = notes?.filter(({ place }) => !places || places.includes(place)) ?? []
  if (!shown || here.length === 0) return null
  return (
    <div className="flex w-full flex-col gap-1 border-l-2 pl-3 text-sm whitespace-pre-wrap text-muted-foreground">
      {here.map(({ place, text }, index) => (
        <p key={index}>
          {place === "instead" ? <span className="font-medium">Sent to the model instead: </span> : null}
          {text}
        </p>
      ))}
    </div>
  )
}
