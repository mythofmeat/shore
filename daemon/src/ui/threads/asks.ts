import { createDialogHandle } from "@/components/ui/dialog"
import type { ThreadView } from "@/data/types"

export const asks = {
  rename: createDialogHandle<ThreadView>(),
  archive: createDialogHandle<ThreadView[]>(),
  fork: createDialogHandle<ThreadView>(),
}
