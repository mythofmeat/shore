import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { deviceOrigin, loopbackOrigin } from "../../browser/login_link.ts"
import { base } from "./addresses"
import { useLive } from "./live"
import { setPreference, usePreferences } from "./preferences"
import { connection } from "./shore"
import type { WebDevice } from "./types"
import { listed } from "./words"

const OFTEN = 5_000
const BEFORE_IT_EXPIRES = 240_000

export const useDevices = () =>
  useQuery({
    queryKey: ["devices"],
    queryFn: () => connection.devices(),
    refetchInterval: OFTEN,
    meta: { saysItself: true },
  })

export const usePasswordSet = () =>
  useQuery({ queryKey: ["sign-in"], queryFn: () => connection.signInState() }).data?.password_set

export const signOut = () => connection.signOut()

export const signOutDevice = ({ id }: WebDevice) => connection.revokeDevice(id)

export const savePassword = (password: string, current?: string) =>
  current === undefined ? connection.choosePassword(password) : connection.changePassword(current, password)

export function useAddressForOthers() {
  const kept = usePreferences((preferences) => preferences.deviceAddress)
  const [typed, setTyped] = useState<string>()
  const address = typed ?? (kept === "" && !loopbackOrigin(location.origin) ? location.origin : kept)
  const origin = deviceOrigin(address)
  return {
    address,
    origin,
    onlyHere: origin !== undefined && loopbackOrigin(origin),
    change: (next: string) => {
      setTyped(next)
      setPreference("deviceAddress", next)
    },
  }
}

export function useSignInLink(origin: string | undefined) {
  const {
    data: code,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["sign-in code"],
    queryFn: () => connection.loginCode(),
    select: ({ code: fresh, expires_at: until }) => (until > Date.now() ? fresh : undefined),
    enabled: origin !== undefined,
    gcTime: 0,
    staleTime: BEFORE_IT_EXPIRES,
    refetchInterval: BEFORE_IT_EXPIRES,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    meta: { saysItself: true },
  })
  const link = origin === undefined || code === undefined ? undefined : `${origin}${base}/#login=${code}`
  return { link, error, again: () => void refetch(), busy: isFetching }
}

const ONLY_IN_A_WINDOW = new Set(["switch_character", "switch_thread"])

export function useOperations() {
  const { operations, requests } = useLive((live) => ({ operations: live.operations, requests: live.requests }))
  return [...requests, ...operations].filter(({ name }) => !ONLY_IN_A_WINDOW.has(name))
}

export function useOperationLabels() {
  const operations = useOperations()
  return (names: readonly string[]) =>
    listed(names.map((name) => operations.find((operation) => operation.name === name)?.label ?? name))
}

export const makeKey = (name: string, operations: readonly string[]) => connection.automationKey(name, operations)

export const keyExample = (token: string, operation = "status") =>
  [
    `curl -X POST ${location.origin}/api/op/${operation} \\`,
    `  -H "Authorization: Bearer ${token}" \\`,
    `  -H "Content-Type: application/json" -d '{}'`,
  ].join("\n")
