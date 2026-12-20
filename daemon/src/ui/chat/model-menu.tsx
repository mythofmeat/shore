import { Link } from "@tanstack/react-router"
import { ModelPicker } from "@/components/model-picker"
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
      <Link
        to="/settings/$page"
        params={{ page: "models" }}
        className="self-start text-sm text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(false)}
      >
        Manage models
      </Link>
    </ModelPicker>
  )
}
