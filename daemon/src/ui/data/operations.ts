import {
  keepPreviousData,
  MutationCache,
  onlineManager,
  QueryClient,
  useMutation,
  useQuery,
} from "@tanstack/react-query"
import type { OperationInput, OperationName } from "../../operations/types.ts"
import { useLive } from "./live"
import { connection, report, run } from "./shore"

onlineManager.setEventListener((setConnected) => {
  const tell = () => setConnected(connection.status === "ready")
  tell()
  return connection.subscribe(tell)
})

export const client: QueryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, placeholderData: keepPreviousData },
    mutations: { networkMode: "always" },
  },
  mutationCache: new MutationCache({
    onError: (error, _input, _context, mutation) => {
      if (mutation.meta?.["saysItself"] !== true) report(error)
    },
    onSettled: () => client.invalidateQueries(),
  }),
})

export function useOperation<Name extends OperationName>(
  name: Name,
  input: OperationInput<Name>,
  { enabled = true, after = [] }: { enabled?: boolean; after?: unknown[] } = {},
) {
  const place = useLive((live) => [live.character, live.thread])
  return useQuery({ queryKey: [name, input, ...place, ...after], queryFn: () => run(name, input), enabled })
}

export function useAction<Input = void, Result = unknown>(
  work: (input: Input) => Promise<Result>,
  { saysItself = false }: { saysItself?: boolean } = {},
) {
  return useMutation({ mutationFn: work, meta: { saysItself } })
}
