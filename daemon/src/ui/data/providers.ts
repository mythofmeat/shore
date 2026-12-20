import { useModels } from "./models"
import { useOperation } from "./operations"
import { run } from "./shore"
import type { CredentialStatus, CredentialTested, ProviderStatus, SignInStarted } from "./types"
import { listed, many, messageOf } from "./words"

export const CUSTOM = "custom"
const OWN_SIGN_IN = "agy"

const names: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  xai: "xAI",
  moonshotai: "Moonshot AI",
  zhipuai: "Zhipu AI",
  zai: "Z.ai",
  "zai-api": "Z.ai, by API key",
  "zai-sub": "Z.ai, by subscription",
  nanogpt: "NanoGPT",
  "opencode-go": "OpenCode Go",
  claude_agent: "Claude, by subscription",
  agy: "Antigravity",
}

export const providerName = (name: string) => names[name] ?? name

export const useProviders = () => useOperation("list_providers", {}, { saysItself: true })

export const usePresets = () => useOperation("provider_presets", {}).data

export function useProviderModels(provider: string) {
  const listing = useModels()
  return listing?.models[provider]?.length
}

export const signsInItself = ({ sdk }: ProviderStatus) => sdk === OWN_SIGN_IN

export const usesLogins = (provider: ProviderStatus) => provider.credential_kind === "login" || signsInItself(provider)

export const isKey = ({ kind }: CredentialStatus) => kind === "api_key" || kind === "env"

export interface Standing {
  words: string
  ready: boolean
}

export function providerStanding(provider: ProviderStatus): Standing {
  const { no_auth: open, credentials } = provider
  const logins = usesLogins(provider)
  if (!provider.enabled) return { words: "Turned off", ready: true }
  if (open && !signsInItself(provider)) return { words: "No key needed", ready: true }
  const standings = credentials.filter(({ enabled }) => enabled).map(({ standing }) => standing)
  if (standings.includes("works")) return { words: "Works", ready: true }
  if (standings.includes("not_checked")) return { words: "Not checked yet", ready: true }
  if (standings.includes("over_quota")) return { words: logins ? "At its limit" : "Out of credit", ready: false }
  if (credentials.length === 0) return { words: logins ? "Not signed in" : "No key yet", ready: false }
  if (standings.length === 0) return { words: logins ? "Every login is off" : "Every key is off", ready: false }
  if (logins) return { words: "Signed out", ready: false }
  return { words: standings.every((each) => each === "missing") ? "No key set" : "No key works", ready: false }
}

export function credentialStanding(credential: CredentialStatus): Standing {
  if (!credential.enabled) return { words: "Off", ready: true }
  switch (credential.standing) {
    case "works":
      return { words: credential.in_use ? "In use" : "Works", ready: true }
    case "not_checked":
      return { words: credential.in_use ? "In use" : "Not checked yet", ready: true }
    case "over_quota":
      return { words: isKey(credential) ? "Out of credit" : "At its limit", ready: false }
    case "invalid":
      return { words: "Rejected", ready: false }
    case "signed_out":
      return { words: "Signed out", ready: false }
    case "missing":
      return { words: "Not set", ready: false }
  }
}

export function credentialSource(provider: ProviderStatus, { kind, env, hint, name, plan }: CredentialStatus) {
  if (signsInItself(provider)) return "Signed in with Google"
  if (kind === "env") return [`From $${env ?? ""}`, hint].filter(Boolean).join(" ")
  if (kind === "login") return [hint === name ? null : hint, plan].filter(Boolean).join(" · ")
  return ["Stored on Shore’s machine", hint].filter(Boolean).join(" ")
}

export function troubleOf(credential: CredentialStatus) {
  const { standing, detail } = credential
  if (detail === null || standing === "works" || standing === "missing") return undefined
  if (standing === "over_quota" && !isKey(credential)) return undefined
  const { words } = credentialStanding(credential)
  return detail.toLowerCase() === words.toLowerCase() ? undefined : detail
}

export function choiceWords(provider: ProviderStatus) {
  const { pinned, selection, credentials } = provider
  if (credentials.length < 2) return undefined
  if (pinned !== null) return `Shore only uses ${pinned}.`
  return selection === "room"
    ? "Shore uses the login that has room left and whose week starts over soonest."
    : "Shore uses the first key that works, from the top."
}

const where = (provider: ProviderStatus, { name }: CredentialStatus) => ({ provider: provider.name, credential: name })

