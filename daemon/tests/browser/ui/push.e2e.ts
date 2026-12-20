import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import { openSettings, signIn, title, watchPage } from "./helpers.ts"

const KEPT = "shore.e2e.push"

async function standInForPushService(page: Page) {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  const keys = {
    p256dh: [...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))],
    auth: [...crypto.getRandomValues(new Uint8Array(16))],
  }
  await page.addInitScript(
    ({ p256dh, auth, kept }) => {
      const made = () => ({
        endpoint: "https://push.invalid/e2e",
        expirationTime: null,
        getKey: (name: string) => new Uint8Array(name === "auth" ? auth : p256dh).buffer,
        unsubscribe: () => {
          localStorage.removeItem(kept)
          return Promise.resolve(true)
        },
      })
      Object.assign(PushManager.prototype, {
        subscribe: ({ applicationServerKey }: { applicationServerKey: ArrayBuffer }) => {
          localStorage.setItem(kept, String(new Uint8Array(applicationServerKey).length))
          return Promise.resolve(made())
        },
        getSubscription: () => Promise.resolve(localStorage.getItem(kept) === null ? null : made()),
      })
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" })
    },
    { ...keys, kept: KEPT },
  )
}

test("a browser can take notifications while Shore is closed, keeps doing so after a reload, and can stop", async ({
  page,
  context,
  baseURL,
}) => {
  const check = await watchPage(page)
  await context.grantPermissions(["notifications"], { origin: baseURL ?? "" })
  await standInForPushService(page)
  await signIn(page)
  await openSettings(page, "Notifications")
  const choice = (name: string) =>
    page.getByRole("group", { name: "Show them" }).getByRole("button", { name, exact: true })
  const answered = (path: string) => page.waitForResponse((response) => response.url().endsWith(`/api/push/${path}`))
  await expect(choice("Never")).toHaveAttribute("aria-pressed", "true")

  const subscribed = answered("subscribe")
  await choice("Always").click()
  expect((await subscribed).status()).toBe(204)
  await expect(choice("Always")).toHaveAttribute("aria-pressed", "true")
  expect(await page.evaluate((kept) => localStorage.getItem(kept), KEPT), "the daemon's own key").toBe("65")
  const worker = await page.evaluate(async () => {
    const { active, scope } = await navigator.serviceWorker.ready
    return [active?.scriptURL, active?.state, scope]
  })
  expect(worker).toEqual([`${baseURL ?? ""}/sw.js`, "activated", `${baseURL ?? ""}/`])

  const again = answered("subscribe")
  await page.reload()
  await expect(title(page)).toHaveText("Notifications")
  expect((await again).status(), "a reload gives Shore what the browser kept").toBe(204)
  await expect(choice("Always")).toHaveAttribute("aria-pressed", "true")

  const unsubscribed = answered("unsubscribe")
  await choice("Never").click()
  expect((await unsubscribed).status()).toBe(204)
  await expect(choice("Never")).toHaveAttribute("aria-pressed", "true")
  expect(await page.evaluate((kept) => localStorage.getItem(kept), KEPT)).toBeNull()
  await check()
})

test("a browser can install v4 as an app: nothing in its manifest stands in the way", async ({ page }) => {
  const check = await watchPage(page)
  await page.goto("/v4")
  await expect(page.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()
  const devtools = await page.context().newCDPSession(page)
  await expect
    .poll(async () => (await devtools.send("Page.getAppManifest")).url)
    .toMatch(/\/assets\/manifest-[0-9a-f]{16}\.webmanifest$/)
  expect((await devtools.send("Page.getAppManifest")).errors).toEqual([])
  expect(await devtools.send("Page.getInstallabilityErrors")).toEqual({ installabilityErrors: [] })
  await check()
})
