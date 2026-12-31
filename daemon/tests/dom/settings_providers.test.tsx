import { describe, expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { replace } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };
const CHECKED = "2026-11-28T02:31:00Z";
const RESETS = "2026-12-02T02:59:00Z";
const FETCHED = "2026-11-27T21:23:00Z";
const NO_CACHE = { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null };
const limit = (cost: number, period: string, spent: number, reached = false) => ({ cost_usd: cost, period, spent_usd: spent, at_limit: reached, resets_at: RESETS });

const key = (name: string, extra: Record<string, unknown> = {}) => ({
  name, kind: "api_key", enabled: true, standing: "works", detail: null, hint: "…-key", env: null, checked_at: null, pinned: false, in_use: false, warn_on_fallback: false,
  limit: null, usage: null, windows: [], ...extra,
});
const login = (name: string, extra: Record<string, unknown> = {}) => key(name, { kind: "login", hint: name, plan: "pro", ...extra });
const window = (label: string, used: number, extra: Record<string, unknown> = {}) => ({ window: label, label, percent_used: used, resets_at: null, ...extra });
const provider = (name: string, extra: Record<string, unknown> = {}) => ({
  name, enabled: true, sdk: "openai", base_url: null, discovery_enabled: false, keys: [], ignore_models: [], subscription: false, no_auth: false,
  selection: "order", pinned: null, credentials: [], cache: NO_CACHE, ...extra,
});
const agy = (name: string, credential: Record<string, unknown> = {}) => provider(name, {
  sdk: "agy", no_auth: true, credential_kind: "none", selection: "manual", discovery_enabled: true, credentials: [key("google", { kind: "none", hint: null, in_use: true, ...credential })],
});
const claude = (credentials: unknown[], extra: Record<string, unknown> = {}) => provider("claude_agent", { sdk: "claude_agent", selection: "manual", credential_kind: "login", credentials, ...extra });

let providers: unknown[] = [];
const changed = (args: Record<string, unknown>, message: string) => ({ provider: providers.find((item) => (item as { name: string }).name === args["provider"]), message, file: "/srv/shore/config.toml" });
const lists = () => app.socket().sent.filter((request) => request["name"] === "list_providers").length;

function serve(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  app.answer((request) => {
    const name = String(request["name"]);
    const own = overrides[name];
    if (own !== undefined) return own(request["args"] as Record<string, unknown>);
    if (name === "list_providers") return { providers };
    if (name === "provider_presets") return { presets: [], sdks: ["openai", "anthropic", "claude_agent"] };
    return undefined;
  });
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text, tone]) => [text, tone ?? "info"]);
}

async function page() {
  const { ProvidersPage } = await import("../../src/browser/settings/Providers.tsx");
  const view = await mount(<ProvidersPage state={app.state().workspace.getSnapshot()} />);
  await settle();
  return view;
}

async function formats() { return await import("../../src/browser/settings/shared.tsx"); }

const card = (root: ParentNode, name: string) => {
  const found = [...root.querySelectorAll(".provider")].find((item) => item.querySelector(".provider-title .setting-label")?.textContent === name);
  if (found === undefined) throw new Error(`no provider ${name}`);
  return found;
};
const row = (root: ParentNode, name: string) => {
  const found = [...root.querySelectorAll("li.credential")].find((item) => item.querySelector(".credential-title .mono")?.textContent === name);
  if (found === undefined) throw new Error(`no credential ${name}`);
  return found;
};
const pill = (part: Element) => {
  const found = part.querySelector(".status-pill");
  return [found?.textContent, found?.classList[1] ?? null];
};
const head = (part: Element) => [part.querySelector(".provider-title .setting-description")?.textContent, ...pill(part.querySelector(".provider-head") ?? part), part.classList.contains("disabled")];
const facts = (part: Element) => [...part.querySelectorAll(":scope > .kv .kv-row")].map((item) => [item.querySelector("dt")?.textContent, item.querySelector("dd")?.textContent]);
const footer = (part: Element) => [...part.querySelectorAll(":scope > .actions-row button")].map((item) => item.textContent);
const listName = (part: Element) => part.querySelector(".credential-list")?.getAttribute("aria-label") ?? null;
const shown = (part: Element) => [
  [...part.querySelectorAll(".credential-title .tag")].map((item) => item.textContent),
  [...part.querySelectorAll(".credential-main > .setting-description")].map((item) => item.textContent),
  ...pill(part),
  [...part.querySelectorAll(".actions-row button")].map((item) => item.getAttribute("aria-label") ?? item.textContent),
  part.classList.contains("disabled"),
];
const sections = (root: ParentNode) => [...root.querySelectorAll(".settings-section")].map((section) => [
  section.querySelector("h2")?.textContent, section.querySelector(".settings-section-head .settings-description")?.textContent ?? null,
  [...section.querySelectorAll(".provider-title .setting-label")].map((item) => item.textContent),
]);
const pageActions = (root: Element) => [...root.querySelectorAll(":scope > .actions-row button")].map((item) => [item.textContent, (item as HTMLButtonElement).disabled]);
const empty = (root: ParentNode) => root.querySelector(".settings-empty")?.textContent ?? null;
const dialog = (root: ParentNode) => root.querySelector("dialog");
const dialogTitle = (root: ParentNode) => dialog(root)?.querySelector("h2")?.textContent ?? null;
const named = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

type MenuEntry = "—" | (string | boolean | null | undefined)[];

async function menu(part: Element, name: string): Promise<MenuEntry[]> {
  const trigger = button(part, `Actions for ${name}`);
  await click(trigger);
  const list = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  const items = [...list?.children ?? []].map((item) => item.getAttribute("role") === "separator" ? "—" : [
    item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-description")?.textContent ?? null, (item as HTMLButtonElement).disabled, item.classList.contains("danger"),
  ]);
  await click(trigger);
  return items;
}

async function choose(part: Element, name: string, label: string) {
  await click(button(part, `Actions for ${name}`));
  const item = [...document.querySelectorAll("[role=menuitem]")].find((each) => each.querySelector(".menu-label")?.textContent === label);
  if (item === undefined) throw new Error(`no menu item ${label}`);
  await click(item);
  await settle();
}

async function release(name: string, data: unknown) {
  const held = app.socket().sent.filter((request) => request["name"] === name).at(-1);
  await acting(() => {
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name, data });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
  });
  await settle();
}

async function refuse(name: string, message: string) {
  const held = app.socket().sent.filter((request) => request["name"] === name).at(-1);
  await acting(() => { app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "failed", error: { code: "internal_error", message } }); });
  await settle();
}

async function submit(root: ParentNode): Promise<Event> {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  await acting(async () => { dialog(root)?.querySelector("form")?.dispatchEvent(event); await Bun.sleep(5); });
  return event;
}

const model = (id: string, extra: Record<string, unknown> = {}) => ({
  source: "discovered", model_id: id, display_name: null, sdk: "openai", owned_by: null, context_length: null, max_output_tokens: null,
  supports_tools: null, supports_images: null, supports_reasoning: null, supports_prompt_cache: null, discovered_at: FETCHED, ...extra,
});
const configured = (id: string, max: number | null) => ({ source: "static", name: id, qualified_name: `fixture/${id}`, model_id: id, sdk: "openai", max_output_tokens: max });
const table = (part: Element) => [...part.querySelectorAll(".provider-models tbody tr")].map((item) => [
  item.className, ...[...item.querySelectorAll("td")].map((cell) => [...cell.childNodes].map((node) => node.textContent).join(" | ")),
]);
const notes = (part: Element) => [...part.querySelectorAll(".provider-models [role=status], .provider-models p")].map((item) => item.getAttribute("aria-label") ?? item.textContent);
const hiddenBox = (part: Element) => part.querySelector<HTMLInputElement>(".provider-models input[type=checkbox]");

const field = (root: ParentNode, label: string) => {
  const found = [...dialog(root)?.querySelectorAll("label.field") ?? []].find((item) => item.querySelector("span")?.textContent?.startsWith(label) === true)?.querySelector("input, select, textarea");
  if (found === null || found === undefined) throw new Error(`no field ${label}`);
  return found;
};
const tick = async (root: ParentNode, label: string) => {
  await click([...dialog(root)?.querySelectorAll("label.check") ?? []].find((item) => item.textContent === label)?.querySelector("input"));
};
const form = (root: ParentNode) => [...dialog(root)?.querySelectorAll("label.field, label.check, .field-row") ?? []].map((item) => {
  const control = item.querySelector<HTMLInputElement>("input, select, textarea");
  if (item.matches("label.check")) return [item.textContent, control?.checked];
  if (item.matches(".field-row")) return [item.querySelector(".field-label")?.textContent, item.querySelector("[role=switch]")?.getAttribute("aria-checked") === "true"];
  return [item.querySelector("span")?.textContent, control?.value];
});
const texts = (root: ParentNode) => [...dialog(root)?.querySelectorAll(".form-text, [role=alert]") ?? []].map((item) => item.textContent);
const submitButton = (root: ParentNode) => {
  const found = dialog(root)?.querySelector<HTMLButtonElement>("button[type=submit]");
  return [found?.textContent, found?.disabled, found?.className];
};
const typed = (root: ParentNode) => [...dialog(root)?.querySelectorAll("input.mono, textarea") ?? []].map((item) => [item.getAttribute("placeholder"), item.getAttribute("spellcheck")]);
const saved = (name: string, message: string) => ({ provider: provider(name), message, file: "/srv/shore/config.toml" });

