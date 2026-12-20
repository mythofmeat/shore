import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLive } from "@/data/live"
import { useAction } from "@/data/operations"
import { connection } from "@/data/shore"

export function SignIn() {
  const detail = useLive((live) => (live.status === "signed_out" ? live.detail : ""))
  const state = useQuery({
    queryKey: ["sign-in"],
    queryFn: () => connection.signInState(),
    networkMode: "always",
  })
  const [password, setPassword] = useState("")
  const [again, setAgain] = useState("")
  const choosing = state.data?.password_set === false
  const differ = choosing && again !== "" && again !== password
  const signIn = useAction(
    async () => {
      if (choosing) await connection.choosePassword(password)
      await connection.signIn({ password })
    },
    { saysItself: true },
  )
  const problem = signIn.error ?? state.error

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <form
        className="flex w-full max-w-72 flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          signIn.mutate()
        }}
      >
        <h1 className="text-2xl font-medium">{choosing ? "Choose a password" : "Sign in to Shore"}</h1>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <Input
              id="password"
              type="password"
              autoComplete={choosing ? "new-password" : "current-password"}
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            {choosing ? (
              <FieldDescription>
                It protects this Shore. You’ll sign in with it from browsers, the desktop app and the command line.
              </FieldDescription>
            ) : null}
          </Field>
          {choosing ? (
            <Field data-invalid={differ}>
              <FieldLabel htmlFor="again">Password again</FieldLabel>
              <Input
                id="again"
                type="password"
                autoComplete="new-password"
                aria-invalid={differ}
                value={again}
                onChange={(event) => setAgain(event.target.value)}
              />
              {differ ? <FieldError>The passwords are different.</FieldError> : null}
            </Field>
          ) : null}
          <FieldError>{problem?.message ?? detail}</FieldError>
          <Button
            type="submit"
            disabled={signIn.isPending || !state.data || password === "" || (choosing && again !== password)}
          >
            {choosing ? "Save and sign in" : "Sign in"}
          </Button>
          {state.error ? (
            <Button variant="outline" onClick={() => void state.refetch()}>
              Try again
            </Button>
          ) : null}
        </FieldGroup>
      </form>
    </main>
  )
}
