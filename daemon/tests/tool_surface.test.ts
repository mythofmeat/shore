import { expect, test } from "bun:test";

import { toolSurfaceFingerprint } from "../src/ledger/tool_surface.ts";

test("a tool list's fingerprint is the first sixteen hex digits of the SHA-256 of its JSON, so calls recorded across restarts compare", () => {
  expect(toolSurfaceFingerprint([])).toBe("4f53cda18c2baa0c");
  expect(toolSurfaceFingerprint([{ name: "read" }])).toBe("ed946e00d82719d1");
  expect(toolSurfaceFingerprint(undefined)).toBeUndefined();
});