describe("the providers page", () => {
  test("puts the providers that can't make calls first, then the ready ones, then those turned off, and says the same of each provider as of its keys", async () => {
    const { formatTime } = await formats();
    providers = [
      provider("fixture", {
        base_url: "http://models.test/v1", discovery_enabled: true, ignore_models: ["vendor/*"], cache: { present: true, models: 3, visible: 2, hidden: 1, fetched_at: FETCHED },
        credentials: [key("default", { kind: "env", env: "FIXTURE_KEY", standing: "not_checked", in_use: true }), key("spare")],
      }),
      claude([login("work", { in_use: true }), login("home", { standing: "over_quota" })], { discovery_enabled: true }),
      provider("local", { no_auth: true, sdk: "anthropic", credential_kind: "none", credentials: [key("none", { kind: "none", hint: null, standing: "not_checked" })] }),
      provider("off", { enabled: false, discovery_enabled: true, credentials: [key("main")] }),
      provider("missing", { credentials: [key("ci", { kind: "env", env: "CI_KEY", hint: null, standing: "missing", detail: "CI_KEY is not set on the daemon" })] }),
      provider("rejected", { credentials: [key("bad", { standing: "invalid" }), key("old", { standing: "invalid" })] }),
      provider("idle", { credentials: [key("parked", { enabled: false })] }),
      provider("credit", { credentials: [key("spent", { standing: "over_quota" })] }),
      claude([login("gone", { standing: "signed_out", in_use: true })], { name: "lapsed" }),
      provider("unchecked", { discovery_enabled: true, cache: { present: true, models: 4, visible: 4, hidden: 0, fetched_at: FETCHED }, credentials: [key("new", { standing: "not_checked" })] }),
      claude([login("full", { standing: "over_quota", in_use: true }), login("also", { standing: "over_quota" })], { name: "capped" }),
      provider("empty"),
      claude([], { name: "fresh" }),
      claude([login("away", { standing: "over_quota", in_use: true }), login("spare")], { name: "stuck" }),
      provider("parked", { enabled: false }),
    ];
    serve();
    const view = await page();
    expect([dialogTitle(view.host), empty(view.host)], "nothing is open yet, and the list isn't empty").toEqual([null, null]);
    expect(sections(view.host)).toEqual([
      ["Needs attention", "Providers unable to handle requests.", ["missing", "rejected", "idle", "credit", "lapsed", "capped", "empty", "fresh", "stuck"]],
      ["Ready", null, ["fixture", "claude_agent", "local", "unchecked"]],
      ["Disabled", "Disabled providers are not used for model calls.", ["off", "parked"]],
    ]);
    const names = ["fixture", "claude_agent", "local", "unchecked", "missing", "rejected", "idle", "credit", "lapsed", "capped", "empty", "fresh", "stuck", "off"];
    const cards = names.map((name) => card(view.host, name));
    expect(cards.map(head)).toEqual([
      ["openai · http://models.test/v1", "Ready", "ok", false], ["claude_agent", "Ready", "ok", false], ["anthropic", "Ready", "ok", false], ["openai", "Unchecked", "off", false],
      ["openai", "No valid key", "warn", false], ["openai", "No valid key", "warn", false], ["openai", "All keys disabled", "warn", false], ["openai", "Over quota", "warn", false],
      ["claude_agent", "Not signed in", "warn", false], ["claude_agent", "At limit", "warn", false], ["openai", "No API key", "warn", false], ["claude_agent", "Not signed in", "warn", false],
      ["claude_agent", "At limit", "warn", false], ["openai", undefined, null, true],
    ]);
    const byName = new Map(names.map((name, index) => [name, cards[index] as Element]));
    const at = (name: string) => byName.get(name) as Element;
    expect(["fixture", "claude_agent", "local", "unchecked", "missing", "rejected", "capped", "off"].map((name) => facts(at(name)))).toEqual([
      [["Selection", "Automatic (first working key in order)"], ["Models", `2 discovered, 1 ignored, fetched ${formatTime(FETCHED)}`], ["Ignored models", "vendor/*"]],
      [["Selection", "Manual (stays on the chosen login)"], ["Models", "Discovery enabled (not yet fetched)"]],
      [["Auth", "None"], ["Models", "Static configuration only"]],
      [["Models", `4 discovered, fetched ${formatTime(FETCHED)}`]],
      [["Models", "Static configuration only"]],
      [["Selection", "Automatic (first working key in order)"], ["Models", "Static configuration only"]],
      [["Selection", "Manual (stays on the chosen login)"], ["Models", "Static configuration only"]],
      [],
    ]);
    expect(cards.map(listName)).toEqual([
      "fixture keys", "claude_agent logins", null, "unchecked keys", "missing keys", "rejected keys", "idle keys", "credit keys", "lapsed logins", "capped logins", "empty keys", "fresh logins", "stuck logins", null,
    ]);
    expect(["fixture", "claude_agent", "local", "unchecked", "lapsed", "off"].map((name) => footer(at(name)))).toEqual([
      ["Add key", "Show models", "Fetch model list"], ["Add login", "Show models", "Fetch model list"], ["Show models"], ["Add key", "Show models", "Fetch model list"], ["Add login", "Show models"], [],
    ]);
    expect([...at("off").querySelectorAll(".provider-head button")].map((item) => item.getAttribute("aria-label") ?? item.textContent)).toEqual(["Enable", "Actions for off"]);
    await view.unmount();
  });

  test("says what each key or login is doing, once, in the words its provider uses", async () => {
    const { formatCost, formatNumber, formatTime } = await formats();
    providers = [
      provider("fixture", {
        credentials: [
          key("default", { kind: "env", env: "FIXTURE_KEY", standing: "not_checked", in_use: true }),
          key("spare", { usage: { cost_usd: 1.5, calls: 1234, since: CHECKED }, limit: limit(5, "month", 1.5), checked_at: CHECKED }),
          key("once", { usage: { cost_usd: 0.25, calls: 1, since: CHECKED } }),
        ],
      }),
      claude([
        login("work", { in_use: true, windows: [window("session", 0.27, { resets_at: RESETS }), window("weekly", 0.84)] }),
        login("home", { standing: "over_quota", detail: "weekly limit reached", plan: undefined, hint: "home@example.com" }),
      ]),
      provider("missing", { credentials: [
        key("ci", { kind: "env", env: "CI_KEY", hint: null, standing: "missing", detail: "CI_KEY is not set on the daemon" }),
        key("lost", { standing: "missing", detail: "no key saved on the daemon" }),
        key("blank", { standing: "missing" }),
      ] }),
      provider("rejected", { credentials: [key("bad", { standing: "invalid", detail: "rejected: HTTP 401" }), key("old", { standing: "invalid", detail: "REJECTED" })] }),
      provider("idle", { credentials: [key("parked", { enabled: false, detail: "ok" })] }),
      provider("credit", { credentials: [key("spent", { standing: "over_quota", detail: "out of credit", limit: limit(5, "day", 5, true) })] }),
      claude([login("gone", { standing: "signed_out", detail: "the saved sign-in expired", plan: undefined })], { name: "lapsed" }),
    ];
    serve();
    const view = await page();
    expect(["default", "spare", "once", "work", "home", "ci", "lost", "blank", "bad", "old", "parked", "spent", "gone"].map((name) => shown(row(view.host, name)))).toEqual([
      [["In use"], ["$FIXTURE_KEY …-key", ""], "Unchecked", "off", ["Test", "Actions for default"], false],
      [[], ["Stored on daemon …-key", `${formatCost(1.5)} in last 30 days (${formatNumber(1234)} calls) · Limit ${formatCost(5)}/month: ${formatCost(1.5)} spent · Checked ${formatTime(CHECKED)}`], "Valid", "ok", ["Test", "Actions for spare"], false],
      [[], ["Stored on daemon …-key", `${formatCost(0.25)} in last 30 days (1 call)`], "Valid", "ok", ["Test", "Actions for once"], false],
      [["In use"], ["Claude login · pro", `Session 27%, resets ${formatTime(RESETS)}`, "Week 84%", ""], "Valid", "ok", ["Check", "Actions for work"], false],
      [[], ["Claude login · home@example.com", ""], "At limit", "warn", ["Check", "Use home", "Actions for home"], false],
      [[], ["CI_KEY is not set on the daemon", ""], "Missing", "warn", ["Test", "Actions for ci"], false],
      [[], ["no key saved on the daemon", ""], "Missing", "warn", ["Test", "Actions for lost"], false],
      [[], ["Stored on daemon …-key", ""], "Missing", "warn", ["Test", "Actions for blank"], false],
      [[], ["Stored on daemon …-key", "rejected: HTTP 401", ""], "Rejected", "warn", ["Test", "Actions for bad"], false],
      [[], ["Stored on daemon …-key", ""], "Rejected", "warn", ["Test", "Actions for old"], false],
      [["Disabled"], ["Stored on daemon …-key", ""], "Valid", "ok", ["Test", "Actions for parked"], true],
      [[], ["Stored on daemon …-key", "out of credit", `Limit ${formatCost(5)}/day: ${formatCost(5)} spent (reached)`], "Over quota", "warn", ["Test", "Actions for spent"], false],
      [[], ["Claude login", "the saved sign-in expired", ""], "Signed out", "warn", ["Check", "Sign in", "Actions for gone"], false],
    ]);
    await view.unmount();
  });

  test("a provider that runs on agy shows agy's sign-in as its one row, says the same of the provider as of the sign-in, and has it checked", async () => {
    const { formatTime } = await formats();
    providers = [
      agy("agy", { checked_at: CHECKED, windows: [window("Gemini Models weekly limit", 0.23, { resets_at: RESETS })] }),
      agy("out", { standing: "signed_out", detail: "agy is not signed in to a Google account" }),
      agy("spent", { standing: "over_quota", detail: "nothing is left this week", windows: [window("Gemini Models weekly limit", 1)] }),
      agy("unread", { standing: "not_checked" }),
      provider("local", { no_auth: true, credential_kind: "none", credentials: [key("none", { kind: "none", hint: null })] }),
    ];
    const toasts = await toastSpy();
    serve({ test_credential: (args) => ({ provider: args["provider"], credential: "google", ok: true, standing: "works", detail: "signed in", model_count: null }) });
    const view = await page();
    const names = ["agy", "out", "spent", "unread", "local"];
    const cards = names.map((name) => card(view.host, name));
    expect(sections(view.host)).toEqual([
      ["Needs attention", "Providers unable to handle requests.", ["out", "spent"]],
      ["Ready", null, ["agy", "unread", "local"]],
    ]);
    expect(cards.map(head)).toEqual([
      ["agy", "Ready", "ok", false], ["agy", "Not signed in", "warn", false], ["agy", "At limit", "warn", false], ["agy", "Unchecked", "off", false], ["openai", "Ready", "ok", false],
    ]);
    const listed = [["Models", "Discovery enabled (not yet fetched)"]];
    expect(cards.map(facts)).toEqual([listed, listed, listed, listed, [["Auth", "None"], ["Models", "Static configuration only"]]]);
    expect(cards.map(listName)).toEqual(["agy sign-in", "out sign-in", "spent sign-in", "unread sign-in", null]);
    const fetches = ["Show models", "Fetch model list"];
    expect(cards.map(footer)).toEqual([fetches, fetches, fetches, fetches, ["Show models"]]);
    expect(cards.slice(0, 4).map((part) => shown(row(part, "google")))).toEqual([
      [["In use"], ["agy Google sign-in", `Gemini Models weekly limit 23%, resets ${formatTime(RESETS)}`, `Checked ${formatTime(CHECKED)}`], "Valid", "ok", ["Check", "Sign in again"], false],
      [["In use"], ["agy Google sign-in", "agy is not signed in to a Google account", ""], "Signed out", "warn", ["Check", "Sign in"], false],
      [["In use"], ["agy Google sign-in", "Gemini Models weekly limit 100%", ""], "At limit", "warn", ["Check", "Sign in again"], false],
      [["In use"], ["agy Google sign-in", ""], "Unchecked", "off", ["Check", "Sign in again"], false],
    ]);
    const since = app.socket().sent.length;
    await click(button(row(card(view.host, "out"), "google"), "Check"));
    await settle();
    expect([named(since, "test_credential"), toasts()]).toEqual([[{ provider: "out", credential: "google" }], [["google: signed in", "info"]]]);
    await view.unmount();
  });

  test("an empty list says so, and the page's own buttons add a provider once the presets are in and fetch every model list", async () => {
    providers = [];
    const toasts = await toastSpy();
    serve({ provider_presets: () => HOLD, refresh_all_provider_models: () => HOLD });
    const view = await page();
    expect([empty(view.host), sections(view.host), pageActions(view.host), dialogTitle(view.host)]).toEqual(["No providers configured. Add a provider to make its models available.", [], [["Add provider", true]], null]);
    await release("provider_presets", { presets: [{ name: "openrouter", sdk: "openai", base_url: "https://openrouter.ai/api/v1", api_key_env: "OPENROUTER_API_KEY", discover: true, configured: false, credential_kind: "api_key" }], sdks: ["openai"] });
    expect(pageActions(view.host)).toEqual([["Add provider", false]]);
    await click(button(view.host, "Add provider"));
    expect(dialogTitle(view.host)).toBe("Add provider");
    await click(button(dialog(view.host) ?? view.host, "Cancel"));
    expect(dialogTitle(view.host)).toBeNull();
    await view.unmount();

    for (const shelf of [[provider("plain")], [provider("plain"), provider("off", { enabled: false, discovery_enabled: true })]]) {
      providers = shelf;
      const quiet = await page();
      await release("provider_presets", { presets: [], sdks: ["openai"] });
      expect([pageActions(quiet.host), empty(quiet.host)]).toEqual([[["Add provider", false]], null]);
      await quiet.unmount();
    }

    providers = [provider("fixture", { discovery_enabled: true }), provider("broken", { discovery_enabled: true })];
    const view2 = await page();
    await release("provider_presets", { presets: [], sdks: ["openai"] });
    expect(pageActions(view2.host)).toEqual([["Add provider", false], ["Fetch all model lists", false]]);
    const ok = (name: string) => ({ provider: name, ok: true, model_count: 2, fetched_at: FETCHED, cache_path: "/srv/shore/models.json" });
    for (const [results, toast] of [
      [[ok("fixture"), ok("broken")], ["Fetched model lists from fixture, broken", "info"]],
      [[ok("fixture"), { provider: "broken", ok: false, error: "HTTP 500" }], ["Failed to fetch model lists from broken (HTTP 500)", "error"]],
    ] as const) {
      const listed = lists();
      await click(button(view2.host, "Fetch all model lists"));
      expect(pageActions(view2.host)).toEqual([["Add provider", false], ["Fetching…", true]]);
      await release("refresh_all_provider_models", { results, skipped: [] });
      expect([pageActions(view2.host), lists() - listed, toasts().at(-1)]).toEqual([[["Add provider", false], ["Fetch all model lists", false]], 1, [...toast]]);
    }
    await view2.unmount();
  });

  test("a key's menu makes it the only key and goes back to choosing, reorders, disables and enables it, and opens its limit, rename, replace and remove dialogs", async () => {
    providers = [provider("fixture", { credentials: [key("first", { kind: "env", env: "FIRST_KEY" }), key("second", { pinned: true, limit: limit(5, "day", 0) }), key("third", { enabled: false })] })];
    const toasts = await toastSpy();
    serve({
      select_credential: (args) => changed(args, args["credential"] === null ? "picks automatically" : `uses only ${(args["credential"] as string)}`),
      order_credentials: (args) => changed(args, `order ${(args["order"] as string[]).join(",")}`),
      update_credential: (args) => changed(args, `${(args["credential"] as string)} ${args["enabled"] === true ? "on" : args["enabled"] === false ? "off" : "changed"}`),
      remove_credential: (args) => changed(args, `removed ${(args["credential"] as string)}`),
    });
    const view = await page();
    const fixture = card(view.host, "fixture");
    const [first, second, third] = ["first", "second", "third"].map((name) => row(fixture, name)) as [Element, Element, Element];
    expect([await menu(first, "first"), await menu(second, "second"), await menu(third, "third")]).toEqual([
      [["Pin this key", null, false, false], ["Move up", null, true, false], ["Move down", null, false, false], "—", ["Disable", null, false, false], ["Set spending limit…", null, false, false], ["Rename…", null, false, false], "—", ["Remove…", null, false, true]],
      [["Automatic selection", "First working key in order", false, false], ["Move up", null, false, false], ["Move down", null, false, false], "—", ["Disable", null, false, false], ["Edit spending limit…", null, false, false], ["Rename…", null, false, false], ["Replace key…", null, false, false], "—", ["Remove…", null, false, true]],
      [["Pin this key", null, true, false], ["Move up", null, false, false], ["Move down", null, true, false], "—", ["Enable", null, false, false], ["Set spending limit…", null, false, false], ["Rename…", null, false, false], ["Replace key…", null, false, false], "—", ["Remove…", null, false, true]],
    ]);

    const since = app.socket().sent.length;
    const listed = lists();
    await choose(first, "first", "Pin this key");
    await choose(second, "second", "Automatic selection");
    await choose(first, "first", "Move down");
    await choose(third, "third", "Move up");
    await choose(second, "second", "Disable");
    await choose(third, "third", "Enable");
    expect([named(since, "select_credential"), named(since, "order_credentials"), named(since, "update_credential")]).toEqual([
      [{ provider: "fixture", credential: "first" }, { provider: "fixture", credential: null }],
      [{ provider: "fixture", order: ["second", "first", "third"] }, { provider: "fixture", order: ["first", "third", "second"] }],
      [{ provider: "fixture", credential: "second", enabled: false }, { provider: "fixture", credential: "third", enabled: true }],
    ]);
    expect([lists() - listed, toasts()]).toEqual([6, [["uses only first", "info"], ["picks automatically", "info"], ["order second,first,third", "info"], ["order first,third,second", "info"], ["second off", "info"], ["third on", "info"]]]);

    for (const [part, name, item, title] of [
      [second, "second", "Edit spending limit…", "Spending limit for second"], [first, "first", "Set spending limit…", "Spending limit for first"], [second, "second", "Rename…", "Rename second"],
      [second, "second", "Replace key…", "Replace fixture key second"],
    ] as const) {
      await choose(part, name, item);
      expect(dialogTitle(view.host)).toBe(title);
      await click(button(dialog(view.host) ?? view.host, "Cancel"));
      expect(dialogTitle(view.host)).toBeNull();
    }

    for (const [part, name, action, text] of [
      [first, "first", "Remove key", "Stops fixture from reading $FIRST_KEY; the environment variable itself is not modified."], [second, "second", "Remove key", "Removes this API key from fixture and deletes the stored secret."],
    ] as const) {
      await choose(part, name, "Remove…");
      expect([dialogTitle(view.host), dialog(view.host)?.querySelector(".form-text")?.textContent, dialog(view.host)?.querySelector("button[type=submit]")?.textContent]).toEqual([`Remove ${name}?`, text, action]);
      const before = lists();
      await submit(view.host);
      expect([dialogTitle(view.host), named(since, "remove_credential").at(-1), lists() - before, toasts().at(-1)]).toEqual([null, { provider: "fixture", credential: name }, 1, [`removed ${name}`, "info"]]);
    }
    await view.unmount();
  });

  test("a key's Test button says it is working until the provider answers", async () => {
    providers = [provider("fixture", { credentials: [key("spare")] })];
    const toasts = await toastSpy();
    serve({ test_credential: () => HOLD });
    const view = await page();
    const spare = row(view.host, "spare");
    const since = app.socket().sent.length;
    await click(button(spare, "Test"));
    expect([button(spare, "Working…").disabled, named(since, "test_credential")]).toEqual([true, [{ provider: "fixture", credential: "spare" }]]);
    const listed = lists();
    await release("test_credential", { provider: "fixture", credential: "spare", ok: true, standing: "works", detail: "2 models", model_count: 2 });
    expect([button(spare, "Test").disabled, toasts(), lists() - listed]).toEqual([false, [["spare: 2 models", "info"]], 1]);
    await view.unmount();
  });

  test("a Claude login is used, checked, signed in again, renamed and removed, and the daemon's own login is only signed in again", async () => {
    providers = [claude([login("work", { in_use: true }), login("home"), login("gone", { standing: "signed_out" })]), claude([login("subscription", { in_use: true })], { name: "own" })];
    const toasts = await toastSpy();
    serve({
      select_credential: (args) => changed(args, `now ${String(args["credential"])}`),
      test_credential: (args) => ({ provider: "claude_agent", credential: args["credential"], ok: true, standing: "works", detail: "signed in", model_count: null }),
      remove_credential: (args) => changed(args, `removed ${(args["credential"] as string)}`),
    });
    const view = await page();
    const agent = card(view.host, "claude_agent");
    const [work, home, gone] = ["work", "home", "gone"].map((name) => row(agent, name)) as [Element, Element, Element];
    const own = row(card(view.host, "own"), "subscription");
    expect([work, home, gone, own].map((part) => shown(part)[4])).toEqual([
      ["Check", "Actions for work"], ["Check", "Use home", "Actions for home"], ["Check", "Sign in", "Actions for gone"], ["Check", "Actions for subscription"],
    ]);
    const rest: MenuEntry[] = [["Rename…", null, false, false], "—", ["Remove…", null, false, true]];
    const again: MenuEntry = ["Sign in again…", null, false, false];
    expect([await menu(work, "work"), await menu(home, "home"), await menu(gone, "gone"), await menu(own, "subscription")]).toEqual([[again, ...rest], [again, ...rest], rest, [again]]);

    const since = app.socket().sent.length;
    const listed = lists();
    await click(button(home, "Use home"));
    await settle();
    await click(button(home, "Check"));
    await settle();
    expect([named(since, "select_credential"), named(since, "test_credential"), lists() - listed, toasts()]).toEqual([
      [{ provider: "claude_agent", credential: "home" }], [{ provider: "claude_agent", credential: "home" }], 2, [["now home", "info"], ["home: signed in", "info"]],
    ]);

    for (const [item, title] of [["Sign in again…", "Sign home in again"], ["Rename…", "Rename home"]] as const) {
      await choose(home, "home", item);
      expect(dialogTitle(view.host)).toBe(title);
      await click(button(dialog(view.host) ?? view.host, "Cancel"));
      expect(dialogTitle(view.host)).toBeNull();
    }
    await click(button(gone, "Sign in"));
    expect(dialogTitle(view.host)).toBe("Sign gone in again");
    await click(button(dialog(view.host) ?? view.host, "Cancel"));

    await choose(home, "home", "Remove…");
    expect([dialogTitle(view.host), dialog(view.host)?.querySelector(".form-text")?.textContent, dialog(view.host)?.querySelector("button[type=submit]")?.textContent]).toEqual([
      "Remove home?", "Removes this login from claude_agent. The saved session is deleted and its directory is moved aside.", "Remove login",
    ]);
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "remove_credential"), toasts().at(-1)]).toEqual([null, [{ provider: "claude_agent", credential: "home" }], ["removed home", "info"]]);
    await view.unmount();
  });

  test("a provider's own controls show its models, refresh them, change its settings, turn it off and on, add a key or login, and remove it", async () => {
    providers = [
      provider("fixture", { discovery_enabled: true, credentials: [key("spare")] }),
      provider("off", { enabled: false }),
      claude([login("work")]),
    ];
    const toasts = await toastSpy();
    let refreshing = false;
    serve({
      refresh_provider_models: () => refreshing ? HOLD : { provider: "fixture", model_count: 7, fetched_at: FETCHED, cache_path: "/srv/shore/models.json" },
      update_provider: (args) => changed(args, `${(args["provider"] as string)} ${args["enabled"] === true ? "on" : "off"}`),
      remove_provider: (args) => ({ provider: args["provider"], keys_removed: 0, limits_removed: 0, file: "/srv/shore/config.toml" }),
    });
    const view = await page();
    const fixture = card(view.host, "fixture");
    const off = card(view.host, "off");
    const agent = card(view.host, "claude_agent");
    const models = () => {
      const toggle = [...fixture.querySelectorAll(":scope > .actions-row button")].find((item) => item.hasAttribute("aria-expanded"));
      return [toggle?.textContent, toggle?.getAttribute("aria-expanded"), fixture.querySelector(".provider-models") !== null];
    };
    expect(models()).toEqual(["Show models", "false", false]);
    await click(button(fixture, "Show models"));
    expect(models()).toEqual(["Hide models", "true", true]);
    await click(button(fixture, "Hide models"));
    expect(models()).toEqual(["Show models", "false", false]);

    const since = app.socket().sent.length;
    let listed = lists();
    await click(button(fixture, "Fetch model list"));
    await settle();
    expect([named(since, "refresh_provider_models"), lists() - listed, toasts().at(-1)]).toEqual([[{ provider: "fixture" }], 1, ["Found 7 models on fixture", "info"]]);
    refreshing = true;
    await click(button(fixture, "Fetch model list"));
    expect(button(fixture, "Fetching…").disabled).toBe(true);
    await release("refresh_provider_models", { provider: "fixture", model_count: 8, fetched_at: FETCHED, cache_path: "/srv/shore/models.json" });
    expect([button(fixture, "Fetch model list").disabled, toasts().at(-1)]).toEqual([false, ["Found 8 models on fixture", "info"]]);

    expect([await menu(fixture, "fixture"), await menu(off, "off")]).toEqual([
      [["Settings…", null, false, false], ["Disable", null, false, false], "—", ["Remove…", null, false, true]],
      [["Settings…", null, false, false], "—", ["Remove…", null, false, true]],
    ]);
    await click(document.body);
    listed = lists();
    await choose(agent, "claude_agent", "Disable");
    await click(button(off, "Enable"));
    await settle();
    expect([named(since, "update_provider"), lists() - listed, toasts().slice(-2)]).toEqual([
      [{ provider: "claude_agent", enabled: false }, { provider: "off", enabled: true }], 2, [["claude_agent off", "info"], ["off on", "info"]],
    ]);

    await choose(agent, "claude_agent", "Settings…");
    expect(dialogTitle(view.host)).toBe("claude_agent settings");
    await click(button(dialog(view.host) ?? view.host, "Cancel"));
    expect(dialogTitle(view.host)).toBeNull();
    for (const [part, label, title] of [[agent, "Add login", "Add Claude login"], [fixture, "Add key", "Add API key to fixture"]] as const) {
      await click(button(part, label));
      expect(dialogTitle(view.host)).toBe(title);
      await click(button(dialog(view.host) ?? view.host, "Cancel"));
      expect(dialogTitle(view.host)).toBeNull();
    }

    await choose(off, "off", "Remove…");
    expect([dialogTitle(view.host), dialog(view.host)?.querySelector("button[type=submit]")?.textContent]).toEqual(["Remove off?", "Remove provider"]);
    listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "remove_provider"), lists() - listed, toasts().at(-1)]).toEqual([null, [{ provider: "off" }], 1, ["Removed off", "info"]]);
    await view.unmount();
  });

  test("a provider's model list waits, says why it couldn't load, then lists the configured and discovered models with what each supports, and the ignored ones on request", async () => {
    const { formatNumber, formatTime } = await formats();
    providers = [provider("fixture", { discovery_enabled: true, credentials: [key("spare")] }), provider("bare", { discovery_enabled: true, credentials: [key("main")] })];
    serve({
      list_provider_models: (args) => args["provider"] === "bare" ? { provider: "bare", static: [], discovered: [], hidden: [], include_hidden: false, cache: { fetched_at: null, model_count: 0 } } : HOLD,
    });
    const listing = (hidden: unknown[]) => ({
      provider: "fixture", include_hidden: hidden.length > 0, cache: { fetched_at: FETCHED, model_count: 5 }, hidden,
      static: [configured("house", 8192), configured("spare-house", null)],
      discovered: [
        model("vendor/fast", { display_name: "Fast", context_length: 128_000, max_output_tokens: 4096, supports_tools: true, supports_images: true, supports_reasoning: true, supports_prompt_cache: true }),
        model("vendor/plain", { supports_tools: false, supports_images: false, supports_reasoning: false, supports_prompt_cache: false }),
      ],
    });
    const view = await page();
    const fixture = card(view.host, "fixture");
    const since = app.socket().sent.length;
    await click(button(fixture, "Show models"));
    expect([named(since, "list_provider_models"), hiddenBox(fixture)?.checked, notes(fixture), table(fixture)]).toEqual([[{ provider: "fixture", include_hidden: false }], false, ["Loading models"], []]);
    await refuse("list_provider_models", "fixture is unreachable");
    expect([notes(fixture), table(fixture)]).toEqual([["fixture is unreachable"], []]);

    await click(hiddenBox(fixture));
    await release("list_provider_models", listing([model("vendor/old", { display_name: "vendor/old" })]));
    const shownModels = [
      ["", "house", "Configured", "—", formatNumber(8192), "—"],
      ["", "spare-house", "Configured", "—", "—", "—"],
      ["", "vendor/fast | Fast", "Discovered", formatNumber(128_000), formatNumber(4096), "tools, images, reasoning, caching"],
      ["", "vendor/plain", "Discovered", "—", "—", "—"],
    ];
    expect([named(since, "list_provider_models").at(-1), hiddenBox(fixture)?.checked, notes(fixture), table(fixture)]).toEqual([
      { provider: "fixture", include_hidden: true }, true, [`Last refreshed ${formatTime(FETCHED)}.`], [...shownModels, ["muted-row", "vendor/old", "Hidden", "—", "—", "—"]],
    ]);
    await click(hiddenBox(fixture));
    await release("list_provider_models", listing([]));
    expect([named(since, "list_provider_models").at(-1), table(fixture)]).toEqual([{ provider: "fixture", include_hidden: false }, shownModels]);

    const bare = card(view.host, "bare");
    await click(button(bare, "Show models"));
    await settle();
    expect([notes(bare), table(bare)]).toEqual([["No models listed. Fetch the model list to discover models from this provider."], []]);
    await view.unmount();
  });

  test("adding a provider starts at the first preset not added yet, asks only for what that provider needs, and saves its key once the provider is in", async () => {
    providers = [provider("openrouter")];
    const toasts = await toastSpy();
    const presets = [
      { name: "openrouter", sdk: "openai", base_url: "https://openrouter.ai/api/v1", api_key_env: "OPENROUTER_API_KEY", discover: true, configured: true, credential_kind: "api_key" },
      { name: "groq", sdk: "openai", base_url: "https://api.groq.com/openai/v1", api_key_env: "GROQ_API_KEY", discover: true, configured: false, credential_kind: "api_key" },
      { name: "anthropic", sdk: "anthropic", base_url: null, api_key_env: null, discover: true, configured: false, credential_kind: "api_key" },
      { name: "claude_agent", sdk: "claude_agent", base_url: null, api_key_env: null, discover: true, configured: false, credential_kind: "login" },
      { name: "agy", sdk: "agy", base_url: null, api_key_env: null, discover: true, configured: false, credential_kind: "none" },
    ];
    let keying: (args: Record<string, unknown>) => unknown = () => HOLD;
    serve({
      provider_presets: () => ({ presets, sdks: ["openai", "anthropic", "claude_agent"] }),
      add_provider: (args) => saved(args["name"] as string, `added ${(args["name"] as string)}`),
      add_credential: (args) => keying(args),
    });
    const view = await page();
    const since = app.socket().sent.length;
    const open = async () => { await click(button(view.host, "Add provider")); };
    const radios = (source: string) => ["key", "env", "later"].map((each) => [
      { key: "Enter API key (stored on daemon, not shown again)", env: "Read from environment variable on daemon host", later: "Configure later" }[each], each === source,
    ]);
    const unchecked = ["Skip credential verification", false];

    await open();
    expect([
      dialogTitle(view.host), [...(field(view.host, "Provider") as HTMLSelectElement).options].map((item) => [item.textContent, item.disabled]), form(view.host), texts(view.host), typed(view.host), submitButton(view.host),
    ]).toEqual([
      "Add provider",
      [["OpenRouter (added)", true], ["groq", false], ["Anthropic", false], ["Claude Subscription", false], ["Antigravity (agy)", false], ["Custom provider or local server…", false]],
      [["Provider", "groq"], ["Discover models automatically", true], ...radios("key"), ["API key", ""], unchecked],
      ["openai · https://api.groq.com/openai/v1"], [[null, "false"]], ["Add", true, "button primary"],
    ]);
    await type(field(view.host, "API key"), "sk-groq");
    await tick(view.host, "Skip credential verification");
    expect(submitButton(view.host)).toEqual(["Add", false, "button primary"]);
    let listed = lists();
    expect((await submit(view.host)).defaultPrevented).toBe(true);
    expect([named(since, "add_provider"), named(since, "add_credential"), lists() - listed, submitButton(view.host)]).toEqual([
      [{ name: "groq" }], [{ provider: "groq", secret: "sk-groq", no_check: true }], 1, ["Working…", true, "button primary"],
    ]);
    await release("add_credential", saved("groq", "groq key default saved"));
    expect([dialogTitle(view.host), lists() - listed, toasts()]).toEqual([null, 2, [["groq key default saved", "info"]]]);

    await open();
    await type(field(view.host, "Provider"), "anthropic");
    await tick(view.host, "Read from environment variable on daemon host");
    expect([form(view.host), texts(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      [["Provider", "anthropic"], ["Discover models automatically", true], ...radios("env"), ["Environment variable", ""], unchecked], ["anthropic"], [["LLM_API_KEY", "false"]], ["Add", true, "button primary"],
    ]);
    await type(field(view.host, "Environment variable"), "  ANTHROPIC_KEY ");
    await tick(view.host, "Discover models automatically");
    keying = () => { throw new Error("ANTHROPIC_KEY is not set on the daemon"); };
    listed = lists();
    await submit(view.host);
    expect([named(since, "add_provider").at(-1), named(since, "add_credential").at(-1), lists() - listed, texts(view.host), submitButton(view.host)]).toEqual([
      { name: "anthropic", discover: false }, { provider: "anthropic", env: "ANTHROPIC_KEY" }, 1,
      ["anthropic", "Added anthropic, but failed to save API key: ANTHROPIC_KEY is not set on the daemon"], ["Save API key", false, "button primary"],
    ]);
    keying = () => HOLD;
    await submit(view.host);
    expect([texts(view.host), submitButton(view.host)]).toEqual([["anthropic"], ["Working…", true, "button primary"]]);
    await release("add_credential", saved("anthropic", "anthropic key default saved"));
    expect([dialogTitle(view.host), toasts().at(-1)]).toEqual([null, ["anthropic key default saved", "info"]]);

    await open();
    await tick(view.host, "Configure later");
    expect([form(view.host), submitButton(view.host)]).toEqual([[["Provider", "groq"], ["Discover models automatically", true], ...radios("later")], ["Add", false, "button primary"]]);
    const keys = named(since, "add_credential").length;
    listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_provider").at(-1), named(since, "add_credential").length - keys, lists() - listed, toasts().at(-1)]).toEqual([null, { name: "groq" }, 0, 1, ["Added groq", "info"]]);

    await open();
    await type(field(view.host, "Provider"), "claude_agent");
    expect([form(view.host), texts(view.host), submitButton(view.host)]).toEqual([
      [["Provider", "claude_agent"], ["Discover models automatically", true]],
      ["claude_agent", "This provider uses Claude OAuth logins instead of API keys. Sign in from the provider card after adding it."], ["Add", false, "button primary"],
    ]);
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_provider").at(-1), named(since, "add_credential").length - keys, toasts().at(-1)]).toEqual([null, { name: "claude_agent" }, 0, ["Added claude_agent", "info"]]);

    await open();
    await type(field(view.host, "Provider"), "agy");
    expect([form(view.host), texts(view.host), submitButton(view.host)]).toEqual([
      [["Provider", "agy"], ["Discover models automatically", true]],
      ["agy", "This provider uses agy with its own Google sign-in. Sign in from the provider card after adding it."], ["Add", false, "button primary"],
    ]);
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_provider").at(-1), named(since, "add_credential").length - keys, toasts().at(-1)]).toEqual([null, { name: "agy" }, 0, ["Added agy", "info"]]);

    await open();
    await type(field(view.host, "Provider"), "custom");
    expect([form(view.host), texts(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      [["Provider", "custom"], ["Name", ""], ["SDK", "openai"], ["Base URL", ""], ["No API key required", false], ["Discover models automatically", true], ...radios("key"), ["API key", ""], unchecked],
      [], [["local", "false"], ["http://localhost:11434/v1", "false"], [null, "false"]], ["Add", true, "button primary"],
    ]);
    const ready = () => submitButton(view.host)[1] === false;
    const steps: boolean[] = [];
    await type(field(view.host, "Name"), "Local");
    await type(field(view.host, "API key"), "sk-local");
    steps.push(ready());
    await type(field(view.host, "Base URL"), "  http://localhost:11434/v1 ");
    steps.push(ready());
    await tick(view.host, "No API key required");
    steps.push(ready());
    await type(field(view.host, "Name"), "");
    steps.push(ready());
    await type(field(view.host, "Name"), "local");
    await type(field(view.host, "Base URL"), "");
    steps.push(ready());
    await type(field(view.host, "SDK"), "anthropic");
    steps.push(ready());
    expect([steps, form(view.host)]).toEqual([
      [false, true, true, false, false, true],
      [["Provider", "custom"], ["Name", "local"], ["SDK", "anthropic"], ["Base URL", ""], ["No API key required", true], ["Discover models automatically", true]],
    ]);
    await type(field(view.host, "Base URL"), "  http://localhost:11434/v1 ");
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_provider").at(-1), named(since, "add_credential").length - keys, toasts().at(-1)]).toEqual([
      null, { name: "local", sdk: "anthropic", base_url: "http://localhost:11434/v1", no_auth: true }, 0, ["Added local", "info"],
    ]);

    await open();
    await type(field(view.host, "Provider"), "custom");
    await type(field(view.host, "Name"), "box");
    await type(field(view.host, "SDK"), "anthropic");
    await type(field(view.host, "API key"), "sk-box");
    keying = (args) => saved(args["provider"] as string, "box key default saved");
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_provider").at(-1), named(since, "add_credential").at(-1), toasts().at(-1)]).toEqual([
      null, { name: "box", sdk: "anthropic" }, { provider: "box", secret: "sk-box" }, ["box key default saved", "info"],
    ]);

    await open();
    await type(field(view.host, "Provider"), "custom");
    const fixed = () => ["Provider", "Name", "SDK", "Base URL"].map((label) => (field(view.host, label) as HTMLInputElement).disabled);
    const hint = () => dialog(view.host)?.querySelector(".form-hint")?.textContent ?? null;
    expect([fixed(), hint()]).toEqual([[false, false, false, false], "Enter the OpenAI-compatible base URL for this custom server."]);
    await type(field(view.host, "Name"), "den");
    await type(field(view.host, "Base URL"), "http://den:1/v1");
    await type(field(view.host, "API key"), "sk-den");
    expect(hint()).toBe(null);
    keying = () => { throw new Error("no room"); };
    await submit(view.host);
    expect([fixed(), submitButton(view.host)[0]], "the provider is in, so only its key is left to change").toEqual([[true, true, true, true], "Save API key"]);
    await view.unmount();
  });

  test("a key is added by pasting it or naming a variable, under a trimmed name if it has one, and an existing key is replaced in place", async () => {
    providers = [provider("empty"), provider("fixture", { credentials: [key("spare")] })];
    const toasts = await toastSpy();
    serve({
      add_credential: (args) => changed(args, `${(args["provider"] as string)} key saved`),
      update_credential: (args) => changed(args, `${(args["credential"] as string)} replaced`),
    });
    const view = await page();
    const since = app.socket().sent.length;
    const paste = ["Enter API key (stored on daemon, not shown again)", true];
    const variable = ["Read from environment variable on daemon host", false];
    const unchecked = ["Skip credential verification", false];

    await click(button(card(view.host, "empty"), "Add key"));
    expect([dialogTitle(view.host), form(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      "Add API key to empty", [["Name (optional)", ""], paste, variable, ["API key", ""], unchecked], [["default", "false"], [null, "false"]], ["Add key", true, "button primary"],
    ]);
    await type(field(view.host, "Name"), "  work  ");
    await type(field(view.host, "API key"), "sk-2");
    expect(submitButton(view.host)).toEqual(["Add key", false, "button primary"]);
    let listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_credential"), lists() - listed, toasts()]).toEqual([null, [{ provider: "empty", name: "work", secret: "sk-2" }], 1, [["empty key saved", "info"]]]);

    await click(button(card(view.host, "empty"), "Add key"));
    await tick(view.host, variable[0] as string);
    expect([form(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      [["Name (optional)", ""], [paste[0], false], [variable[0], true], ["Environment variable", ""], unchecked], [["default", "false"], ["OPENROUTER_WORK_KEY", "false"]], ["Add key", true, "button primary"],
    ]);
    await type(field(view.host, "Name"), "   ");
    await type(field(view.host, "Environment variable"), "  EMPTY_KEY ");
    await tick(view.host, unchecked[0] as string);
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "add_credential").at(-1)]).toEqual([null, { provider: "empty", env: "EMPTY_KEY", no_check: true }]);

    const fixture = card(view.host, "fixture");
    await click(button(fixture, "Add key"));
    expect([dialogTitle(view.host), typed(view.host)[0]]).toEqual(["Add API key to fixture", ["work", "false"]]);
    await click(button(dialog(view.host) ?? view.host, "Cancel"));

    await choose(row(fixture, "spare"), "spare", "Replace key…");
    expect([dialogTitle(view.host), form(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      "Replace fixture key spare", [["New API key", ""], unchecked], [[null, "false"]], ["Replace", true, "button primary"],
    ]);
    await type(field(view.host, "New API key"), "sk-3");
    await tick(view.host, unchecked[0] as string);
    listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "update_credential"), lists() - listed, toasts().at(-1)]).toEqual([
      null, [{ provider: "fixture", credential: "spare", secret: "sk-3", no_check: true }], 1, ["spare replaced", "info"],
    ]);
    await view.unmount();
  });

  test("a key's spending limit takes an amount above zero for a period, and a limit already set can be removed instead", async () => {
    providers = [provider("fixture", { credentials: [key("capped", { limit: limit(5, "day", 1) }), key("open")] })];
    const toasts = await toastSpy();
    serve({ set_credential_limit: (args) => changed(args, args["cost_usd"] === null ? "limit removed" : "limit saved") });
    const view = await page();
    const fixture = card(view.host, "fixture");
    const since = app.socket().sent.length;
    const amounts = async (...values: string[]) => {
      const seen: unknown[] = [];
      for (const value of values) {
        await type(field(view.host, "Maximum (USD)"), value);
        seen.push([(field(view.host, "Maximum (USD)") as HTMLInputElement).value, submitButton(view.host)[1]]);
      }
      return seen;
    };

    await choose(row(fixture, "capped"), "capped", "Edit spending limit…");
    expect([form(view.host), submitButton(view.host)]).toEqual([[["Maximum (USD)", "5"], ["Period", "day"], ["Remove spending limit", false]], ["Save limit", false, "button primary"]]);
    expect(await amounts("", "0", "1a", "0.5")).toEqual([["", true], ["0", true], ["1", false], ["0.5", false]]);
    await type(field(view.host, "Period"), "week");
    let listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "set_credential_limit"), lists() - listed, toasts()]).toEqual([
      null, [{ provider: "fixture", credential: "capped", cost_usd: 0.5, period: "week" }], 1, [["limit saved", "info"]],
    ]);

    await choose(row(fixture, "capped"), "capped", "Edit spending limit…");
    await tick(view.host, "Remove spending limit");
    const disabled = () => [...dialog(view.host)?.querySelectorAll<HTMLInputElement>(".inline-form input, .inline-form select") ?? []].map((item) => item.disabled);
    expect([disabled(), submitButton(view.host)]).toEqual([[true, true], ["Remove limit", false, "button danger"]]);
    listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "set_credential_limit").at(-1), lists() - listed, toasts().at(-1)]).toEqual([null, { provider: "fixture", credential: "capped", cost_usd: null }, 1, ["limit removed", "info"]]);

    await choose(row(fixture, "open"), "open", "Set spending limit…");
    expect([dialogTitle(view.host), form(view.host), disabled(), submitButton(view.host)]).toEqual(["Spending limit for open", [["Maximum (USD)", ""], ["Period", "month"]], [false, false], ["Save limit", true, "button primary"]]);
    await view.unmount();
  });

  test("a login's new name is trimmed, and a blank one can't be saved", async () => {
    providers = [claude([login("work", { in_use: true }), login("home")])];
    const toasts = await toastSpy();
    serve({ update_credential: (args) => changed(args, `${(args["credential"] as string)} renamed`) });
    const view = await page();
    const agent = card(view.host, "claude_agent");
    const since = app.socket().sent.length;
    await choose(row(agent, "home"), "home", "Rename…");
    expect([form(view.host), typed(view.host), submitButton(view.host)]).toEqual([[["New name", "home"]], [[null, "false"]], ["Rename", true, "button primary"]]);
    await type(field(view.host, "New name"), "  ");
    expect(submitButton(view.host)[1]).toBe(true);
    await type(field(view.host, "New name"), " house ");
    expect(submitButton(view.host)[1]).toBe(false);
    const listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "update_credential"), lists() - listed, toasts().at(-1)]).toEqual([null, [{ provider: "claude_agent", credential: "home", rename: "house" }], 1, ["home renamed", "info"]]);
    await view.unmount();
  });

  test("a provider's settings send only what changed, and saving with nothing changed closes without asking the daemon", async () => {
    providers = [provider("fixture", { base_url: "http://old.test/v1", discovery_enabled: true, ignore_models: ["vendor/*"] })];
    const toasts = await toastSpy();
    serve({ update_provider: (args) => changed(args, "fixture settings saved") });
    const view = await page();
    const fixture = card(view.host, "fixture");
    const since = app.socket().sent.length;
    const settings = async () => { await choose(fixture, "fixture", "Settings…"); };

    await settings();
    expect([form(view.host), typed(view.host), field(view.host, "Ignored models").getAttribute("rows"), submitButton(view.host)]).toEqual([
      [["SDK", "openai"], ["Base URL (leave empty for default)", "http://old.test/v1"], ["Discover models", true], ["Ignored models (one glob pattern per line; prefix with ! to un-ignore)", "vendor/*"], ["Subscription billing", false]],
      [[null, "false"], [null, null]], "3", ["Save", false, "button primary"],
    ]);
    let listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "update_provider"), lists() - listed, toasts()]).toEqual([null, [], 0, []]);

    await settings();
    await type(field(view.host, "SDK"), "anthropic");
    await type(field(view.host, "Base URL"), "  ");
    await click(button(dialog(view.host) ?? view.host, "Discover models"));
    await type(field(view.host, "Ignored models"), "vendor/*\n\n  !vendor/keep  \n");
    await click(button(dialog(view.host) ?? view.host, "Subscription billing"));
    listed = lists();
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "update_provider"), lists() - listed, toasts()]).toEqual([
      null, [{ provider: "fixture", sdk: "anthropic", base_url: null, discover: false, ignore_models: ["vendor/*", "!vendor/keep"], subscription: true }], 1, [["fixture settings saved", "info"]],
    ]);

    await settings();
    await type(field(view.host, "Base URL"), " http://new.test/v1 ");
    await submit(view.host);
    expect([dialogTitle(view.host), named(since, "update_provider").at(-1)]).toEqual([null, { provider: "fixture", base_url: "http://new.test/v1" }]);
    await view.unmount();
  });

  test("the card of a provider on Claude Code or agy shows whose bash it uses and changes it there, each its own", async () => {
    providers = [claude([login("work")], { shore_bash: false, discovery_enabled: true }), provider("agy", { sdk: "agy", no_auth: true, shore_bash: true }), provider("plain", { no_auth: true })];
    const toasts = await toastSpy();
    serve({ update_provider: () => HOLD });
    const view = await page();
    const since = app.socket().sent.length;
    const bash = (name: string) => {
      const found = card(view.host, name).querySelector<HTMLButtonElement>("[role=switch]");
      return found === null ? null : [found.getAttribute("aria-label"), found.getAttribute("aria-checked"), found.disabled];
    };
    expect(["claude_agent", "agy", "plain"].map(bash)).toEqual([["Use Shore's bash", "false", false], ["Use Shore's bash", "true", false], null]);
    expect(facts(card(view.host, "claude_agent")).at(-1)).toEqual(["Use Shore's bash", ""]);
    for (const [name, on] of [["claude_agent", true], ["agy", false]] as const) {
      await click(button(card(view.host, name), "Use Shore's bash"));
      expect(bash(name)).toEqual(["Use Shore's bash", String(!on), true]);
      expect(footer(card(view.host, name))).not.toContain("Fetching…");
      providers = providers.map((item) => (item as { name: string }).name === name ? { ...item as object, shore_bash: on } : item);
      await release("update_provider", changed({ provider: name }, `${name} saved`));
      expect(bash(name)).toEqual(["Use Shore's bash", String(on), false]);
    }
    expect(named(since, "update_provider")).toEqual([{ provider: "claude_agent", shore_bash: true }, { provider: "agy", shore_bash: false }]);
    expect(toasts()).toEqual([["claude_agent saved", "info"], ["agy saved", "info"]]);
    await click(button(card(view.host, "agy"), "Use Shore's bash"));
    await refuse("update_provider", "config.toml is read-only");
    expect([bash("agy"), toasts().at(-1)]).toEqual([["Use Shore's bash", "false", false], ["config.toml is read-only", "error"]]);
    await choose(card(view.host, "agy"), "agy", "Settings…");
    expect(form(view.host).map(([label]) => label)).not.toContain("Use Shore's bash");
    await view.unmount();
  });

  test("signing in a login opens Claude's page in a new tab, takes the code back, can start over after a failure, and lets go of a sign-in that is cancelled", async () => {
    providers = [claude([login("work")])];
    const toasts = await toastSpy();
    const opened: unknown[][] = [];
    replace(app.restores, globalThis, "open", (...args: unknown[]) => { opened.push(args); return null; });
    serve({
      start_sign_in: () => HOLD,
      finish_sign_in: () => HOLD,
      cancel_sign_in: (args) => ({ provider: "claude_agent", credential: args["credential"], message: "cancelled" }),
    });
    const flow = (credential: string, state: number) => ({ provider: "claude_agent", credential, url: `https://claude.test/sign-in?state=${String(state)}`, expires_at: RESETS, message: "Sign in on the page" });
    const view = await page();
    const agent = card(view.host, "claude_agent");
    const since = app.socket().sent.length;
    const inside = () => dialog(view.host) ?? view.host;
    const intro = "Opens Claude’s sign-in page in a new tab. Sign in to the desired account, then paste the returned code below. Use a private window if your browser automatically signs into another account.";
    const { formatTime } = await formats();
    const waits = `Code expires at ${formatTime(RESETS)}.`;
    const pasteIt = "Claude’s sign-in page opened in a new tab. If it did not open, open it manually. Paste the code shown after signing in below.";
    const buttons = () => [...inside().querySelectorAll(".form-actions button")].map((item) => item.textContent);

    await click(button(agent, "Add login"));
    expect([dialogTitle(view.host), form(view.host), texts(view.host), typed(view.host), submitButton(view.host)]).toEqual([
      "Add Claude login", [["Name (optional; defaults to account email)", ""]], [intro], [["work", "false"]], ["Open sign-in page", false, "button primary"],
    ]);
    await click(button(inside(), "Close"));
    expect([dialogTitle(view.host), named(since, "cancel_sign_in")]).toEqual([null, []]);

    await click(button(agent, "Add login"));
    await type(field(view.host, "Name"), "  team  ");
    expect((await submit(view.host)).defaultPrevented).toBe(true);
    expect([named(since, "start_sign_in"), submitButton(view.host)]).toEqual([[{ provider: "claude_agent", add: true, credential: "team" }], ["Working…", true, "button primary"]]);
    await refuse("start_sign_in", "claude.test is unreachable");
    expect([texts(view.host), submitButton(view.host)]).toEqual([[intro, "claude.test is unreachable"], ["Open sign-in page", false, "button primary"]]);
    await submit(view.host);
    expect([texts(view.host), submitButton(view.host)]).toEqual([[intro], ["Working…", true, "button primary"]]);
    await release("start_sign_in", flow("team", 1));
    expect([
      opened, dialogTitle(view.host), inside().querySelector(".form-text a")?.getAttribute("href"), form(view.host), texts(view.host), typed(view.host), submitButton(view.host), buttons(),
    ]).toEqual([
      [["https://claude.test/sign-in?state=1", "_blank", "noopener,noreferrer"]], "Add Claude login", "https://claude.test/sign-in?state=1", [["Code", ""]], [pasteIt, waits], [[null, "false"]],
      ["Finish", true, "button primary"], ["Cancel", "Finish"],
    ]);

    await type(field(view.host, "Code"), "  abc  ");
    expect(submitButton(view.host)).toEqual(["Finish", false, "button primary"]);
    expect((await submit(view.host)).defaultPrevented).toBe(true);
    expect([named(since, "finish_sign_in"), submitButton(view.host)]).toEqual([[{ provider: "claude_agent", credential: "team", code: "abc" }], ["Working…", true, "button primary"]]);
    await refuse("finish_sign_in", "That code expired");
    expect([texts(view.host).slice(1), submitButton(view.host), buttons()]).toEqual([[waits, "That code expired"], ["Finish", false, "button primary"], ["Cancel", "Start over", "Finish"]]);
    await submit(view.host);
    expect([texts(view.host).slice(1), buttons()]).toEqual([[waits], ["Cancel", "Working…"]]);
    await refuse("finish_sign_in", "That code expired");

    await click(button(inside(), "Start over"));
    expect([named(since, "cancel_sign_in"), named(since, "start_sign_in").length, texts(view.host), submitButton(view.host)]).toEqual([
      [{ provider: "claude_agent", credential: "team" }], 3, [intro], ["Working…", true, "button primary"],
    ]);
    await release("start_sign_in", flow("team", 2));
    expect([named(since, "start_sign_in").at(-1), opened.length, form(view.host), submitButton(view.host)]).toEqual([
      { provider: "claude_agent", add: true, credential: "team" }, 2, [["Code", ""]], ["Finish", true, "button primary"],
    ]);
    await type(field(view.host, "Code"), "xyz");
    await submit(view.host);
    const listed = lists();
    await release("finish_sign_in", saved("claude_agent", "team signed in"));
    expect([dialogTitle(view.host), named(since, "finish_sign_in").at(-1), lists() - listed, toasts()]).toEqual([null, { provider: "claude_agent", credential: "team", code: "xyz" }, 1, [["team signed in", "info"]]]);

    await click(button(agent, "Add login"));
    await submit(view.host);
    await release("start_sign_in", flow("someone@example.com", 3));
    await click(button(inside(), "Cancel"));
    expect([dialogTitle(view.host), named(since, "start_sign_in").at(-1), named(since, "cancel_sign_in").at(-1)]).toEqual([
      null, { provider: "claude_agent", add: true }, { provider: "claude_agent", credential: "someone@example.com" },
    ]);

    await choose(row(agent, "work"), "work", "Sign in again…");
    expect([dialogTitle(view.host), form(view.host), submitButton(view.host)]).toEqual(["Sign work in again", [], ["Open sign-in page", false, "button primary"]]);
    await submit(view.host);
    expect(named(since, "start_sign_in").at(-1)).toEqual({ provider: "claude_agent", credential: "work" });
    await view.unmount();
  });

  test("signing agy in opens Google's page in a new tab, asks for no name, and hands back the code or the address pasted", async () => {
    providers = [agy("agy", { standing: "signed_out" }), agy("google")];
    const toasts = await toastSpy();
    const opened: unknown[][] = [];
    replace(app.restores, globalThis, "open", (...args: unknown[]) => { opened.push(args); return null; });
    serve({ start_sign_in: () => HOLD, finish_sign_in: () => HOLD, cancel_sign_in: (args) => ({ provider: args["provider"], credential: "google", message: "cancelled" }) });
    const view = await page();
    const since = app.socket().sent.length;
    const inside = () => dialog(view.host) ?? view.host;
    const intro = "Opens Google’s sign-in page in a new tab. Sign in to the account agy should use, then paste the returned code or redirect URL below.";
    const { formatTime } = await formats();

    await click(button(row(card(view.host, "agy"), "google"), "Sign in"));
    expect([dialogTitle(view.host), form(view.host), texts(view.host), submitButton(view.host)]).toEqual(["Sign agy in to Google", [], [intro], ["Open sign-in page", false, "button primary"]]);
    await submit(view.host);
    expect(named(since, "start_sign_in")).toEqual([{ provider: "agy" }]);
    await release("start_sign_in", { provider: "agy", credential: "google", url: "https://accounts.google.test/auth?state=1", expires_at: RESETS, message: "Sign in on the page" });
    expect([opened, dialogTitle(view.host), inside().querySelector(".form-text a")?.getAttribute("href"), form(view.host), texts(view.host)]).toEqual([
      [["https://accounts.google.test/auth?state=1", "_blank", "noopener,noreferrer"]], "Sign agy in to Google", "https://accounts.google.test/auth?state=1", [["Code", ""]],
      [
        "Google’s sign-in page opened in a new tab. If it did not open, open it manually. Paste the code or redirect URL shown after signing in below.",
        `Code expires at ${formatTime(RESETS)}.`,
      ],
    ]);
    await type(field(view.host, "Code"), " https://antigravity.google/oauth-callback?code=4/abc ");
    await submit(view.host);
    await release("finish_sign_in", saved("agy", "Signed agy in to Google"));
    expect([dialogTitle(view.host), named(since, "finish_sign_in"), toasts()]).toEqual([
      null, [{ provider: "agy", credential: "google", code: "https://antigravity.google/oauth-callback?code=4/abc" }], [["Signed agy in to Google", "info"]],
    ]);

    await click(button(row(card(view.host, "google"), "google"), "Sign in again"));
    expect(dialogTitle(view.host)).toBe("Sign google in to Google");
    await submit(view.host);
    await release("start_sign_in", { provider: "google", credential: "google", url: "https://accounts.google.test/auth?state=2", expires_at: RESETS, message: "Sign in on the page" });
    await click(button(inside(), "Cancel"));
    expect([dialogTitle(view.host), named(since, "start_sign_in").at(-1), named(since, "cancel_sign_in")]).toEqual([null, { provider: "google" }, [{ provider: "google", credential: "google" }]]);
    await view.unmount();
  });
});

