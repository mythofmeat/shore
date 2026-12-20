import { useEffect, useRef } from "react"
import {
  keepPreviousData,
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
  useMutation,
  useQuery,
} from "@tanstack/react-query"
import type { OperationInput, OperationName } from "../../operations/types.ts"
import { useLive } from "./live"
import { connection, report, run } from "./shore"

onlineManager.setEventListener((setConnected) =>
  connection.subscribe(() => setConnected(connection.status === "ready")),
)

export const client: QueryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, placeholderData: keepPreviousData },
    mutations: { networkMode: "always" },
  },
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (query.meta?.["saysItself"] !== true && connection.status === "ready") report(error)
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _input, _context, mutation) => {
      if (mutation.meta?.["saysItself"] !== true) report(error)
    },
    onSettled: () => client.invalidateQueries(),
  }),
})

export interface Asking {
  enabled?: boolean
  after?: unknown[]
  every?: number
  saysItself?: boolean
}

export function useOperation<Name extends OperationName>(
  name: Name,
  input: OperationInput<Name>,
  { enabled = true, after = [], every, saysItself = false }: Asking = {},
) {
  const place = useLive((live) => [live.character, live.thread])
  return useQuery({
    queryKey: [name, input, ...place, ...after],
    queryFn: () => run(name, input),
    enabled,
    ...(every === undefined ? {} : { refetchInterval: every }),
    meta: { saysItself },
  })
}

export function useAction<Input = void, Result = unknown>(
  work: (input: Input) => Promise<Result>,
  { saysItself = false }: { saysItself?: boolean } = {},
) {
  const shown = useRef<boolean>(undefined)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  const mutationFn = (input: Input) =>
    work(input).catch((error: unknown) => {
      if (saysItself && !shown.current) report(error)
      throw error
    })
  return useMutation({ mutationFn, meta: { saysItself } })
}
