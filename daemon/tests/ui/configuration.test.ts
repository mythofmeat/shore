import { describe, expect, test } from "bun:test"
import type { ConfigSetting } from "../../src/ui/data/configuration.ts"
import type { ConfigSchemaEntry, ConfigSources } from "../../src/ui/data/types.ts"
import { useShore } from "./shore.ts"

const page = useShore()

const configuration = () => import("../../src/ui/data/configuration.ts")

const entry = (key: string, more: Partial<ConfigSchemaEntry> = {}): ConfigSchemaEntry => ({
  key,
  kind: "string",
  type: "string",
  settable: true,
  optional: true,
  restart_required: false,
  secret: false,
  values: [],
  ...more,
})

const sources: ConfigSources = {
  chat_models: ["anthropic:opus", "openai:gpt"],
  tools: ["read", "write"],
  characters: [],
  providers: [],
}

const settingFor = async (given: ConfigSchemaEntry, now: unknown, usual: unknown = {}) => {
  const { configGroups } = await configuration()
  const setting = configGroups([given], sources, now, usual)[0]?.settings[0]
  if (setting === undefined) throw new Error("no setting")
  return setting
}

const saved = {
  set: "",
  value: null,
  previous: null,
  file: "",
  action: "",
  restart_required: [],
  masked_by_preference: null,
}

describe("sizes", () => {
  test("are written in the largest unit that fits, and read back", async () => {
    const { bytesIn, sizeText } = await configuration()
    const sizes = [0, 1023, 1024, 5 * 1024 ** 2, 2 * 1024 ** 3, 1000, 16e6, 4e9]
    const written = ["0", "1023", "1 KiB", "5 MiB", "2 GiB", "1 KB", "16 MB", "4 GB"]
    expect(sizes.map(sizeText)).toEqual(written)
    expect(written.slice(2).map(bytesIn)).toEqual(sizes.slice(2).map(String))
    expect([bytesIn(" 1.5mib "), bytesIn("10kb"), bytesIn("5"), bytesIn("a lot")]).toEqual([
      "1572864",
      "10000",
      "5",
      "a lot",
    ])
  })
})

describe("the configuration", () => {
  test("is in groups: Shore's own first, then providers and models", async () => {
    const { configGroups } = await configuration()
    const groups = configGroups(
      [
        entry("providers.openai.sdk"),
        entry('chat."anthropic:opus".temperature'),
        entry('chat."anthropic:opus".top_p'),
        entry("new_thing.on"),
        entry("daemon.web.port"),
        entry("chat.display_name"),
        entry("texts.hello"),
        entry("chat.hidden", { settable: false }),
        entry("providers.<name>.sdk"),
      ],
      sources,
      {},
      {},
    )
    expect(
      groups.map(({ id, kind, name, about, settings }) => [
        id,
        kind,
        name,
        about,
        ...settings.map((each) => each.name),
      ]),
    ).toEqual([
      ["chat", "shore", "Chat", "Your name, fallback model, timestamps", "display_name"],
      ["daemon", "shore", "Server", "Address, encryption, shutting down", "web.port"],
      ["new_thing", "shore", "New thing", "", "on"],
      ["providers.openai", "provider", "OpenAI", "", "sdk"],
      ["chat.anthropic:opus", "model", "opus", "Anthropic", "temperature", "top_p"],
    ])
  })

  test("is in parts where a group is large", async () => {
    const { configGroups, partsOf } = await configuration()
    const keys = ["images.read.quality", "images.upload.quality", "images.read.format", "images.new.format"]
    const [group] = configGroups(
      keys.map((key) => entry(key)),
      sources,
      {},
      {},
    )
    expect(
      partsOf(group?.settings ?? []).map(({ part, name, settings }) => [part, name, settings.map(({ key }) => key)]),
    ).toEqual([
      ["images.read", "Read from files", ["images.read.quality", "images.read.format"]],
      ["images.upload", "Sent by you", ["images.upload.quality"]],
      ["images.new", "", ["images.new.format"]],
    ])
  })

  test("can be searched by name, what's said about it, and group", async () => {
    const { configGroups, settingsMatching } = await configuration()
    const groups = configGroups(
      [entry("chat.display_name", { description: "What characters call you" }), entry("usage.day_start")],
      sources,
      {},
      {},
    )
    const found = (query: string) =>
      settingsMatching(groups, query).map(({ settings }) => settings.map(({ key }) => key))
    expect(found("display")).toEqual([["chat.display_name"]])
    expect(found("call you")).toEqual([["chat.display_name"]])
    expect(found("usage")).toEqual([["usage.day_start"]])
    expect(found("nothing")).toEqual([])
  })
})