describe("several agy logins", () => {
  const logins = (credentials: unknown[], name = "agy") => provider(name, { sdk: "agy", no_auth: true, credential_kind: "none", selection: "manual", credentials });
  const ada = (extra: Record<string, unknown> = {}) => login("ada@example.com", { plan: null, in_use: true, ...extra });
  const bea = (extra: Record<string, unknown> = {}) => login("home", { plan: null, hint: "bea@example.com", ...extra });

  test("are listed with the one in use, which says how agy is, and the others offer to be used instead", async () => {
    const { formatTime } = await formats();
    providers = [
      logins([ada({ checked_at: CHECKED, windows: [window("Gemini Models weekly limit", 0.5)] }), bea(), login("cy", { plan: null, hint: null, standing: "signed_out" })]),
      logins([ada({ standing: "over_quota" }), bea({ standing: "not_checked", checking: true })], "spent"),
      logins([ada(), bea({ next: true }), login("cy", { plan: null })], "moving"),
      logins([login("cy", { plan: null, standing: "signed_out" }), login("di", { plan: null, standing: "signed_out" })], "out"),
      logins([ada({ standing: "not_checked" })], "single"),
    ];
    serve();
    const view = await page();
    const [agent, spent, moving, out, single] = ["agy", "spent", "moving", "out", "single"].map((name) => card(view.host, name)) as [Element, Element, Element, Element, Element];
    const cards = [agent, spent, moving, out, single];
    expect(sections(view.host).map(([title, , names]) => [title, names])).toEqual([["Needs attention", ["spent", "out"]], ["Ready", ["agy", "moving", "single"]]]);
    expect(cards.map((part) => head(part)[1])).toEqual(["Ready", "At limit", "Ready", "Not signed in", "Unchecked"]);
    expect(cards.map(listName)).toEqual(["agy logins", "spent logins", "moving logins", "out logins", "single logins"]);
    expect(cards.map((part) => facts(part).filter(([label]) => label !== "Models"))).toEqual([
      [["Selection", "Manual (stays on the chosen login)"]], [["Selection", "Manual (stays on the chosen login)"]],
      [["Selection", "Switches to home when replies in progress have finished"]], [["Selection", "Manual (stays on the chosen login)"]], [],
    ]);
    expect(cards.map((part) => footer(part)[0])).toEqual(["Add login", "Add login", "Add login", "Add login", "Add login"]);
    expect([row(agent, "ada@example.com"), row(agent, "home"), row(agent, "cy")].map(shown)).toEqual([
      [["In use"], ["agy Google sign-in", "Gemini Models weekly limit 50%", `Checked ${formatTime(CHECKED)}`], "Valid", "ok", ["Check", "Actions for ada@example.com"], false],
      [[], ["agy Google sign-in · bea@example.com", ""], "Valid", "ok", ["Check", "Use home", "Actions for home"], false],
      [[], ["agy Google sign-in", ""], "Signed out", "warn", ["Check", "Sign in", "Actions for cy"], false],
    ]);
    expect(pill(row(spent, "home"))).toEqual(["Checking…", "off"]);
    expect([row(moving, "ada@example.com"), row(moving, "home"), row(moving, "cy")].map((part) => [shown(part)[0], shown(part)[4]])).toEqual([
      [["In use"], ["Check", "Keep using ada@example.com", "Actions for ada@example.com"]], [["Next"], ["Check", "Actions for home"]], [[], ["Check", "Use cy", "Actions for cy"]],
    ]);
    const rest: MenuEntry[] = [["Rename…", null, false, false], "—", ["Remove…", null, false, true]];
    expect([await menu(row(agent, "home"), "home"), await menu(row(agent, "cy"), "cy")]).toEqual([[["Sign in again…", null, false, false], ...rest], rest]);
    await view.unmount();
  });

  test("are switched, kept, renamed and removed", async () => {
    providers = [logins([ada(), bea()]), logins([ada(), bea({ next: true })], "moving")];
    const toasts = await toastSpy();
    serve({ select_credential: (args) => changed(args, `now ${String(args["credential"])}`), update_credential: (args) => changed(args, "renamed"), remove_credential: (args) => changed(args, "removed") });
    const view = await page();
    const agent = card(view.host, "agy");
    const since = app.socket().sent.length;
    const use = button(row(agent, "home"), "Use home");
    const keep = button(row(card(view.host, "moving"), "ada@example.com"), "Keep using ada@example.com");
    expect([use.textContent, keep.textContent]).toEqual(["Use", "Keep"]);
    await click(use);
    await settle();
    await click(keep);
    await settle();
    expect([named(since, "select_credential"), toasts(), lists() > 1]).toEqual([
      [{ provider: "agy", credential: "home" }, { provider: "moving", credential: "ada@example.com" }], [["now home", "info"], ["now ada@example.com", "info"]], true,
    ]);

    await choose(row(agent, "home"), "home", "Rename…");
    expect([dialogTitle(view.host), texts(view.host)]).toEqual(["Rename home", []]);
    await type(field(view.host, "New name"), " attic ");
    await submit(view.host);
    expect(named(since, "update_credential")).toEqual([{ provider: "agy", credential: "home", rename: "attic" }]);

    await choose(row(agent, "home"), "home", "Remove…");
    expect([dialogTitle(view.host), texts(view.host), submitButton(view.host)[0]]).toEqual([
      "Remove home?", ["Removes this login from agy and deletes its saved sign-in. The Google account is not affected, and threads keep their conversations."], "Remove login",
    ]);
    await submit(view.host);
    expect(named(since, "remove_credential")).toEqual([{ provider: "agy", credential: "home" }]);
    await view.unmount();
  });

  test("are added under a name or their address, and signed in again", async () => {
    providers = [logins([ada(), bea({ standing: "signed_out" })])];
    serve({ start_sign_in: () => HOLD });
    const view = await page();
    const agent = card(view.host, "agy");
    const since = app.socket().sent.length;
    const intro = "Opens Google’s sign-in page in a new tab. Sign in to the account agy should use, then paste the returned code or redirect URL below.";
    await click(button(agent, "Add login"));
    expect([dialogTitle(view.host), form(view.host), texts(view.host)]).toEqual(["Add Google login", [["Name (optional; defaults to account email)", ""]], [intro]]);
    await type(field(view.host, "Name"), " attic ");
    await submit(view.host);
    await refuse("start_sign_in", "agy did not start");
    await click(button(dialog(view.host) ?? view.host, "Cancel"));
    await click(button(row(agent, "home"), "Sign in"));
    expect([dialogTitle(view.host), form(view.host), texts(view.host)]).toEqual(["Sign home in again", [], [intro]]);
    await click(button(dialog(view.host) ?? view.host, "Cancel"));
    await choose(row(agent, "ada@example.com"), "ada@example.com", "Sign in again…");
    expect(dialogTitle(view.host)).toBe("Sign ada@example.com in again");
    await submit(view.host);
    expect(named(since, "start_sign_in")).toEqual([{ provider: "agy", add: true, credential: "attic" }, { provider: "agy", credential: "ada@example.com" }]);
    await refuse("start_sign_in", "agy did not start");
    await view.unmount();
  });

  test("are asked about again two seconds later while one is being checked or switched to, and not once the page is left", async () => {
    const soon = new Map<number, () => void>();
    const [start, stop] = [globalThis.setTimeout, globalThis.clearTimeout];
    replace(app.restores, globalThis, "setTimeout", (work: () => void, ms?: number) => {
      if (ms !== 2000) return start(work, ms);
      const timer = -1 - soon.size;
      soon.set(timer, work);
      return timer;
    });
    replace(app.restores, globalThis, "clearTimeout", (timer: number) => { if (!soon.delete(timer)) stop(timer); });
    serve();
    const asks = async (credentials: unknown[]) => {
      providers = [provider("fixture", { credentials: [key("main")] }), logins(credentials)];
      const view = await page();
      const asked = [soon.size];
      for (const settled of [credentials, [ada(), bea()]]) {
        providers = [logins(settled)];
        const before = lists();
        const due = [...soon.values()];
        soon.clear();
        await acting(() => { for (const work of due) work(); });
        await settle();
        asked.push(lists() - before, soon.size);
      }
      await view.unmount();
      return asked;
    };
    expect([await asks([ada(), bea()]), await asks([ada(), bea({ checking: true })]), await asks([ada(), bea({ next: true })])]).toEqual([
      [0, 0, 0, 0, 0], [1, 1, 1, 1, 0], [1, 1, 1, 1, 0],
    ]);
    providers = [logins([ada(), bea({ checking: true })])];
    const left = await page();
    expect(soon.size).toBe(1);
    await left.unmount();
    expect(soon.size).toBe(0);
  });
});
