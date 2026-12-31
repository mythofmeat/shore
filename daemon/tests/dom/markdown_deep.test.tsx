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

test("copying a code block in a message leaves out the numbers before its lines", async () => {
  const { Markdown } = await import("../../src/browser/markdown.tsx");
  const written: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { await Promise.resolve(); written.push(text); } } });
  try {
    const view = await mount(<Markdown text={"```js\nlet x = 1;\nlet y = 2;\n```"} />);
    await click(view.host.querySelector("button.code-copy"));
    expect(written).toEqual(["let x = 1;\nlet y = 2;"]);
  } finally {
    if (clipboard === undefined) Reflect.deleteProperty(navigator, "clipboard"); else Object.defineProperty(navigator, "clipboard", clipboard);
  }
});

test("the copy button of a code block says so for a second and a half after the last copy, also without a clipboard, and says why when it can't copy", async () => {
  const { CopyCode } = await import("../../src/browser/markdown.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const drawn = (name: "check" | "copy") => renderToStaticMarkup(<Icon name={name} size={13} />);
  const written: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copying = (value: unknown) => { Object.defineProperty(navigator, "clipboard", { configurable: true, value }); };
  const byHand = (works: boolean) => { Object.defineProperty(document, "execCommand", { configurable: true, value: () => { if (works) written.push(document.querySelector("textarea")?.value ?? ""); return works; } }); };
  const view = await mount(<CopyCode code="let x" />);
  const button = () => view.host.querySelector("button");
  const shown = () => [button()?.getAttribute("aria-label"), button()?.querySelector("span")?.textContent, button()?.querySelector("svg")?.outerHTML];
  const plain = ["Copy code", "Copy", drawn("copy")];
  const copied = ["Copied code", "Copied", drawn("check")];
  try {
    expect([shown(), button()?.className, button()?.type]).toEqual([plain, "code-copy", "button"]);
    copying(undefined);
    byHand(false);
    await click(button());
    copying({ writeText: () => Promise.reject(new Error("not allowed")) });
    await click(button());
    expect(shown()).toEqual(plain);
    expect(toasts.getSnapshot().map(({ text, tone }) => [text, tone])).toEqual([["Copy is unavailable in this browser. Select the message text to copy it.", "error"], ["not allowed", "error"]]);
    copying(undefined);
    byHand(true);
    jest.useFakeTimers();
    await click(button());
    expect([shown(), written.splice(0)]).toEqual([copied, ["let x"]]);
    await acting(() => { jest.advanceTimersByTime(1500); });
    copying({ writeText: async (text: string) => { await Promise.resolve(); written.push(text); } });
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
    Reflect.deleteProperty(document, "execCommand");
    for (const { id } of toasts.getSnapshot()) toasts.dismiss(id);
  }
});
