import { StarIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { favourModel, shortModel } from "@/data/models"
import { useAction } from "@/data/operations"
import type { ModelSummary } from "@/data/types"
import { cn } from "@/lib/utils"

export const StarMark = ({ on }: { on: boolean }) => <StarIcon className={cn("size-4", on && "fill-current")} />

export function Star({ model }: { model: ModelSummary }) {
  const favour = useAction(favourModel)
  const name = shortModel(model.qualified_name)
  const on = favour.isPending ? !model.favorite : model.favorite
  return (
    <IconButton
      label={model.favorite ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
      className="text-muted-foreground"
      disabled={favour.isPending}
      onClick={() => favour.mutate(model)}
    >
      <StarMark on={on} />
    </IconButton>
  )
}
