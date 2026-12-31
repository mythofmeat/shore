import { expect, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const SINCE = "2026-12-03T14:02:00.000Z";

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", ...over };
}

test("while Shore is paused a banner says so and since when, and its Resume asks the daemon to start again", async () => {
  app.answer((request) => request["name"] === "halt" ? { halted: false } : undefined);
  const { HaltBanner, haltedText } = await import("../../src/browser/app/banner.tsx");
  const view = await mount(<HaltBanner state={await chrome({ halt: { halted: true, since: SINCE } })} />);
  const banner = () => view.host.querySelector(".banner.halted");
  expect(banner()?.getAttribute("role")).toBe("alert");
  expect(banner()?.textContent?.startsWith(haltedText(SINCE))).toBe(true);
  expect(haltedText(SINCE)).toStartWith("Shore is paused since ");
  expect(haltedText(undefined)).toBe("Shore is paused. Model calls and reminders won’t run until you resume.");

  const asked = app.socket().sent.length;
  await acting(() => { view.host.querySelector<HTMLButtonElement>(".banner.halted button")?.click(); });
  await settle();
  expect(app.sent(asked).filter((request) => request["name"] === "halt").map((request) => request["args"])).toEqual([{ on: false }]);
  expect(app.state().workspace.getSnapshot().halt).toEqual({ halted: false });

  await view.update(<HaltBanner state={await chrome({ halt: { halted: true, since: SINCE }, status: "reconnecting" })} />);
  expect(view.host.querySelector<HTMLButtonElement>(".banner.halted button")?.disabled).toBe(true);
  for (const halt of [null, { halted: false }]) {
    await view.update(<HaltBanner state={await chrome({ halt })} />);
    expect(banner() === null).toBe(true);
  }
});

test("Resume waits for the daemon's answer before it can be pressed again, and a refusal is reported", async () => {
  let answer: () => unknown = () => HOLD;
  app.answer((request) => request["name"] === "halt" ? answer() : undefined);
  const { HaltBanner } = await import("../../src/browser/app/banner.tsx");
  const view = await mount(<HaltBanner state={await chrome({ halt: { halted: true, since: SINCE } })} />);
  const resume = () => view.host.querySelector<HTMLButtonElement>(".banner.halted button");
  expect(resume()?.disabled).toBe(false);
  await acting(() => { resume()?.click(); });
  await settle();
  expect(resume()?.disabled).toBe(true);

  answer = () => { throw new Error("the daemon couldn't resume"); };
  app.socket().endUnfinished();
  await settle();
  expect(resume()?.disabled).toBe(false);
  await acting(() => { resume()?.click(); });
  await settle();
  expect(app.state().workspace.getSnapshot().error).toBe("the daemon couldn't resume");
  expect(resume()?.disabled).toBe(false);
  await acting(() => { app.state().workspace.dismissError(); });
});

test("while Shore is paused the message box can still be typed in, but its Send is off and says why", async () => {
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const { until } = await import("../support/until.ts");
  const view = await mount(<Composer state={await chrome({ halt: { halted: true, since: SINCE } })} character="ada" mobile={false} />);
  await until(() => view.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']")?.disabled === false, "the draft loading");
  const box = view.host.querySelector<HTMLTextAreaElement>("textarea");
  expect(box?.disabled).toBe(false);
  await type(box, "Hello");
  const send = () => view.host.querySelector<HTMLButtonElement>("button.send");
  expect([box?.value, send()?.disabled, send()?.title]).toEqual(["Hello", true, "Shore is paused"]);
  await view.update(<Composer state={await chrome({ halt: { halted: false } })} character="ada" mobile={false} />);
  expect([send()?.disabled, send()?.title]).toEqual([false, "Send"]);
  await type(box, "");
  await settle();
});
