import { Link } from "@tanstack/react-router"
import { PencilIcon, XIcon } from "lucide-react"
import { Options } from "@/components/options"
import { Row, RowAside, rowTarget, RowWords } from "@/components/row"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useCharacter, useProject, useReady, useThread } from "@/data/live"
import { threadLabel } from "@/data/threads"
import type { ReminderView } from "@/data/types"
import { everyWords, firstLine, sentence } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { cancelReminder } from "./actions"
import { asks } from "./asks"

function Troubles({ reminder: { failed, wake_failed: wake } }: { reminder: ReminderView }) {
  const character = useCharacter()
  const thread = useThread(wake?.thread)
  const { onDay } = useDates()
  return (
    <>
      {failed ? (
        <p className="px-2 pb-1.5 text-sm text-destructive">
          Its check failed {onDay(failed.at)}: {firstLine(failed.text)}
        </p>
      ) : null}
      {wake ? (
        <p className="px-2 pb-1.5 text-sm text-destructive">
          {character} couldn’t wake {onDay(wake.at)}, and will try again: {firstLine(wake.text)}{" "}
          {thread ? (
            <Link
              to="/c/$character/t/$thread"
              params={{ character, thread: thread.id }}
              className="underline underline-offset-4"
            >
              {threadLabel(thread)}
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  )
}

export function ReminderRow({ reminder, inProject = false }: { reminder: ReminderView; inProject?: boolean }) {
  const ready = useReady()
  const { dayAndTime } = useDates()
  const project = useProject(inProject ? undefined : reminder.project)
  const every = reminder.every === undefined ? "" : sentence(everyWords(reminder.every))
  const facts = [project?.name, every, reminder.check === undefined ? "" : "Only if its check finds something"]
  const said = facts.filter((fact) => fact !== undefined && fact !== "").join(" · ")
  const edit = () => asks.edit.openWithPayload(reminder)
  const menu = (
    <>
      <DropdownMenuItem disabled={!ready} onClick={edit}>
        <PencilIcon />
        Edit…
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!ready} onClick={() => cancelReminder(reminder)}>
        <XIcon />
        Cancel this reminder
      </DropdownMenuItem>
    </>
  )
  return (
    <li data-reminder={reminder.id}>
      <Row
        menu={menu}
        action={<Options name={firstLine(reminder.note)} menu={menu} />}
        below={<Troubles reminder={reminder} />}
      >
        <button type="button" data-row className={rowTarget} onClick={edit}>
          <RowWords name={reminder.note} facts={said} tall />
          <RowAside covered>{dayAndTime(reminder.at)}</RowAside>
        </button>
      </Row>
    </li>
  )
}
