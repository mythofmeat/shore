import { describe, expect, test } from "bun:test";

import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const entry = (name: string, owner: string, extra: Record<string, unknown> = {}) => ({
  name, place: `Where ${name} goes.`, group: "Messages", owner, required: false, wording: `${name} wording`, shipped: `${name} wording`, file: null, error: null, values: [], changed: false, previous: null, ...extra,
});

const TEXTS = [
  entry("time", "yours", { wording: "[now: {{now}}]", shipped: "[{{now}}]", file: "/config/texts/time.md", values: [{ name: "now", about: "the time" }] }),
  entry("status", "off", { wording: null }),
  entry("opened_by_you", "shore", { required: true }),
  entry("label", "yours", { required: true, wording: null, shipped: "Label this.", file: "/config/gone.md", error: "text \"label\" could not be read at /config/gone.md" }),
  entry("cli_identity", "cli"),
];

async function page(character: string | null, answer: (args: unknown) => unknown = () => ({ texts: TEXTS })) {
  app.answer((request) => request["name"] === "texts" ? answer(request["args"]) : undefined);
  const { TextsPage } = await import("../../src/browser/settings/Texts.tsx");
  const view = await mount(<TextsPage state={{ ...app.state().workspace.getSnapshot(), character }} />);
  await settle();
  return view;
}

function rows(root: ParentNode): [summary: string, facts: [string, string][]][] {
  return [...root.querySelectorAll("details")].map((details) => [
    details.querySelector("summary")?.textContent ?? "",
    [...details.querySelectorAll(".kv-row")].map((row) => [row.querySelector("dt")?.textContent ?? "", row.querySelector("dd")?.textContent ?? ""]),
  ]);
}

