import { createDialogHandle } from "@/components/ui/dialog"
import type { ReminderView } from "@/data/types"

export const asks = {
  create: createDialogHandle<{ project?: string | undefined }>(),
  edit: createDialogHandle<ReminderView>(),
}
