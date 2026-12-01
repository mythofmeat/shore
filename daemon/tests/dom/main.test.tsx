import { expect, test } from "bun:test";

import { useApp } from "./app.ts";

useApp();

test("the page refuses to start without the element the app is drawn into", async () => {
  expect(document.getElementById("root")).toBeNull();
  const failure = await import("../../src/browser/main.tsx").then(() => undefined, (error: unknown) => error);
  expect(failure instanceof Error ? failure.message : failure).toBe("Missing Shore application root");
});