describe("a setting", () => {
  test("is a switch, a choice, several choices, lines, or text", async () => {
    const kind = async (more: Partial<ConfigSchemaEntry>, now?: unknown) =>
      (await settingFor(entry("a.b", more), { a: { b: now } })).kind
    expect([
      await kind({ kind: "boolean" }, true),
      await kind({ kind: "boolean" }),
      await kind({ kind: "enum", values: ["low"] }),
      await kind({ kind: "list", values: ["only"] }),
      await kind({ kind: "list" }),
      await kind({}),
    ]).toEqual(["switch", "choice", "choice", "choices", "lines", "text"])
  })

  test("shows what it's set to, as it would be typed", async () => {
    const value = async (now: unknown, more: Partial<ConfigSchemaEntry> = {}) => {
      const { value: text, values, unit } = await settingFor(entry("a.b", more), { a: { b: now } })
      return [text, values, unit]
    }
    expect(await value("Ada")).toEqual(["Ada", [], ""])
    expect(await value(5)).toEqual(["5", [], ""])
    expect(await value(null)).toEqual(["", [], ""])
    expect(await value(undefined)).toEqual(["", [], ""])
    expect(await value(2048, { units: "bytes" })).toEqual(["2 KiB", [], "bytes"])
    expect(await value(2048, { units: "tokens" })).toEqual(["2048", [], "tokens"])
    expect(await value(["a", { b: 1 }], { kind: "list" })).toEqual(['["a",{"b":1}]', ["a", '{"b":1}'], ""])
  })

  test("offers what Shore knows, and what's set already", async () => {
    const tools = entry("a.b", { kind: "list", source: "tools" })
    expect((await settingFor(tools, { a: { b: ["paint", "read"] } })).options).toEqual(["read", "write", "paint"])
    const one = entry("a.b", { kind: "list", values: ["only"] })
    expect((await settingFor(one, { a: { b: ["paint"] } })).options).toEqual(["only", "paint"])
    expect((await settingFor(entry("a.b", { kind: "list" }), { a: { b: ["paint"] } })).options).toEqual([])
    const model = entry("a.b", { kind: "enum", source: "chat_models" })
    expect((await settingFor(model, { a: { b: "openai:gpt" } })).options).toEqual(sources.chat_models)
  })

  test("never shows a secret, only that there is one", async () => {
    const secret = entry("a.b", { secret: true })
    expect(await settingFor(secret, { a: { b: "hunter2" } })).toMatchObject({ value: "", hidden: true, secret: true })
    expect(await settingFor(secret, {})).toMatchObject({ value: "", hidden: false })
    expect((await settingFor(entry("a.b"), { a: { b: "x" } })).hidden).toBe(false)
  })

  test("says what it was before it was changed", async () => {
    const note = async (now: unknown, usual: unknown, more: Partial<ConfigSchemaEntry> = {}) =>
      (await settingFor(entry("a.b", { description: "How many.", ...more }), { a: { b: now } }, { a: { b: usual } }))
        .note
    expect([
      await note(5, 3),
      await note(3, 3),
      await note(5, null),
      await note(5, ""),
      await note(["a"], ["b", "c"], { kind: "list" }),
      await note(5, 3, { description: "How many. Defaults to three." }),
      await note(5, 3, { description: "Three by default." }),
      await note(4096, 2048, { units: "bytes" }),
    ]).toEqual([
      "How many. Defaults to 3.",
      "How many.",
      "How many.",
      "How many.",
      "How many. Defaults to b, c.",
      "How many. Defaults to three.",
      "Three by default.",
      "How many. Defaults to 2 KiB.",
    ])
    const { description: _, ...bare } = entry("a.b")
    expect((await settingFor(bare, {})).note).toBe("")
  })
})

