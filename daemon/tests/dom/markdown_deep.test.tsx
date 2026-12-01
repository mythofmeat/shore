import { expect, test } from "bun:test";

import { mount, useDom } from "./dom.ts";

useDom();

test("a message nested too deeply to draw is shown as its plain text instead", async () => {
  const { Markdown } = await import("../../src/browser/markdown.tsx");
  const text = `${">".repeat(30_000)} deep`;
  const view = await mount(<Markdown text={text} />);
  const shown = view.host.querySelector(".prose");
  expect([shown?.children.length, shown?.querySelector(":scope > p")?.textContent === text, view.host.querySelector("blockquote") === null]).toEqual([1, true, true]);
});
