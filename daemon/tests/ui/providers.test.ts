import { describe, expect, test } from "bun:test"
import type { CredentialStatus, ProviderStatus } from "../../src/ui/data/types.ts"
import { HOLD, refusal, settled, useShore } from "./shore.ts"

const page = useShore()

const providers = () => import("../../src/ui/data/providers.ts")

const key = (name: string, more: Partial<CredentialStatus> = {}): CredentialStatus => ({
  name,
  kind: "api_key",
  enabled: true,
  standing: "works",
  detail: null,
  hint: null,
  env: null,
  checked_at: null,
  pinned: false,
  in_use: false,
  warn_on_fallback: false,
  limit: null,
  usage: null,
  windows: [],
  ...more,
})

const login = (name: string, more: Partial<CredentialStatus> = {}) => key(name, { kind: "login", ...more })

const provider = (credentials: CredentialStatus[], more: Partial<ProviderStatus> = {}): ProviderStatus => ({
  name: "anthropic",
  enabled: true,
  sdk: "anthropic",
  base_url: null,
  discovery_enabled: true,
  keys: [],
  ignore_models: [],
  subscription: false,
  no_auth: false,
  selection: "order",
  pinned: null,
  credentials,
  cache: { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null },
  ...more,
})

const claude = (credentials: CredentialStatus[], more: Partial<ProviderStatus> = {}) =>
  provider(credentials, { name: "claude_agent", sdk: "claude_agent", credential_kind: "login", ...more })

const google = (credentials: CredentialStatus[]) => provider(credentials, { name: "agy", sdk: "agy", no_auth: true })

const nobody = key("google", { kind: "none", standing: "signed_out", in_use: true })

const told = async (operation: string, work: () => Promise<unknown>) => {
  page.answer(() => HOLD)
  const before = page.asked(operation).length
  void refusal(work())
  await settled()
  return page.asked(operation).slice(before)
}

describe("providers", () => {
  test("are called by name", async () => {
    const { providerName, signsInItself, usesLogins } = await providers()
    expect([providerName("zai-sub"), providerName("my-server")]).toEqual(["Z.ai, by subscription", "my-server"])
    const kinds = [provider([]), claude([]), google([])]
    expect(kinds.map(usesLogins)).toEqual([false, true, true])
    expect(kinds.map(signsInItself)).toEqual([false, false, true])
  })

  test("are listed, and their page says what goes wrong", async () => {
    const { usePresets, useProviderModels, useProviders } = await providers()
    page.answer({
      list_providers: () => {
        throw new Error("No answer.")
      },
      provider_presets: { presets: [], sdks: ["anthropic"] },
      list_models: {
        models: { anthropic: [] },
        active: null,
        roles: [],
        include_hidden: false,
        favorites_only: false,
        favorite_count: 0,
        hidden_count: 0,
      },
    })
    const listed = await page.hook(() => useProviders().error?.message)
    expect([listed.result.current, page.error()]).toEqual(["No answer.", ""])
    expect((await page.hook(usePresets)).result.current?.sdks).toEqual(["anthropic"])
    expect((await page.hook(useProviderModels, "anthropic")).result.current).toBe(0)
    expect((await page.hook(useProviderModels, "openai")).result.current).toBeUndefined()
  })

  test("are looked at again soon while a login is being checked or switched to", async () => {
    const { useProviders } = await providers()
    const again = async (credentials?: CredentialStatus[]) => {
      page.answer({
        list_providers:
          credentials === undefined ? HOLD : { providers: [provider([key("a")]), google(credentials), claude([])] },
      })
      const { unmount } = await page.hook(useProviders)
      const queryKey = ["list_providers", {}, "ada", "story"]
      const query = page.client.getQueryCache().find({ queryKey })
      const every = page.asking(queryKey)?.refetchInterval
      const next = typeof every === "function" && query !== undefined ? every(query as never) : every
      unmount()
      page.client.clear()
      return next
    }
    expect([
      await again(),
      await again([login("a", { in_use: true }), login("b")]),
      await again([login("a", { in_use: true }), login("b", { checking: true })]),
      await again([login("a", { in_use: true }), login("b", { next: true })]),
    ]).toEqual([false, false, 2000, 2000])
  })

  test("say whether they can be used, and if not, why", async () => {
    const { providerStanding } = await providers()
    const standing = (given: ProviderStatus) => {
      const { words, ready } = providerStanding(given)
      return ready ? words : `! ${words}`
    }
    expect(
      [
        provider([key("a")], { enabled: false }),
        provider([], { no_auth: true }),
        google([]),
        google([nobody]),
        google([login("a", { in_use: true }), login("b", { standing: "signed_out" })]),
        google([login("a", { in_use: true, standing: "over_quota" }), login("b")]),
        google([login("a", { in_use: true, standing: "signed_out" }), login("b")]),
        google([login("a", { standing: "signed_out" }), login("b", { standing: "signed_out" })]),
        provider([key("a", { standing: "invalid" }), key("b")]),
        provider([key("a", { standing: "over_quota" }), key("b", { standing: "not_checked" })]),
        provider([key("a", { standing: "over_quota" }), key("b", { standing: "invalid" })]),
        claude([login("a", { standing: "over_quota" })]),
        provider([]),
        claude([]),
        provider([key("a", { enabled: false })]),
        claude([login("a", { enabled: false })]),
        claude([login("a", { standing: "signed_out" })]),
        provider([key("a", { standing: "missing" })]),
        provider([key("a", { standing: "missing" }), key("b", { standing: "invalid" })]),
      ].map(standing),
    ).toEqual([
      "Turned off",
      "No key needed",
      "! Not signed in",
      "! Signed out",
      "Works",
      "! At its limit",
      "! Signed out",
      "! Signed out",
      "Works",
      "Not checked yet",
      "! Out of credit",
      "! At its limit",
      "! No key yet",
      "! Not signed in",
      "! Every key is off",
      "! Every login is off",
      "! Signed out",
      "! No key set",
      "! No key works",
    ])
  })
})

