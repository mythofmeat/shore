import { toast } from "@/components/ui/toast"
import { checkCredential, fetchEveryModel, fetchModels, updateProvider } from "@/data/providers"
import type { CredentialStatus, ProviderStatus } from "@/data/types"
import { useAction } from "@/data/operations"

const useTold = <Input>(work: (input: Input) => Promise<string>) =>
  useAction(async (input: Input) => {
    toast.add({ title: await work(input) })
  })

export const useFetchModels = () => useTold(fetchModels)

export const useFetchEveryModel = () => useTold(fetchEveryModel)

export const useCheck = (provider: ProviderStatus) =>
  useTold((credential: CredentialStatus) => checkCredential(provider, credential))

export const useTurn = (provider: ProviderStatus) =>
  useAction((enabled: boolean) => updateProvider(provider, { enabled }))
