import { useEffect, useId, useRef, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { signsInItself, startSignIn } from "@/data/providers"
import { run } from "@/data/shore"
import type { CredentialStatus, ProviderStatus, SignInStarted } from "@/data/types"
import { time } from "@/lib/dates"

type Place = Pick<SignInStarted, "provider" | "credential">

const drop = ({ provider, credential }: Place) => run("cancel_sign_in", { provider, credential }).catch(() => undefined)

export function SignIn({
  provider,
  credential,
  close,
}: {
  provider: ProviderStatus
  credential: CredentialStatus | undefined
  close: () => void
}) {
  const id = useId()
  const google = signsInItself(provider)
  const [name, setName] = useState("")
  const [code, setCode] = useState("")
  const [started, setStarted] = useState<SignInStarted>()
  const waiting = useRef<Place>(undefined)

  useEffect(
    () => () => {
      if (waiting.current !== undefined) void drop(waiting.current)
    },
    [],
  )

  async function begin() {
    const next = await startSignIn(provider, credential, name.trim())
    waiting.current = next
    setStarted(next)
    window.open(next.url, "_blank", "noopener,noreferrer")
  }

  async function finish({ provider: at, credential: login }: SignInStarted) {
    const { message } = await run("finish_sign_in", { provider: at, credential: login, code: code.trim() })
    waiting.current = undefined
    toast.add({ title: message })
  }

  const title = credential === undefined || google ? "Sign in" : `Sign ${credential.name} in again`
  const who = google ? "Google" : "Claude"

  if (started === undefined) {
    return (
      <DialogForm
        key="begin"
        title={title}
        description={`${who}’s sign-in page opens in a new tab. When you’re done there, it shows a code to paste here.`}
        action="Open the sign-in page"
        close={() => undefined}
        submit={begin}
      >
        {credential === undefined && !google ? (
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name (optional)</FieldLabel>
            <Input
              id={`${id}-name`}
              spellCheck={false}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <FieldDescription>It’s called after its email address if you leave this empty.</FieldDescription>
          </Field>
        ) : null}
      </DialogForm>
    )
  }
  return (
    <DialogForm
      key="finish"
      title={title}
      description={
        <>
          If nothing opened,{" "}
          <a href={started.url} target="_blank" rel="noopener noreferrer">
            open the page yourself
          </a>
          .
        </>
      }
      action="Sign in"
      disabled={code.trim() === ""}
      close={close}
      submit={() => finish(started)}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-code`}>{google ? "Code, or the address you ended up at" : "Code"}</FieldLabel>
        <Input
          id={`${id}-code`}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <FieldDescription>It works until {time(started.expires_at)}.</FieldDescription>
      </Field>
    </DialogForm>
  )
}