describe("keys and logins", () => {
  test("say how they are", async () => {
    const { credentialStanding } = await providers()
    const standing = (given: CredentialStatus) => {
      const { words, ready } = credentialStanding(given)
      return ready ? words : `! ${words}`
    }
    expect(
      [
        key("a", { enabled: false, standing: "invalid" }),
        key("a"),
        key("a", { in_use: true }),
        key("a", { standing: "not_checked" }),
        key("a", { standing: "not_checked", in_use: true }),
        key("a", { standing: "over_quota" }),
        login("a", { standing: "over_quota" }),
        login("a", { standing: "over_quota", in_use: true }),
        login("a", { next: true }),
        login("a", { standing: "not_checked", checking: true }),
        login("a", { standing: "not_checked", checking: true, in_use: true }),
        key("a", { standing: "invalid" }),
        login("a", { standing: "signed_out" }),
        key("a", { standing: "missing" }),
      ].map(standing),
    ).toEqual([
      "Off",
      "Works",
      "In use",
      "Not checked yet",
      "In use",
      "! Out of credit",
      "! At its limit",
      "! In use, at its limit",
      "Next",
      "Checking…",
      "In use",
      "! Rejected",
      "! Signed out",
      "! Not set",
    ])
  })

  test("say where they come from", async () => {
    const { credentialSource, isKey } = await providers()
    const from = [
      credentialSource(google([]), nobody),
      credentialSource(google([]), login("a")),
      credentialSource(google([]), login("ada@example.com", { hint: "ada@example.com" })),
      credentialSource(google([]), login("home", { hint: "ada@example.com" })),
      credentialSource(provider([]), key("a", { kind: "env", env: "MY_KEY", hint: "…1234" })),
      credentialSource(provider([]), key("a", { kind: "env", env: "MY_KEY" })),
      credentialSource(claude([]), login("a", { hint: "ada@example.com", plan: "Max" })),
      credentialSource(claude([]), login("ada@example.com", { hint: "ada@example.com", plan: "Max" })),
      credentialSource(provider([]), key("a", { hint: "…1234" })),
      credentialSource(provider([]), key("a")),
    ]
    expect(from).toEqual([
      "Google account",
      "Google account",
      "Google account",
      "ada@example.com",
      "From $MY_KEY …1234",
      "From $MY_KEY",
      "ada@example.com · Max",
      "Max",
      "Stored on Shore’s machine …1234",
      "Stored on Shore’s machine",
    ])
    expect([key("a"), key("a", { kind: "env" }), login("a")].map(isKey)).toEqual([true, true, false])
  })

  test("tell their trouble only when it adds something", async () => {
    const { troubleOf } = await providers()
    expect(
      [
        key("a", { standing: "invalid", detail: "Expired in May" }),
        key("a", { standing: "invalid", detail: null }),
        key("a", { standing: "invalid", detail: "rejected" }),
        key("a", { standing: "works", detail: "Fine" }),
        key("a", { standing: "missing", detail: "No such variable" }),
        key("a", { standing: "over_quota", detail: "Top it up" }),
        login("a", { standing: "over_quota", detail: "Until Monday" }),
      ].map(troubleOf),
    ).toEqual(["Expired in May", undefined, undefined, undefined, undefined, "Top it up", undefined])
  })

  test("say which one is used when there's more than one", async () => {
    const { choiceWords } = await providers()
    const two = [key("a"), key("b")]
    expect([
      choiceWords(provider([key("a")], { pinned: "a" })),
      choiceWords(provider(two, { pinned: "b" })),
      choiceWords(provider(two)),
      choiceWords(claude(two, { selection: "room" })),
      choiceWords(google([login("a", { in_use: true }), login("b")])),
      choiceWords(google([login("a", { in_use: true }), login("b", { next: true })])),
    ]).toEqual([
      undefined,
      "Shore only uses b.",
      "Shore uses the first key that works, from the top.",
      "Shore uses the login that has room left and whose week starts over soonest.",
      "Shore uses the login you picked until you pick another. Threads carry on where they were.",
      "Shore moves to b when the replies in progress have finished.",
    ])
  })

  test("can be picked from several of Google's, and the one in use kept while another is next", async () => {
    const { canUse } = await providers()
    const offered = (given: ProviderStatus) =>
      given.credentials.filter((each) => canUse(given, each)).map(({ name }) => name)
    const used = login("a", { in_use: true })
    const out = login("c", { standing: "signed_out" })
    expect([
      offered(google([used, login("b"), out])),
      offered(google([used, login("b", { next: true }), out, login("d", { standing: "over_quota" })])),
      offered(google([nobody])),
      offered(claude([used, login("b")])),
      offered(provider([key("a", { in_use: true }), key("b")])),
    ]).toEqual([["b"], ["a", "d"], [], [], []])
  })

  test("are checked, chosen, turned off, renamed and removed", async () => {
    const { checkCredential, pinCredential, removeCredential, renameCredential, turnCredential } = await providers()
    const own = provider([key("a")])
    page.answer({
      test_credential: {
        provider: "anthropic",
        credential: "a",
        ok: true,
        standing: "works",
        detail: "Works",
        model_count: 3,
      },
    })
    expect(await checkCredential(own, key("a"))).toBe("a: Works")
    const where = { provider: "anthropic", credential: "a" }
    expect(page.asked("test_credential")).toEqual([where])
    expect(await told("select_credential", () => pinCredential(own, key("a")))).toEqual([where])
    expect(await told("select_credential", () => pinCredential(own, null))).toEqual([{ ...where, credential: null }])
    expect(await told("update_credential", () => turnCredential(own, key("a"), false))).toEqual([
      { ...where, enabled: false },
    ])
    expect(await told("update_credential", () => renameCredential(own, key("a"), "b"))).toEqual([
      { ...where, rename: "b" },
    ])
    expect(await told("remove_credential", () => removeCredential(own, key("a")))).toEqual([where])
  })

  test("are put in order among the keys", async () => {
    const { moveCredential } = await providers()
    const own = provider([key("a"), login("x"), key("b"), key("c", { kind: "env" })])
    const order = async (name: string, step: 1 | -1) =>
      (await told("order_credentials", () => moveCredential(own, key(name), step)))[0]
    expect(await order("b", -1)).toEqual({ provider: "anthropic", order: ["b", "a", "c"] })
    expect(await order("b", 1)).toEqual({ provider: "anthropic", order: ["a", "c", "b"] })
  })

  test("can have a limit", async () => {
    const { limitLogin, limitSpending } = await providers()
    const own = provider([key("a")])
    const where = { provider: "anthropic", credential: "a" }
    expect(await told("set_credential_limit", () => limitSpending(own, key("a"), 5, "week"))).toEqual([
      { ...where, cost_usd: 5, period: "week" },
    ])
    expect(await told("set_credential_limit", () => limitSpending(own, key("a"), 5))).toEqual([
      { ...where, cost_usd: 5 },
    ])
    expect(await told("set_credential_limit", () => limitSpending(own, key("a"), undefined, "week"))).toEqual([
      { ...where, cost_usd: null },
    ])
    const limits = { five_hour: 0.9, seven_day: null }
    expect(await told("set_credential_limit", () => limitLogin(own, key("a"), limits))).toEqual([
      {
        ...where,
        windows: [
          { window: "five_hour", limit: 0.9 },
          { window: "seven_day", limit: null },
        ],
      },
    ])
  })

  test("are added and replaced", async () => {
    const { addKey, replaceKey } = await providers()
    const typed = { from: "key" as const, text: "secret", unchecked: false }
    expect(await told("add_credential", () => addKey("anthropic", typed, "Work"))).toEqual([
      { provider: "anthropic", name: "Work", secret: "secret" },
    ])
    const named = { from: "variable" as const, text: "MY_KEY", unchecked: true }
    expect(await told("add_credential", () => addKey("anthropic", named, ""))).toEqual([
      { provider: "anthropic", env: "MY_KEY", no_check: true },
    ])
    expect(await told("update_credential", () => replaceKey(provider([]), key("a"), typed))).toEqual([
      { provider: "anthropic", credential: "a", secret: "secret" },
    ])
  })

  test("leave out what only makes sense in a terminal when they're refused", async () => {
    const { addKey } = await providers()
    const refused = (message: string) => {
      page.answer({
        add_credential: () => {
          throw new Error(message)
        },
      })
      return refusal(addKey("anthropic", { from: "key", text: "secret", unchecked: false }, ""))
    }
    expect(await refused("The key was rejected. Pass --no-check to keep it.")).toBe("The key was rejected.")
    expect(await refused("It's there already. Run `shore keys` to see it.")).toBe("It's there already.")
    expect(await refused("No answer.")).toBe("No answer.")
  })
})

