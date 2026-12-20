import { expect, test } from "../fixtures.ts"
import {
  answerInstead,
  box,
  choose,
  createCharacter,
  dialog,
  leaveSettings,
  menuFor,
  notice,
  openSettings,
  row,
  signIn,
  stopButton,
  title,
  watchPage,
  writing,
} from "./helpers.ts"

test("a key is checked before it's kept and never shown again, and can be tried, made the only one, and removed", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await expect(title(page)).toHaveText("fixture")
  await page.getByRole("button", { name: "Add a key" }).click()
  const asked = dialog(page, "Add a key for fixture")
  await asked.getByLabel("Name (optional)").fill("spare")
  await asked.getByLabel("Key", { exact: true }).fill("a-key-the-fixture-turns-away")
  await asked.getByRole("button", { name: "Add", exact: true }).click()
  await expect(asked.getByRole("alert")).toContainText("HTTP 401")
  await expect(asked.getByRole("checkbox", { name: "Save it without checking that it works" })).not.toBeChecked()
  await asked.getByLabel("Key", { exact: true }).fill("private-discovery-fixture-key")
  await asked.getByRole("button", { name: "Add", exact: true }).click()
  await expect(asked).toBeHidden()
  const spare = row(page, "spare")
  await expect(spare).toContainText("Works")
  await expect(spare).toContainText("Stored on Shore’s machine …-key")
  await expect(page.locator("body")).not.toContainText("private-discovery-fixture-key")
  await expect(row(page, "default")).toContainText("In use")

  const act = async (item: string) => {
    await spare.hover()
    await page.getByRole("button", { name: "Options for spare" }).click()
    await choose(page, menuFor(page, "spare"), item)
  }
  await act("Check that it works")
  await expect(notice(page, "spare: 2 models")).toBeVisible()
  await act("Only use this one")
  await expect(page.getByText("Shore only uses spare.")).toBeVisible()
  await expect(
    spare.getByRole("img", { name: "The only one used" }).or(spare.getByLabel("The only one used")),
  ).toBeVisible()
  await act("Let Shore choose")
  await expect(page.getByText("Shore uses the first key that works, from the top.")).toBeVisible()
  await act("Move up")
  await expect(page.locator("[data-slot=row]").first()).toContainText("spare")
  await act("Remove…")
  const removed = dialog(page, "Remove spare?")
  await removed.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(spare).toHaveCount(0)
  await expect(row(page, "default")).toBeVisible()
  await check()
})

test("a provider's models are fetched from its page", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await page.getByRole("button", { name: "Fetch again" }).click()
  await expect(notice(page, /model/)).toBeVisible()
  await page.getByRole("link", { name: /^1 model 1 more left out/ }).click()
  await expect(title(page)).toHaveText("Models")
  await expect(page).toHaveURL(/provider=fixture/)
  await check()
})

test("a key can be renamed, replaced, limited and turned off", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await page.getByRole("button", { name: "Add a key" }).click()
  const adding = dialog(page, "Add a key for fixture")
  await adding.getByLabel("Name (optional)").fill("spare")
  await adding.getByLabel("Key", { exact: true }).fill("private-discovery-fixture-key")
  await adding.getByRole("button", { name: "Add", exact: true }).click()
  await expect(adding).toBeHidden()
  const act = async (name: string, item: string) => {
    await row(page, name).hover()
    await page.getByRole("button", { name: `Options for ${name}` }).click()
    await choose(page, menuFor(page, name), item)
  }

  await act("spare", "Rename…")
  const renaming = dialog(page, "Rename spare")
  await expect(renaming.getByRole("button", { name: "Rename", exact: true })).toBeDisabled()
  await renaming.getByLabel("Name").fill("weekend")
  await renaming.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(renaming).toBeHidden()
  const weekend = row(page, "weekend")
  await expect(weekend).toContainText("Works")
  await expect(row(page, "spare")).toHaveCount(0)

  await act("weekend", "Replace…")
  const replacing = dialog(page, "Replace weekend")
  await replacing.getByLabel("New key").fill("another-the-fixture-turns-away")
  await replacing.getByRole("button", { name: "Replace", exact: true }).click()
  await expect(replacing.getByRole("alert")).toContainText("HTTP 401")
  await replacing.getByRole("checkbox", { name: "Save it without checking that it works" }).click()
  await replacing.getByRole("button", { name: "Replace", exact: true }).click()
  await expect(replacing).toBeHidden()
  await expect(weekend).toContainText("Stored on Shore’s machine …away")

  await act("weekend", "Limit…")
  const limiting = dialog(page, "Limit weekend")
  await limiting.getByLabel("US dollars").fill("not money")
  await expect(limiting.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  await limiting.getByLabel("US dollars").fill("12.5")
  await limiting.getByLabel("Every").click()
  await page.getByRole("option", { name: "A week" }).click()
  await limiting.getByRole("button", { name: "Save", exact: true }).click()
  await expect(limiting).toBeHidden()
  await expect(weekend).toContainText("$0.00 of $12.50 this week")
  await act("weekend", "Limit…")
  await limiting.getByLabel("US dollars").fill("")
  await limiting.getByRole("button", { name: "Remove the limit" }).click()
  await expect(weekend).not.toContainText("$12.50")

  await act("weekend", "Turn off")
  await expect(weekend).toContainText(/Off$/)
  await act("weekend", "Turn on")
  await expect(weekend).not.toContainText(/Off$/)
  await check()
})

