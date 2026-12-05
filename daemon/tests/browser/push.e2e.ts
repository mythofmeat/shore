import { expect, test } from "./fixtures.ts";
import { signIn, watchPage } from "./helpers.ts";

async function stubbedPushService(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const p256dh = [...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];
  const auth = [...crypto.getRandomValues(new Uint8Array(16))];
  return `(() => {
    const P256DH = new Uint8Array(${JSON.stringify(p256dh)});
    const AUTH = new Uint8Array(${JSON.stringify(auth)});
    const KEPT = "shore.e2e.push";
    const made = () => ({
      endpoint: "https://push.invalid/e2e", expirationTime: null,
      getKey: (name) => (name === "auth" ? AUTH : P256DH).slice().buffer,
      unsubscribe: async () => { localStorage.removeItem(KEPT); return true; },
    });
    PushManager.prototype.subscribe = async function (options) {
      window.shoreServerKeyBytes = new Uint8Array(options.applicationServerKey).length;
      localStorage.setItem(KEPT, "subscribed");
      return made();
    };
    PushManager.prototype.getSubscription = async function () { return localStorage.getItem(KEPT) === null ? null : made(); };
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" });
  })();`;
}

test("a browser can take pushes: the switch subscribes with the daemon's key and gives the daemon the subscription, the service worker runs under the page's policy, a reload keeps it on, and switching off ends it", async ({ page, context, baseURL }) => {
  const finish = await watchPage(page);
  await context.grantPermissions(["notifications"], { origin: baseURL ?? "" });
  await page.addInitScript(await stubbedPushService());
  await signIn(page);
  await page.goto(`${new URL(page.url()).pathname}#settings/appearance`);
  const toggle = page.getByRole("switch", { name: "Push to this browser" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  const subscribed = page.waitForResponse((response) => response.url().endsWith("/api/push/subscribe"));
  await toggle.click();

  expect((await subscribed).status()).toBe(204);
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate("window.shoreServerKeyBytes")).toBe(65);
  const worker = await page.evaluate<string[]>("navigator.serviceWorker.ready.then((registration) => [registration.active.scriptURL, registration.active.state, registration.scope])");
  expect(worker.map((part) => part.replace(new URL(page.url()).origin, ""))).toEqual(["/sw.js", "activated", "/"]);

  const resubscribed = page.waitForResponse((response) => response.url().endsWith("/api/push/subscribe"));
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  expect((await resubscribed).status(), "a reload gives the daemon the subscription the browser kept").toBe(204);
  await expect(page.getByRole("switch", { name: "Push to this browser" })).toHaveAttribute("aria-checked", "true");

  const unsubscribed = page.waitForResponse((response) => response.url().endsWith("/api/push/unsubscribe"));
  await page.getByRole("switch", { name: "Push to this browser" }).click();
  expect((await unsubscribed).status()).toBe(204);
  await expect(page.getByRole("switch", { name: "Push to this browser" })).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate("localStorage.getItem('shore.e2e.push')")).toBeNull();
  await finish();
});
