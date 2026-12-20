import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { listRequests, requestHistory } from "../../browser/request_history.ts"
import { hourRanges } from "../../browser/settings/format.ts"
import { useCharacter, useLive } from "./live"
import { shortModel } from "./models"
import { useOperation } from "./operations"
import { providerName } from "./providers"
import { workspace } from "./shore"
import { compact } from "./spending"
import { threadLabel, threadsByCharacter } from "./threads"
import type { CallSummary, ErrorLogResult, RunningWork, StatusReport, WebRequestInfo } from "./types"
import { useUsageSummary } from "./usage"
import { listed, many, sentence } from "./words"

const OFTEN = 10_000
const CALLS = 10
const ERRORS = 5
const BY_ITSELF = new Set(["mark_thread_read"])

function useAbout<Name extends "status" | "call_log" | "error_log">(
  name: Name,
  input: Parameters<typeof useOperation<Name>>[1],
) {
  const enabled = useCharacter() !== ""
  return useOperation<Name>(name, input, { enabled, every: OFTEN, saysItself: true })
}

export const useStatus = () => useAbout("status", {})

export function useCalls() {
  const { data, error } = useAbout("call_log", { count: CALLS })
  return { log: data !== undefined && "entries" in data ? data : undefined, error }
}

export const useErrors = () => useAbout("error_log", { count: ERRORS }).data

export function useThreadTitles() {
  const everyone = useLive(({ characters, character, threads, allThreads }) => ({
    characters,
    character,
    threads,
    allThreads,
  }))
  const known = new Map(
    threadsByCharacter(everyone).map(({ character, threads }) => [
      character,
      new Map(threads.map((thread) => [thread.id, threadLabel(thread)])),
    ]),
  )
  return (character: string, thread: string) => known.get(character)?.get(thread)
}

const doing: Record<RunningWork["kind"], string> = {
  message: "is replying",
  wake: "is awake",
  compaction: "is summing up",
}

export const workWords = ({ character, kind }: RunningWork) => `${character} ${doing[kind]}`

export function durationText(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

const cutShort = new Set(["max_tokens", "length"])

export const callFacts = ({ model, duration_ms, finish_reason }: CallSummary) =>
  [
    model ?? "",
    duration_ms === null ? "" : durationText(duration_ms),
    cutShort.has(finish_reason ?? "") ? "stopped at the longest reply allowed" : "",
  ]
    .filter(Boolean)
    .join(" · ")

export interface Trouble {
  text: string
  at: string | null
}

const serverStates = {
  connected: "is connected",
  unavailable: "can’t be reached",
  retrying: "can’t be reached",
  invalid: "isn’t set up right",
}

const because = (reason: string | null | undefined) => (reason ? `: ${reason}` : "")

export function troublesOf(
  status: StatusReport | undefined,
  errors: ErrorLogResult | undefined,
  when: (at: string) => string,
): Trouble[] {
  const index = status?.history_index ?? null
  const failing = index !== null && ("error" in index ? index.error : (index.background.last_error ?? null))
  const servers = status?.mcp?.servers.filter(({ state }) => state !== "connected") ?? []
  const halts = status?.keepalive_halts.filter(({ character }) => character === status.character) ?? []
  const now: Trouble[] = [
    ...(failing ? [{ text: `Search doesn’t find new messages: ${failing}`, at: null }] : []),
    ...servers.map(({ name, state, last_error, next_retry_at }) => ({
      text: `The MCP server ${name} ${serverStates[state]}${because(last_error)}${next_retry_at === null ? "" : `. It’s tried again ${when(next_retry_at)}`}`,
      at: null,
    })),
  ]
  const past: Trouble[] = [
    ...halts.map(({ model, reason, at }) => ({
      text: `Stopped keeping the cache warm for ${shortModel(model)}${because(reason)}`,
      at,
    })),
    ...(errors?.errors.recent ?? []).map(({ message, timestamp }) => ({ text: message, at: timestamp })),
    ...(errors?.key_fallbacks.recent ?? []).map(({ provider, model, from_key, to_key, reason, timestamp }) => ({
      text: `${providerName(provider)}’s key “${from_key}” didn’t work for ${shortModel(model)}${because(reason)}. ${to_key === undefined ? "There was no other key to try." : `“${to_key}” was used instead.`}`,
      at: timestamp,
    })),
  ]
  return [...now, ...past.toSorted((one, other) => (other.at ?? "").localeCompare(one.at ?? ""))]
}

export function activeHours({ activity }: StatusReport) {
  if (activity === null) return undefined
  if (!activity.has_sufficient_heatmap) return "Not enough messages yet to tell"
  const hours = (kind: string) => hourRanges(activity.hour_classifications.map((hour) => hour === kind))
  const busy = hours("peak")
  const quiet = hours("trough")
  const parts = [
    busy.length === 0 ? "" : `mostly ${listed(busy)}`,
    quiet.length === 0 ? "" : `hardly ever ${listed(quiet)}`,
  ]
  return sentence(parts.filter(Boolean).join(", "))
}

export function searchable({ history_index: index }: StatusReport) {
  return index === null || "error" in index ? undefined : many(index.messages, "message")
}

export function serversInUse({ mcp }: StatusReport) {
  const connected = mcp?.servers.filter(({ state }) => state === "connected") ?? []
  return connected.map(({ name, connected_tools }) => `${name} (${many(connected_tools, "tool")})`).join(", ")
}

export function useRequestsLeft() {
  const { summary } = useUsageSummary()
  return (summary?.rate_limits ?? []).flatMap(({ host, requests_remaining: left, requests_limit: most, resets_at }) =>
    left === undefined || most === undefined
      ? []
      : [{ host, left: `${compact(left)} of ${compact(most)}`, until: resets_at }],
  )
}

export function useSentRequests() {
  const { data, error } = useQuery({
    queryKey: ["requests"],
    queryFn: listRequests,
    refetchInterval: OFTEN,
    meta: { saysItself: true },
  })
  const uncertain = useLive((live) => live.uncertain)
  const sent = data?.requests.filter(({ operation }) => !BY_ITSELF.has(operation))
  useEffect(() => {
    for (const { rid } of uncertain) {
      if (sent?.some((request) => request.rid === rid)) workspace.acknowledge(rid)
    }
  }, [sent, uncertain])
  return { sent, error }
}

export async function forgetRequest({ id, rid }: WebRequestInfo) {
  await requestHistory(`/${id}/acknowledge`)
  workspace.acknowledge(rid)
}

export function outcomeOf({ phase, error }: WebRequestInfo) {
  switch (phase) {
    case "running":
      return "Still going"
    case "uncertain":
      return "The connection dropped before it finished. See whether it happened before you try again."
    case "completed":
      return "Done"
    case "failed":
      return error?.message ?? "It didn’t work"
    case "cancelled":
      return "Stopped"
    case "superseded":
      return "Replaced by a newer one"
  }
}

export const wentWrong = ({ phase }: WebRequestInfo) => phase === "failed" || phase === "uncertain"