describe("signing in", () => {
  test("starts for a new login, an old one, or Google", async () => {
    const { startSignIn } = await providers()
    const start = async (given: ProviderStatus, again: CredentialStatus | undefined, name: string) =>
      (await told("start_sign_in", () => startSignIn(given, again, name)))[0]
    expect([
      await start(claude([]), undefined, ""),
      await start(claude([]), undefined, "Work"),
      await start(claude([]), login("a"), "Work"),
      await start(google([]), undefined, "Work"),
      await start(google([]), login("a"), "Work"),
      await start(google([]), nobody, "Work"),
    ]).toEqual([
      { provider: "claude_agent", add: true },
      { provider: "claude_agent", add: true, credential: "Work" },
      { provider: "claude_agent", credential: "a" },
      { provider: "agy", add: true, credential: "Work" },
      { provider: "agy", credential: "a" },
      { provider: "agy" },
    ])
  })

  test("is finished with a code, or given up without a fuss", async () => {
    const { cancelSignIn, finishSignIn } = await providers()
    const started = { provider: "claude_agent", credential: "a", url: "", expires_at: "", message: "" }
    expect(await told("finish_sign_in", () => finishSignIn(started, "123"))).toEqual([
      { provider: "claude_agent", credential: "a", code: "123" },
    ])
    page.answer({
      cancel_sign_in: () => {
        throw new Error("Nothing to cancel.")
      },
    })
    expect(await refusal(cancelSignIn(started))).toBeUndefined()
    expect(page.asked("cancel_sign_in")).toEqual([{ provider: "claude_agent", credential: "a" }])
  })
})