describe("the texts page", () => {
  test("lists every text with whose wording is in use, where it goes, the values it is given, and Shore's wording beside one that differs", async () => {
    const before = app.socket().sent.length;
    const view = await page("ada");
    expect(view.host.querySelector(".settings-description")?.textContent).toBe("Model-facing templates Shore uses for ada. Override any template under [texts] in config.toml by pointing it at a file, or set it to false to disable it.");
    expect(app.sent(before).filter((request) => request["name"] === "texts").map((request) => request["args"])).toEqual([{}]);
    expect(rows(view.host)).toEqual([
      ["time · Custom", [["Where", "Where time goes."], ["File", "/config/texts/time.md"], ["{{now}}", "the time"], ["Active", "[now: {{now}}]"], ["Default", "[{{now}}]"]]],
      ["status · Disabled", [["Where", "Where status goes."], ["Active", "(none)"], ["Default", "status wording"]]],
      ["opened_by_you · Default", [["Where", "Where opened_by_you goes. Cannot be disabled."], ["Active", "opened_by_you wording"]]],
      ["label · Custom", [["Where", "Where label goes. Cannot be disabled."], ["File", "/config/gone.md"], ["Error", "text \"label\" could not be read at /config/gone.md"], ["Active", "(none)"], ["Default", "Label this."]]],
      ["cli_identity · Claude CLI", [["Where", "Where cli_identity goes."], ["Active", "cli_identity wording"]]],
    ]);
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("text \"label\" could not be read at /config/gone.md");
  });

  test("without a character it speaks of a character's model, and a list that can't be read says why", async () => {
    const none = await page(null);
    expect(none.host.querySelector(".settings-description")?.textContent).toStartWith("Model-facing templates Shore uses for a character.");
    const failed = await page("ada", () => { throw new Error("the list could not be made"); });
    expect(failed.host.querySelector(".form-error")?.textContent).toContain("the list could not be made");
    expect(rows(failed.host)).toEqual([]);
  });

  test("a text an update reworded or added is listed first and marked, with Shore's wording before, until the user marks them seen", async () => {
    const changed = [
      entry("time", "yours"),
      entry("wake", "shore", { changed: true, previous: "Wake up.", wording: "Wake, please.", shipped: "Wake, please." }),
      entry("wake_turn", "shore", { changed: true }),
    ];
    const sections = (root: ParentNode) => [...root.querySelectorAll("section")].map((section) => [section.querySelector("h2")?.textContent, [...section.querySelectorAll("summary")].map((summary) => summary.textContent)]);
    let marked = false;
    const view = await page("ada", () => ({ texts: marked ? changed.map((text) => ({ ...text, changed: false, previous: null })) : changed }));
    app.answer((request) => {
      if (request["name"] === "texts_seen") { marked = true; return { texts: [] }; }
      return request["name"] === "texts" ? { texts: marked ? changed.map((text) => ({ ...text, changed: false, previous: null })) : changed } : undefined;
    });
    expect(sections(view.host)).toEqual([
      ["Updated templates", ["wake · Default · changed in an update", "wake_turn · Default · new in an update"]],
      ["Messages", ["time · Custom"]],
    ]);
    expect(rows(view.host)[0]?.[1]).toEqual([["Where", "Where wake goes."], ["Active", "Wake, please."], ["Previous default", "Wake up."]]);
    expect(view.host.querySelector("section .settings-description")?.textContent).toBe("2 default templates have changed since you last marked updates seen.");
    const before = app.socket().sent.length;
    await click(button(view.host, "Mark as seen"));
    await settle();
    expect(app.sent(before).map((request) => request["name"])).toEqual(["texts_seen", "texts"]);
    expect(sections(view.host)).toEqual([["Messages", ["time · Custom", "wake · Default", "wake_turn · Default"]]]);
    expect([...view.host.querySelectorAll("button")].map((item) => item.textContent)).not.toContain("Mark as seen");
  });

  test("one changed text is counted as one", async () => {
    const view = await page("ada", () => ({ texts: [entry("wake", "shore", { changed: true, previous: "Wake up." })] }));
    expect(view.host.textContent).toContain("1 default template has changed since you last marked updates seen.");
  });

  test("texts are grouped by where they are used, and a search finds them by name, place, group or words", async () => {
    const texts = [
      entry("time", "shore", { group: "Messages" }), entry("status", "shore", { group: "Messages", place: "At the start of a message, with the user's statuses." }),
      entry("wake_opener", "shore", { group: "Wakes", wording: "You woke up." }), entry("guide_wakes", "yours", { group: "The guide", shipped: "How wakes work." }),
      entry("cli_identity", "cli", { group: "Written by the Claude CLI" }),
    ];
    const view = await page("ada", () => ({ texts }));
    const sections = () => [...view.host.querySelectorAll("section")].map((section) => [section.querySelector("h2")?.textContent, section.querySelector(".settings-description")?.textContent, [...section.querySelectorAll("summary .mono")].map((name) => name.textContent)]);
    expect(sections()).toEqual([
      ["Messages", "2 texts", ["time", "status"]], ["Wakes", "1 text", ["wake_opener"]], ["The guide", "1 text", ["guide_wakes"]], ["Written by the Claude CLI", "1 text", ["cli_identity"]],
    ]);
    const search = view.host.querySelector<HTMLInputElement>("input[aria-label='Filter templates']");
    const find = async (words: string) => { await type(search, words); return sections().map(([title, , names]) => [title, names]); };
    expect(await find("  WAKE ")).toEqual([["Wakes", ["wake_opener"]], ["The guide", ["guide_wakes"]]]);
    expect(await find("statuses")).toEqual([["Messages", ["status"]]]);
    expect(await find("woke up")).toEqual([["Wakes", ["wake_opener"]]]);
    expect(await find("how wakes work")).toEqual([["The guide", ["guide_wakes"]]]);
    expect(await find("claude cli")).toEqual([["Written by the Claude CLI", ["cli_identity"]]]);
    expect(await find("nothing like this")).toEqual([]);
    expect(view.host.querySelector(".settings-empty")?.textContent).toBe("No texts match.");
    const empty = await page("ada", () => ({ texts: [] }));
    expect(empty.host.querySelector(".settings-empty")?.textContent).toBe("No texts.");
  });
});
