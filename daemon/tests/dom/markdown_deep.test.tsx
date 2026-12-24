import { expect, jest, test } from "bun:test";

import { acting, click, mount, useDom } from "./dom.ts";

useDom();

test("a message nested too deeply to draw is shown as its plain text instead", async () => {
  const { Markdown } = await import("../../src/browser/markdown.tsx");
  const text = `${">".repeat(30_000)} deep`;
  const view = await mount(<Markdown text={text} />);
  const shown = view.host.querySelector(".prose");
  expect([shown?.children.length, shown?.querySelector(":scope > p")?.textContent === text, view.host.querySelector("blockquote") === null]).toEqual([1, true, true]);
});

test("the copy button of a code block says so for a second and a half after the last copy, and says nothing when there is no copying", async () => {
  const { CopyCode } = await import("../../src/browser/markdown.tsx");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const drawn = (name: "check" | "copy") => renderToStaticMarkup(<Icon name={name} size={13} />);
  const written: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copying = (value: unknown) => { Object.defineProperty(navigator, "clipboard", { configurable: true, value }); };
  const view = await mount(<CopyCode code="let x" />);
  const button = () => view.host.querySelector("button");
  const shown = () => [button()?.getAttribute("aria-label"), button()?.querySelector("span")?.textContent, button()?.querySelector("svg")?.outerHTML];
  const plain = ["Copy code", "Copy", drawn("copy")];
  const copied = ["Copied code", "Copied", drawn("check")];
  try {
    expect([shown(), button()?.className, button()?.type]).toEqual([plain, "code-copy", "button"]);
    copying(undefined);
    await click(button());
    copying({ writeText: () => Promise.reject(new Error("not allowed")) });
    await click(button());
    expect(shown()).toEqual(plain);
    copying({ writeText: async (text: string) => { await Promise.resolve(); written.push(text); } });
    jest.useFakeTimers();
    await click(button());
    expect([shown(), written]).toEqual([copied, ["let x"]]);
    await acting(() => { jest.advanceTimersByTime(1000); });
    await click(button());
    await acting(() => { jest.advanceTimersByTime(1499); });
    expect(shown()).toEqual(copied);
    await acting(() => { jest.advanceTimersByTime(1); });
    expect([shown(), written]).toEqual([plain, ["let x", "let x"]]);
  } finally {
    jest.useRealTimers();
    if (clipboard === undefined) Reflect.deleteProperty(navigator, "clipboard"); else Object.defineProperty(navigator, "clipboard", clipboard);
  }
});
