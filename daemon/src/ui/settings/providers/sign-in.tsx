import { useEffect, useId, useRef, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { useAction } from "@/data/operations"
import { cancelSignIn, finishSignIn, isLogin, signsInItself, startSignIn } from "@/data/providers"
import type { CredentialStatus, ProviderStatus, SignInStarted } from "@/data/types"
import { time } from "@/lib/dates"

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
  const [refused, setRefused] = useState(false)
  const waiting = useRef<SignInStarted>(undefined)
  const gone = useRef(false)

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (waiting.current !== undefined) void cancelSignIn(waiting.current)
    }
  }, [])

  async function begin() {
    const next = await startSignIn(provider, credential, name.trim())
    if (gone.current) {
      await cancelSignIn(next)
      return
    }
    waiting.current = next
    setStarted(next)
    setRefused(false)
    setCode("")
    window.open(next.url, "_blank", "noopener,noreferrer")
  }

  const again = useAction(async (last: SignInStarted) => {
    await cancelSignIn(last)
    await begin()
  })

  async function finish(now: SignInStarted) {
    try {
      const { message } = await finishSignIn(now, code.trim())
      waiting.current = undefined
      toast.add({ title: message })
    } catch (error) {
      setRefused(true)
      throw error
    }
  }

  const title = credential !== undefined && isLogin(credential) ? `Sign ${credential.name} in again` : "Sign in"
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
        {credential === undefined ? (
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
      key={started.url}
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
      {refused ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={again.isPending}
          onClick={() => again.mutate(started)}
        >
          Start over with a new code
        </Button>
      ) : null}
    </DialogForm>
  )
}