test("a provider can be added, turned off and removed", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await page.getByRole("button", { name: "Add a provider" }).click()
  const adding = dialog(page, "Add a provider")
  await adding.getByLabel("Provider").click()
  await page.getByRole("option", { name: "Another one, or a local server" }).click()
  await adding.getByLabel("Name").fill("Attic")
  await adding.getByLabel("Address").fill("http://127.0.0.1:9/v1")
  await adding.getByRole("switch", { name: "It doesn’t need a key" }).click()
  await adding.getByRole("button", { name: "Add", exact: true }).click()
  await expect(title(page)).toHaveText("attic")
  await page.getByRole("button", { name: "Options for attic" }).click()
  await choose(page, menuFor(page, "attic"), "Turn off")
  await expect(page.getByText("It’s turned off, so none of its models are used.")).toBeVisible()
  await page.getByRole("link", { name: "Providers", exact: true }).last().click()
  await expect(page.getByRole("region", { name: "Turned off" }).getByRole("link", { name: "attic" })).toBeVisible()
  await row(page, "attic").getByRole("link").click()
  await page.getByRole("button", { name: "Turn on", exact: true }).click()
  await page.getByRole("button", { name: "Options for attic" }).click()
  await choose(page, menuFor(page, "attic"), "Remove…")
  await dialog(page, "Remove attic?").getByRole("button", { name: "Remove", exact: true }).click()
  await expect(title(page)).toHaveText("Providers")
  await expect(row(page, "attic")).toHaveCount(0)
  await check()
})

const provider = (name: string, more: object) => ({
  name,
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
  credentials: [],
  cache: { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null },
  ...more,
})

test("a provider whose first key is refused can be given another without starting over", async ({ page }) => {
  const check = await watchPage(page)
  let added = false
  const preset = (name: string, configured: boolean) => ({
    name,
    sdk: name,
    base_url: null,
    credential_kind: "api_key",
    api_key_env: null,
    discover: true,
    configured,
  })
  const asked = await answerInstead(page, {
    provider_presets: () => ({
      presets: [preset("deepseek", added), preset("xai", false)],
      sdks: ["openai"],
    }),
    add_provider: () => {
      added = true
      return { provider: provider("deepseek", {}), message: "added", file: "config.toml" }
    },
    add_credential: ({ secret }) => {
      if (secret === "wrong") throw new Error("The key was refused. Pass --no-check to save it anyway.")
      return { provider: provider("deepseek", {}), message: "added", file: "config.toml" }
    },
  })
  await signIn(page)
  await openSettings(page, "Providers")
  await page.getByRole("button", { name: "Add a provider" }).click()
  const adding = dialog(page, "Add a provider")
  await expect(adding.getByLabel("Provider")).toContainText("DeepSeek")
  const key = adding.getByRole("textbox", { name: /^Key/ })
  await key.fill("wrong")
  await adding.getByRole("button", { name: "Add", exact: true }).click()
  await expect(adding.getByRole("alert")).toHaveText("DeepSeek is added, but not its key. The key was refused.")
  await expect(adding.getByLabel("Provider")).toContainText("DeepSeek")
  await key.fill("right")
  await adding.getByRole("button", { name: "Save the key" }).click()
  await expect(adding).toHaveCount(0)
  expect(asked.filter(([name]) => name !== "provider_presets")).toEqual([
    ["add_provider", { name: "deepseek" }],
    ["add_credential", { provider: "deepseek", secret: "wrong" }],
    ["add_credential", { provider: "deepseek", secret: "right" }],
  ])
  await check()
})

