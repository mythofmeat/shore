import { afterEach, expect, spyOn, test } from "bun:test";

import { blockStorage, useDom } from "./dom.ts";

useDom();

const restores: (() => void)[] = [];
async function boot(tag: string): Promise<void> {
  await import(`../../src/browser/theme_boot.ts?${tag}`);
}

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-font-size");
  document.documentElement.removeAttribute("data-message-font");
});

test("the page starts in the stored theme and text size", async () => {
  const { THEME_STORAGE_KEY } = await import("../../src/browser/theme.ts");
  const { FONT_SIZE_STORAGE_KEY } = await import("../../src/browser/font_size.ts");
  localStorage.setItem(THEME_STORAGE_KEY, "fog");
  localStorage.setItem(FONT_SIZE_STORAGE_KEY, "large");
  await boot("stored");
  expect([document.documentElement.dataset["theme"], document.documentElement.dataset["fontSize"]]).toEqual(["fog", "large"]);
});

test("the page starts in the defaults when storage is blocked", async () => {
  const { DEFAULT_THEME } = await import("../../src/browser/theme.ts");
  const { DEFAULT_FONT_SIZE } = await import("../../src/browser/font_size.ts");
  restores.push(blockStorage());
  await boot("blocked");
  expect([document.documentElement.dataset["theme"], document.documentElement.dataset["fontSize"]]).toEqual([DEFAULT_THEME, DEFAULT_FONT_SIZE]);
});

test("the page starts in the stored message font", async () => {
  await boot("serif");
  expect(document.documentElement.dataset["messageFont"]).toBeUndefined();
  localStorage.setItem("shore.message-font", "sans");
  await boot("sans");
  expect(document.documentElement.dataset["messageFont"]).toBe("sans");
});

test("the page moves on to v4 before it draws, once v4 was chosen", async () => {
  const replace = spyOn(location, "replace").mockImplementation(() => {});
  restores.push(() => { replace.mockRestore(); });
  await boot("in-v3");
  expect(replace.mock.calls).toEqual([]);
  localStorage.setItem("shore.interface", "v4");
  await boot("to-v4");
  expect(replace.mock.calls).toEqual([["/v4/"]]);
});

test("an address that asks for v3 turns v4 off", async () => {
  const replace = spyOn(location, "replace").mockImplementation(() => {});
  const place = location.href;
  restores.push(() => { replace.mockRestore(); }, () => { history.replaceState(null, "", place); });
  localStorage.setItem("shore.interface", "v4");
  history.replaceState(null, "", "/?other");
  await boot("another-question");
  expect([replace.mock.calls.length, localStorage.getItem("shore.interface")]).toEqual([1, "v4"]);
  history.replaceState(null, "", "/?v3");
  await boot("asks-for-v3");
  expect([replace.mock.calls.length, localStorage.getItem("shore.interface")]).toEqual([1, "v3"]);
});
