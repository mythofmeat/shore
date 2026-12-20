import { createDialogHandle } from "@/components/ui/dialog"
import type { ProjectView } from "@/data/types"

export const asks = {
  create: createDialogHandle<{ folder?: string }>(),
  edit: createDialogHandle<ProjectView>(),
  archive: createDialogHandle<ProjectView>(),
  newFolder: createDialogHandle<ProjectView>(),
  renameFolder: createDialogHandle<string>(),
}