describe("the configuration page", () => {
  const view = { config: { chat: { display_name: "Ada" } }, defaults: {} }
  const schema = { schema: [entry("chat.display_name"), entry("texts.hello")], sources }

  test("shows it once all of it is there, and says what goes wrong", async () => {
    const { useConfiguration } = await configuration()
    page.answer({ config_schema: schema, config: view })
    const { result } = await page.hook(useConfiguration)
    expect(result.current.groups?.map(({ settings }) => settings.map(({ value }) => value))).toEqual([["Ada"]])
    const failing = { ...schema }
    for (const broken of ["config_schema", "config"]) {
      page.client.clear()
      page.answer({
        config_schema: failing,
        config: view,
        [broken]: () => {
          throw new Error(`No ${broken}.`)
        },
      })
      const shown = await page.hook(useConfiguration)
      expect([shown.result.current.groups, shown.result.current.error?.message]).toEqual([undefined, `No ${broken}.`])
      expect(page.error()).toBe("")
    }
  })

  test("ignores an answer about a change", async () => {
    const { useConfiguration } = await configuration()
    page.answer({ config_schema: schema, config: saved })
    expect((await page.hook(useConfiguration)).result.current.groups).toBeUndefined()
  })

  test("says when the open character has their own", async () => {
    const { useOwnConfiguration } = await configuration()
    const info = {
      name: "ada",
      active: true,
      config_dir: "",
      workspace_dir: "",
      prompt_files: [],
      has_config_override: true,
      pending_deferred_edits: [],
      data_dir: "",
      has_data: true,
    }
    page.answer({ character_info: info })
    expect((await page.hook(useOwnConfiguration)).result.current).toStartWith("ada has their own configuration file.")
    page.client.clear()
    page.answer({ character_info: { ...info, has_config_override: false } })
    expect((await page.hook(useOwnConfiguration)).result.current).toBeUndefined()
    page.client.clear()
    page.answer({ character_info: { ...info, name: "bo" } })
    expect((await page.hook(useOwnConfiguration)).result.current).toBeUndefined()
  })

  test("asks about nobody while no character is open", async () => {
    const { useOwnConfiguration } = await configuration()
    await page.open({ selected_character: null, selected_thread: null })
    await page.hook(useOwnConfiguration)
    expect(page.asked("character_info")).toEqual([])
  })

  test("lists the settings search can find, when asked", async () => {
    const { useConfigKeys } = await configuration()
    page.answer({ config_schema: schema })
    expect((await page.hook(useConfigKeys, false)).result.current).toBeUndefined()
    expect(page.asked("config_schema")).toEqual([])
    expect((await page.hook(useConfigKeys, true)).result.current).toEqual(["chat.display_name"])
  })

  test("leaves it to the page to say what goes wrong", async () => {
    const { useConfigKeys, useConfigPreview, useOwnConfiguration } = await configuration()
    page.answer(() => {
      throw new Error("No answer.")
    })
    const { result } = await page.hook(() => [useConfigKeys(true), useOwnConfiguration(), useConfigPreview().error])
    expect(result.current).toEqual([undefined, undefined, expect.objectContaining({ message: "No answer." })])
    expect(page.error()).toBe("")
  })

  test("looks at the files, and reads them again when told", async () => {
    const { reloadConfig, useConfigCheck, useConfigPreview, useTools } = await configuration()
    const reload = { applied: false, config_path: "", character: null, changed_prompt_files: ["a.md"] }
    const check = {
      valid: true,
      warnings: [],
      info: [],
      config_dir: "",
      data_dir: "",
      cache_dir: "",
      chat_models: 2,
      providers: 1,
    }
    page.answer({ config_check: check, config_reload: reload, tools: { tools: [], mcp: [], warnings: [] } })
    expect((await page.hook(useConfigCheck)).result.current?.chat_models).toBe(2)
    expect((await page.hook(() => useConfigPreview().data)).result.current).toEqual(reload)
    expect((await page.hook(useTools)).result.current).toBeDefined()
    await reloadConfig()
    expect(page.asked("config_reload")).toEqual([{}, { apply: true }])
  })

  test("says when a change waits or doesn't show", async () => {
    const { saveConfig } = await configuration()
    const setting = async (more: Partial<ConfigSchemaEntry> = {}): Promise<ConfigSetting> =>
      settingFor(entry("a.b", more), {})
    page.answer({ config: saved })
    expect(await saveConfig(await setting(), "5")).toBeUndefined()
    expect(await saveConfig(await setting({ units: "bytes" }), "2 KiB")).toBeUndefined()
    expect(page.asked("config")).toEqual([
      { key: "a.b", value: "5" },
      { key: "a.b", value: "2048" },
    ])
    expect(await saveConfig(await setting({ restart_required: true }), "5")).toBe(
      "Saved. It applies once Shore restarts.",
    )
    page.answer({ config: { ...saved, masked_by_preference: "anthropic:opus" } })
    expect(await saveConfig(await setting({ restart_required: true }), "5")).toBe(
      "Saved. opus stays in use here, because it was chosen directly.",
    )
  })
})
