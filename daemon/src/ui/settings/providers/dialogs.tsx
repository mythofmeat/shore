import { useNavigate } from "@tanstack/react-router"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { providerName } from "@/data/providers"
import { run } from "@/data/shore"
import type { ProviderStatus } from "@/data/types"
import { AddProvider } from "./add-provider"
import { asks } from "./asks"
import { AddKey, LimitKey, RemoveKey, RenameKey, ReplaceKey } from "./key-dialogs"
import { SignIn } from "./sign-in"

function Remove({ provider, close }: { provider: ProviderStatus; close: () => void }) {
  const navigate = useNavigate()
  const name = providerName(provider.name)
  return (
    <DialogForm
      title={`Remove ${name}?`}
      description="Its keys, logins and limits go with it. Shore won’t do it while a character or a thread still uses one of its models."
      action="Remove"
      destructive
      close={close}
      submit={async () => {
        await run("remove_provider", { provider: provider.name })
        await navigate({ to: "/settings/$page", params: { page: "providers" } })
      }}
    />
  )
}

export function ProviderDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.add}>{(_, close) => <AddProvider close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.remove}>
        {(provider, close) => <Remove provider={provider} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.addKey}>
        {(provider, close) => <AddKey provider={provider} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.replaceKey}>{(held, close) => <ReplaceKey {...held} close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.signIn}>
        {({ provider, credential }, close) => <SignIn provider={provider} credential={credential} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.renameKey}>{(held, close) => <RenameKey {...held} close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.limitKey}>{(held, close) => <LimitKey {...held} close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.removeKey}>{(held, close) => <RemoveKey {...held} close={close} />}</PayloadDialog>
    </>
  )
}