describe("a provider's models", () => {
  test("are fetched from one, with how many it has", async () => {
    const { fetchModels, updateProvider } = await providers()
    page.answer({ refresh_provider_models: { provider: "anthropic", model_count: 1, fetched_at: "", cache_path: "" } })
    expect(await fetchModels(provider([]))).toBe("Anthropic has 1 model.")
    expect(page.asked("refresh_provider_models")).toEqual([{ provider: "anthropic" }])
    expect(await told("update_provider", () => updateProvider(provider([]), { enabled: false }))).toEqual([
      { provider: "anthropic", enabled: false },
    ])
  })

  test("are fetched from every one, and the ones that fail are named", async () => {
    const { fetchEveryModel } = await providers()
    const fetched = (name: string) => ({ ok: true, provider: name, model_count: 1, fetched_at: "", cache_path: "" })
    page.answer({ refresh_all_provider_models: { results: [fetched("anthropic"), fetched("openai")], skipped: [] } })
    expect(await fetchEveryModel()).toBe("Fetched models from Anthropic and OpenAI.")
    const failed = { ok: false, provider: "openai", error: "no key" }
    page.answer({ refresh_all_provider_models: { results: [fetched("anthropic"), failed], skipped: [] } })
    expect(await refusal(fetchEveryModel())).toBe("Couldn’t fetch models from OpenAI (no key).")
  })
})
