import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { message } from "./made-up.ts"
import { freshCopy, useShore } from "./shore.ts"

type Grant = "default" | "granted" | "denied"

const page = useShore()

const shown: FakeNotification[] = []

class FakeNotification {
  static permission: Grant = "granted"
  static answer: Grant = "granted"
  static requestPermission() {
    FakeNotification.permission = FakeNotification.answer
    return Promise.resolve(FakeNotification.permission)
  }
  onclick: (() => void) | null = null
  open = true
  constructor(
    readonly title: string,
    readonly options: { body: string },
  ) {
    shown.push(this)
  }
  close() {
    this.open = false
  }
}

const bytes = new Uint8Array([1]).buffer

function browserWithPush() {
  let subscription: object | null = null
  const unsubscribe = () => {
    subscription = null
    return Promise.resolve(true)
  }
  const signedUp = () => {
    subscription = { endpoint: "https://push.test/1", getKey: () => bytes, unsubscribe }
    return Promise.resolve(subscription)
  }
  const pushManager = { getSubscription: () => Promise.resolve(subscription), subscribe: signedUp }
  const registration = { pushManager }
  page.swap(globalThis, "PushManager", class {})
  page.swap(navigator, "serviceWorker", {
    ready: Promise.resolve(registration),
    getRegistration: () => Promise.resolve(registration),
    register: () => Promise.resolve(),
  })
  return { signedUp }
}

const keptElsewhere = async (on: string) => {
  const { kept, usePreferences } = await import("../../src/ui/data/preferences.ts")
  kept.setItem("shore.notify", on)
  await page.acting(() => usePreferences.setState({}))
}

const notifications = async () => {
  const copy = await freshCopy<typeof import("../../src/ui/data/notifications.ts")>(
    "../../src/ui/data/notifications.ts",
  )
  const { result } = await page.hook(copy.useNotifications)
  return {
    openNotifiedWith: copy.openNotifiedWith,
    now: () => result.current,
    choose: (when: "never" | "open" | "always") => page.acting(() => result.current.change(when)),
  }
}

let revision = 1

const reply = () => {
  revision += 1
  return page.receive({
    type: "new_message",
    revision,
    character: "ada",
    thread: "story",
    ...message(`m${revision}`, { role: "assistant", content: "The beans are up." }),
  })
}

const bodies = () => shown.filter(({ open }) => open).map(({ options }) => options.body)

beforeEach(async () => {
  await keptElsewhere("false")
  shown.length = 0
  FakeNotification.permission = "granted"
  FakeNotification.answer = "granted"
  page.swap(globalThis, "isSecureContext", true)
  page.swap(globalThis, "Notification", FakeNotification)
  page.swap(document, "hasFocus", () => false)
})

describe("notifications", () => {
  test("are off until chosen, and then come while Shore is open and somewhere else is looked at", async () => {
    const { choose, now } = await notifications()
    await reply()
    expect([now().when, bodies()]).toEqual(["never", []])
    await choose("open")
    expect(now()).toMatchObject({ when: "open", disabled: false, unanswered: false, blocked: false, pushes: true })
    await reply()
    expect(bodies()).toEqual(["The beans are up."])
    dispatchEvent(new Event("focus"))
    expect(bodies()).toEqual([])
    await choose("never")
    await reply()
    expect([now().when, bodies()]).toEqual(["never", []])
  })

  test("open their thread when they're clicked", async () => {
    const { choose, openNotifiedWith } = await notifications()
    const open = mock()
    await choose("open")
    await reply()
    shown.at(-1)?.onclick?.()
    openNotifiedWith(open)
    shown.at(-1)?.onclick?.()
    expect(open.mock.calls).toEqual([["ada", "story"]])
  })

  test("follow a choice made in another window", async () => {
    const { now } = await notifications()
    await keptElsewhere("true")
    expect(now().when).toBe("open")
  })

  test("say when the browser hasn't been answered, refuses them, or can't show any", async () => {
    FakeNotification.permission = "default"
    FakeNotification.answer = "default"
    const asked = await notifications()
    expect(asked.now()).toMatchObject({ when: "never", unanswered: false })
    await asked.choose("open")
    expect(asked.now()).toMatchObject({ unanswered: true, blocked: false, unavailable: false })

    FakeNotification.permission = "denied"
    expect((await notifications()).now()).toMatchObject({ unanswered: false, blocked: true, disabled: false })

    page.swap(globalThis, "Notification", undefined)
    expect((await notifications()).now()).toMatchObject({ unavailable: true, disabled: true, blocked: false })
  })

  test("come even while Shore is closed, if the browser can", async () => {
    browserWithPush()
    using key = spyOn(page.shore.connection, "pushKey").mockResolvedValue("AQID")
    using sign = spyOn(page.shore.connection, "subscribePush").mockResolvedValue()
    using cancel = spyOn(page.shore.connection, "unsubscribePush").mockResolvedValue()
    const { choose, now } = await notifications()
    expect(now()).toMatchObject({ when: "never", cannotPush: false })

    await choose("always")
    expect([now().when, key.mock.calls.length, sign.mock.calls.length]).toEqual(["always", 1, 1])
    await reply()
    expect(bodies()).toEqual([])
    await choose("always")
    expect([now().when, cancel.mock.calls.length]).toEqual(["always", 0])

    await choose("open")
    expect([now().when, cancel.mock.calls]).toEqual(["open", [["https://push.test/1"]]])
    await reply()
    expect(bodies()).toEqual(["The beans are up."])

    await choose("always")
    await choose("never")
    expect([now().when, cancel.mock.calls.length]).toEqual(["never", 2])
  })

  test("can't be changed while the browser is asking", async () => {
    FakeNotification.permission = "default"
    const { promise, resolve } = Promise.withResolvers<Grant>()
    using _ = spyOn(FakeNotification, "requestPermission").mockReturnValue(promise)
    const { choose, now } = await notifications()
    await choose("open")
    expect(now().disabled).toBe(true)
    await page.acting(() => resolve("granted"))
    expect(now().disabled).toBe(false)
  })

  test("can't be changed while Shore finds out whether this browser already gets them", async () => {
    const { signedUp } = browserWithPush()
    await signedUp()
    const { promise, resolve } = Promise.withResolvers<void>()
    using _ = spyOn(page.shore.connection, "subscribePush").mockReturnValue(promise)
    const { now } = await notifications()
    await page.lose()
    await page.comeBack()
    expect(now()).toMatchObject({ when: "never", disabled: true })
    await page.acting(() => resolve())
    expect(now()).toMatchObject({ when: "always", disabled: false })
  })

  test("are the app's own in the desktop app, and only come while it's open where the browser can't push", async () => {
    expect((await notifications()).now()).toMatchObject({ cannotPush: true, pushes: true })
    page.swap(globalThis, "__shoreDesktop", true)
    expect((await notifications()).now().pushes).toBe(false)
  })
})
