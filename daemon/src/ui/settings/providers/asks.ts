import { createDialogHandle } from "@/components/ui/dialog"
import type { CredentialStatus, ProviderStatus } from "@/data/types"

export interface Held {
  provider: ProviderStatus
  credential: CredentialStatus
}

export const asks = {
  add: createDialogHandle<object>(),
  remove: createDialogHandle<ProviderStatus>(),
  addKey: createDialogHandle<ProviderStatus>(),
  replaceKey: createDialogHandle<Held>(),
  signIn: createDialogHandle<{ provider: ProviderStatus; credential?: CredentialStatus }>(),
  renameKey: createDialogHandle<Held>(),
  limitKey: createDialogHandle<Held>(),
  removeKey: createDialogHandle<Held>(),
}
