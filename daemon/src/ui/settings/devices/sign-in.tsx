import { useId, type ReactNode } from "react"
import { RefreshCwIcon } from "lucide-react"
import { CopyButton } from "@/components/copy-button"
import { Code } from "@/components/facts"
import { IconButton } from "@/components/icon-button"
import { Loading } from "@/components/loading"
import { QrCode } from "@/components/qr-code"
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useAddressForOthers, useSignInLink } from "@/data/devices"

const Copyable = ({ text, label, children }: { text: string; label: string; children?: ReactNode }) => (
  <div className="flex items-center gap-1">
    <div className="min-w-0 flex-1">
      <Code>{text}</Code>
    </div>
    {children}
    <CopyButton text={text} label={label} />
  </div>
)

export function SignInElsewhere() {
  const id = useId()
  const { address, origin, onlyHere, change } = useAddressForOthers()
  const reachable = onlyHere ? undefined : origin
  const { link, error, again, busy } = useSignInLink(reachable)
  return (
    <>
      <DialogHeader>
        <DialogTitle>Sign in another device</DialogTitle>
        <DialogDescription>
          Scan this with its camera, or open the link there. It doesn’t ask for the password.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field data-invalid={address !== "" && reachable === undefined}>
          <FieldLabel htmlFor={`${id}-address`}>This Shore’s address, as the other device reaches it</FieldLabel>
          <Input
            id={`${id}-address`}
            placeholder="my-computer:7340"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={address}
            onChange={(event) => change(event.target.value)}
          />
          {address === "" ? (
            <FieldDescription>Its name or address on your network, such as my-computer:7340.</FieldDescription>
          ) : null}
          {address !== "" && origin === undefined ? (
            <FieldError>That isn’t an address. One looks like my-computer:7340.</FieldError>
          ) : null}
          {onlyHere ? <FieldError>Only this computer can open that one.</FieldError> : null}
        </Field>
        {reachable === undefined ? null : (
          <div className="flex flex-col gap-3">
            {error ? <FieldError>{error.message}</FieldError> : null}
            {link === undefined && !error ? <Loading /> : null}
            {link === undefined ? null : (
              <>
                <div className="flex justify-center">
                  <QrCode text={link} label="The sign-in link, as a code" />
                </div>
                <Copyable text={link} label="Copy the link">
                  <IconButton label="New link" disabled={busy} onClick={again}>
                    <RefreshCwIcon />
                  </IconButton>
                </Copyable>
                <p className="text-muted-foreground">It works once, for a few minutes.</p>
              </>
            )}
            <div className="border-t pt-3">
              <p className="text-muted-foreground">From a terminal, with the password:</p>
              <Copyable text={`shore sign-in ${reachable}`} label="Copy the command" />
            </div>
          </div>
        )}
      </FieldGroup>
    </>
  )
}