export async function checkCredential(provider: ProviderStatus, credential: CredentialStatus) {
  const { detail }: CredentialTested = await run("test_credential", where(provider, credential))
  return `${credential.name}: ${detail}`
}

export const pinCredential = (provider: ProviderStatus, credential: CredentialStatus | null) =>
  run("select_credential", { provider: provider.name, credential: credential?.name ?? null })

export const turnCredential = (provider: ProviderStatus, credential: CredentialStatus, enabled: boolean) =>
  run("update_credential", { ...where(provider, credential), enabled })

export const renameCredential = (provider: ProviderStatus, credential: CredentialStatus, rename: string) =>
  run("update_credential", { ...where(provider, credential), rename })

export const removeCredential = (provider: ProviderStatus, credential: CredentialStatus) =>
  run("remove_credential", where(provider, credential))

export function moveCredential(provider: ProviderStatus, { name }: CredentialStatus, step: 1 | -1) {
  const keys = provider.credentials.filter(isKey).map((each) => each.name)
  const order = keys.filter((each) => each !== name)
  order.splice(keys.indexOf(name) + step, 0, name)
  return run("order_credentials", { provider: provider.name, order })
}

export type Period = "hour" | "day" | "week" | "month"

export const limitSpending = (provider: ProviderStatus, credential: CredentialStatus, cost?: number, period?: Period) =>
  run("set_credential_limit", {
    ...where(provider, credential),
    cost_usd: cost ?? null,
    ...(cost === undefined || period === undefined ? {} : { period }),
  })

export const limitLogin = (
  provider: ProviderStatus,
  credential: CredentialStatus,
  limits: Record<string, number | null>,
) =>
  run("set_credential_limit", {
    ...where(provider, credential),
    windows: Object.entries(limits).map(([window, limit]) => ({ window, limit })),
  })

export interface NewKey {
  from: "key" | "variable"
  text: string
  unchecked: boolean
}

const unchecked = (key: NewKey) => (key.unchecked ? { no_check: true } : {})

async function withoutCommandHint<Result>(saving: Promise<Result>) {
  try {
    return await saving
  } catch (error) {
    throw new Error(messageOf(error).replace(/ (Pass --no-check|Run `shore) .*$/u, ""), { cause: error })
  }
}

export const addKey = (provider: string, key: NewKey, name: string) =>
  withoutCommandHint(
    run("add_credential", {
      provider,
      ...(name === "" ? {} : { name }),
      ...(key.from === "key" ? { secret: key.text } : { env: key.text }),
      ...unchecked(key),
    }),
  )

export const replaceKey = (provider: ProviderStatus, credential: CredentialStatus, key: NewKey) =>
  withoutCommandHint(run("update_credential", { ...where(provider, credential), secret: key.text, ...unchecked(key) }))

export const startSignIn = (provider: ProviderStatus, credential: CredentialStatus | undefined, name: string) =>
  run("start_sign_in", {
    provider: provider.name,
    ...(signsInItself(provider)
      ? {}
      : credential === undefined
        ? { add: true, ...(name === "" ? {} : { credential: name }) }
        : { credential: credential.name }),
  })

type SignIn = Pick<SignInStarted, "provider" | "credential">

export const finishSignIn = ({ provider, credential }: SignIn, code: string) =>
  withoutCommandHint(run("finish_sign_in", { provider, credential, code }))

export const cancelSignIn = ({ provider, credential }: SignIn) =>
  run("cancel_sign_in", { provider, credential }).catch(() => undefined)

export const updateProvider = (provider: ProviderStatus, changes: Omit<Parameters<typeof change>[0], "provider">) =>
  change({ provider: provider.name, ...changes })

const change = (input: Parameters<typeof run<"update_provider">>[1]) => run("update_provider", input)

export async function fetchModels(provider: ProviderStatus) {
  const { model_count: found } = await run("refresh_provider_models", { provider: provider.name })
  return `${providerName(provider.name)} has ${many(found, "model")}.`
}

export async function fetchEveryModel() {
  const { results } = await run("refresh_all_provider_models", {})
  const failed = results.flatMap((each) => (each.ok ? [] : [`${providerName(each.provider)} (${each.error})`]))
  if (failed.length > 0) throw new Error(`Couldn’t fetch models from ${listed(failed)}.`)
  return `Fetched models from ${listed(results.map(({ provider }) => providerName(provider)))}.`
}
