import { expect, test } from "bun:test";
import type { Root } from "react-dom/client";

import { useApp } from "./app.ts";
import { acting } from "./dom.ts";

useApp();

test("the app refuses to start without the page's root element, and otherwise draws its shell there until it is let go", async () => {
  const { startApp } = await import("../../src/browser/app/start.tsx");
  expect(() => startApp()).toThrow("Missing Shore application root");
  const element = document.createElement("div");
  element.id = "root";
  document.body.append(element);
  let root: Root | undefined;
  await acting(() => { root = startApp(); });
  await acting(() => Bun.sleep(5));
  const drawn = element.querySelector("aside.sidebar")?.getAttribute("aria-label");
  await acting(() => { root?.unmount(); });
  expect([drawn, element.childElementCount]).toEqual(["Characters and threads", 0]);
});
