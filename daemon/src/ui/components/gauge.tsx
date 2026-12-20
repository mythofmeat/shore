import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"

export function Gauge({ name, used, note, near }: { name: string; used: number; note: string; near: boolean }) {
  const percent = Math.round(used * 100)
  return (
    <Progress
      value={Math.min(percent, 100)}
      data-near={near || undefined}
      className="justify-between gap-x-3 gap-y-1.5 py-1"
      getAriaValueText={() => `${percent}%, ${note}`}
    >
      <ProgressLabel className="font-normal">{name}</ProgressLabel>
      <ProgressValue className="ml-0">{() => [`${percent}%`, note].filter(Boolean).join(" · ")}</ProgressValue>
    </Progress>
  )
}
