import { ModelPicker } from "@/components/model-picker"
import { TextLink } from "@/components/text-link"
import type { ModelChoice } from "@/data/models"
import { useMenu } from "@/data/open"

export function ModelMenu({ choice }: { choice: ModelChoice }) {
  const { open, setOpen } = useMenu("model")
  return (
    <ModelPicker
      choice={choice}
      open={open}
      setOpen={setOpen}
      variant="ghost"
      size="sm"
      className="ml-auto min-w-0 shrink font-normal text-muted-foreground"
    >
      <TextLink
        quiet
        to="/settings/$page"
        params={{ page: "models" }}
        className="self-start text-sm"
        onClick={() => setOpen(false)}
      >
        Manage models
      </TextLink>
    </ModelPicker>
  )
}
