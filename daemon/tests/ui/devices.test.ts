import { describe, expect, spyOn, test } from "bun:test"
import type { OperationDescriptor } from "../../src/protocol/operations.ts"
import type { WebDevice } from "../../src/ui/data/types.ts"
import { useShore } from "./shore.ts"

const page = useShore()

const devices = () => import("../../src/ui/data/devices.ts")

const device = (id: string): WebDevice => ({ id, kind: "browser", name: id, created_at: 0, current: false })

const operation = (name: string, label: string): OperationDescriptor => ({
  name,
  label,
  category: "Application",
  scope: "global",
  prerequisites: [],
  effects: [],
  confirmation: "none",
  fields: {},
  input: {},
  output: {},
})

const here = (origin: string) => {
  const { happyDOM } = globalThis as unknown as { happyDOM: { setURL: (url: string) => void } }
  const before = location.href
  happyDOM.setURL(`${origin}/v4`)
  return { [Symbol.dispose]: () => happyDOM.setURL(before) }
}

describe("signed-in devices", () => {
  test("are read again every five seconds, and their page says what goes wrong", async () => {
    const { useDevices } = await devices()
    using asked = spyOn(page.shore.connection, "devices").mockResolvedValue({ devices: [device("laptop")] })
    const { result } = await page.hook(() => {
      const { data, error, refetch } = useDevices()
      return { data, error, refetch }
    })
    expect(result.current.data?.devices.map(({ id }) => id)).toEqual(["laptop"])
    expect(page.asking(["devices"])).toMatchObject({ refetchInterval: 5000 })
    asked.mockRejectedValue(new Error("No answer."))
    await page.acting(() => result.current.refetch())
    expect([result.current.error?.message, page.error()]).toEqual(["No answer.", ""])
  })

  test("can be signed out", async () => {
    const { signOut, signOutDevice } = await devices()
    using all = spyOn(page.shore.connection, "signOut").mockResolvedValue()
    using one = spyOn(page.shore.connection, "revokeDevice").mockResolvedValue()
    await signOutDevice(device("laptop"))
    expect(one).toHaveBeenCalledWith("laptop")
    expect(all).not.toHaveBeenCalled()
    await signOut()
    expect(all).toHaveBeenCalledTimes(1)
  })

  test("the password is chosen the first time and changed after that", async () => {
    const { savePassword, usePasswordSet } = await devices()
    using _ = spyOn(page.shore.connection, "signInState").mockResolvedValue({ password_set: true })
    using choose = spyOn(page.shore.connection, "choosePassword").mockResolvedValue()
    using change = spyOn(page.shore.connection, "changePassword").mockResolvedValue()
    expect((await page.hook(usePasswordSet)).result.current).toBe(true)
    await savePassword("new")
    await savePassword("newer", "new")
    expect([choose.mock.calls, change.mock.calls]).toEqual([[["new"]], [["new", "newer"]]])
  })
})

describe("the address other devices use", () => {
  const address = async () => {
    const { useAddressForOthers } = await devices()
    const { result } = await page.hook(useAddressForOthers)
    return {
      now: () => [result.current.address, result.current.origin, result.current.onlyHere],
      change: (next: string) => page.acting(() => result.current.change(next)),
    }
  }

  test("is this page's, unless that only works on this machine", async () => {
    expect((await address()).now()).toEqual(["http://shore.test:7340", "http://shore.test:7340", false])
    using _ = here("http://127.0.0.1:7340")
    expect((await address()).now()).toEqual(["", undefined, false])
  })

  test("can be typed, and is kept for next time", async () => {
    const typed = await address()
    await typed.change("192.168.1.5")
    expect(typed.now()).toEqual(["192.168.1.5", "http://192.168.1.5:7340", false])
    expect((await address()).now()).toEqual(typed.now())
    await typed.change("localhost")
    expect(typed.now()).toEqual(["localhost", "http://localhost:7340", true])
    await typed.change("")
    expect(typed.now()).toEqual(["", undefined, false])
    expect((await address()).now()).toEqual(["http://shore.test:7340", "http://shore.test:7340", false])
  })
})

describe("a sign-in link", () => {
  test("holds a code that still works, and gets a new one before it expires", async () => {
    const { useSignInLink } = await devices()
    using _ = spyOn(Date, "now").mockReturnValue(5000)
    using code = spyOn(page.shore.connection, "loginCode").mockResolvedValue({ code: "one", expires_at: 5001 })
    const { result, rerender } = await page.hook(useSignInLink, "http://shore.test:7340")
    expect(result.current.link).toBe("http://shore.test:7340/v4/#login=one")
    expect(page.asking(["sign-in code"])).toMatchObject({
      gcTime: 0,
      staleTime: 240_000,
      refetchInterval: 240_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
    })

    code.mockResolvedValue({ code: "two", expires_at: 5000 })
    await page.acting(() => result.current.again())
    expect([code.mock.calls.length, result.current.link]).toEqual([2, undefined])

    code.mockRejectedValue(new Error("No answer."))
    await page.acting(() => result.current.again())
    expect([result.current.error?.message, page.error()]).toEqual(["No answer.", ""])

    await page.acting(() => rerender(undefined))
    expect(result.current.link).toBeUndefined()
  })

  test("isn't made without an address", async () => {
    const { useSignInLink } = await devices()
    using code = spyOn(page.shore.connection, "loginCode").mockResolvedValue({ code: "one", expires_at: 5001 })
    expect((await page.hook(useSignInLink, undefined)).result.current.link).toBeUndefined()
    expect(code).not.toHaveBeenCalled()
  })
})

describe("keys for scripts", () => {
  test("may do everything but move between threads", async () => {
    const { useOperationLabels, useOperations } = await devices()
    page.answer({
      discover_operations: {
        operations: [operation("status", "Status"), operation("switch_thread", "Switch thread")],
        requests: [operation("message", "Send a message"), operation("switch_character", "Switch character")],
      },
    })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    const { result } = await page.hook(() => ({ every: useOperations(), labels: useOperationLabels() }))
    expect(result.current.every.map(({ name }) => name)).toEqual(["message", "status"])
    expect(result.current.labels(["status", "gone"])).toBe("Status and gone")
  })

  test("are made with a name and what they may do, and shown with an example", async () => {
    const { keyExample, makeKey } = await devices()
    const made = { device: device("k"), token: "secret" }
    using key = spyOn(page.shore.connection, "automationKey").mockResolvedValue(made)
    expect(await makeKey("Backup", ["status"])).toEqual(made)
    expect(key).toHaveBeenCalledWith("Backup", ["status"])
    expect(keyExample("secret")).toBe(
      [
        "curl -X POST http://shore.test:7340/api/op/status \\",
        '  -H "Authorization: Bearer secret" \\',
        `  -H "Content-Type: application/json" -d '{}'`,
      ].join("\n"),
    )
    expect(keyExample("secret", "context")).toStartWith("curl -X POST http://shore.test:7340/api/op/context ")
  })
})