test("a sign-in whose code is refused can be started over, and one that's left is dropped", async ({ page }) => {
  const check = await watchPage(page)
  let turn = 0
  const asked = await answerInstead(page, {
    list_providers: () => ({ providers: [provider("plan", { credential_kind: "login", selection: "room" })] }),
    start_sign_in: () => ({
      provider: "plan",
      credential: `login-${(turn += 1)}`,
      url: `${new URL(page.url()).origin}/v4/nowhere?turn=${turn}`,
      expires_at: "2026-12-01T10:00:00Z",
      message: "",
    }),
    finish_sign_in: ({ code }) => {
      if (code !== "right") {
        throw new Error("No pending sign-in; it may have timed out. Run `shore provider auth login` to start again.")
      }
      return { provider: provider("plan", {}), message: "Signed in", file: "config.toml" }
    },
    cancel_sign_in: ({ credential }) => ({ provider: "plan", credential, message: "" }),
  })
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "plan").getByRole("link").click()
  await page.getByRole("button", { name: "Add a login" }).click()
  const signing = dialog(page, "Sign in")
  const opens = async (press: () => Promise<void>) => {
    const opened = page.context().waitForEvent("page")
    await press()
    const other = await opened
    await other.close()
    return other.url()
  }
  const first = await opens(() => signing.getByRole("button", { name: "Open the sign-in page" }).click())
  const code = signing.getByLabel("Code")
  await code.fill("wrong")
  await signing.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(signing.getByRole("alert")).toHaveText("No pending sign-in; it may have timed out.")
  const second = await opens(() => signing.getByRole("button", { name: "Start over with a new code" }).click())
  expect([first, second].map((address) => new URL(address).searchParams.get("turn"))).toEqual(["1", "2"])
  await expect(code).toHaveValue("")
  await expect(signing.getByRole("alert")).toHaveCount(0)
  await code.fill("right")
  await signing.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(notice(page, "Signed in")).toBeVisible()
  expect(
    asked.filter(([name]) => name.endsWith("sign_in")).map(([name, { credential }]) => [name, credential]),
  ).toEqual([
    ["start_sign_in", undefined],
    ["finish_sign_in", "login-1"],
    ["cancel_sign_in", "login-1"],
    ["start_sign_in", undefined],
    ["finish_sign_in", "login-2"],
  ])
  await check()
})

test("the arrow keys move through what's written in a box, not out of it", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  const patterns = page.getByRole("textbox", { name: "Leave out" })
  await patterns.fill("one-*\ntwo-*")
  await patterns.press("Control+Home")
  await patterns.press("ArrowDown")
  await expect(patterns).toBeFocused()
  await patterns.press("ArrowDown")
  await expect(patterns).toBeFocused()
  await expect(patterns).toHaveValue("one-*\ntwo-*")
  await check()
})

test.describe("with agy signed in", () => {
  test.use({ agyLogin: true })

  test("another Google account is added and switched to, also while a reply is being written", async ({ page }) => {
    const check = await watchPage(page)
    await page.context().route("https://accounts.google.test/**", (route) => route.fulfill({ body: "Signed in" }))
    await signIn(page)
    await createCharacter(page, "nova")
    await openSettings(page, "Providers")
    await row(page, "Antigravity").getByRole("link").click()
    const ada = row(page, "ada@example.com")
    const bea = row(page, "bea@example.com")
    await expect(ada).toContainText("In use")
    await expect(ada.getByRole("button", { name: /^(Use|Keep)/ })).toHaveCount(0)

    await page.getByRole("button", { name: "Add a login" }).click()
    const signing = dialog(page, "Sign in")
    const opened = page.context().waitForEvent("page")
    await signing.getByRole("button", { name: "Open the sign-in page" }).click()
    await (await opened).close()
    await signing.getByLabel("Code, or the address you ended up at").fill("4/bea@example.com")
    await signing.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(notice(page, 'Signed in "bea@example.com"; agy still uses "ada@example.com"')).toBeVisible()
    await expect(bea).toContainText("Works")

    await bea.getByRole("button", { name: "Use bea@example.com" }).click()
    await expect(bea).toContainText("In use")
    await expect(ada.getByRole("button", { name: "Use ada@example.com" })).toBeVisible()

    await leaveSettings(page)
    await box(page).fill("Which account is this?")
    await box(page).press("Enter")
    await expect(writing(page)).toContainText("Still thinking")
    await openSettings(page, "Providers")
    await row(page, "Antigravity").getByRole("link").click()
    await ada.getByRole("button", { name: "Use ada@example.com" }).click()
    await expect(ada).toContainText("Next")
    await expect(
      page.getByText("Shore moves to ada@example.com when the replies in progress have finished."),
    ).toBeVisible()
    await bea.getByRole("button", { name: "Keep using bea@example.com" }).click()
    await expect(ada).not.toContainText("Next")
    await ada.getByRole("button", { name: "Use ada@example.com" }).click()
    await expect(ada).toContainText("Next")
    await leaveSettings(page)
    await stopButton(page).click()
    await expect(writing(page)).toHaveCount(0)
    await openSettings(page, "Providers")
    await row(page, "Antigravity").getByRole("link").click()
    await expect(ada).toContainText("In use")

    const act = async (name: string, item: string) => {
      await row(page, name)
        .getByRole("button", { name: `Options for ${name}` })
        .click()
      await choose(page, menuFor(page, name), item)
    }
    await act("bea@example.com", "Rename…")
    const renaming = dialog(page, "Rename bea@example.com")
    await renaming.getByLabel("Name").fill("weekend")
    await renaming.getByRole("button", { name: "Rename", exact: true }).click()
    await expect(row(page, "weekend")).toContainText("bea@example.com")
    await act("weekend", "Remove…")
    await dialog(page, "Remove weekend?").getByRole("button", { name: "Remove", exact: true }).click()
    await expect(row(page, "weekend")).toHaveCount(0)
    await expect(ada).toContainText("In use")
    await check()
  })
})
