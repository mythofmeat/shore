import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CLAUDE_CODE_PIN } from "../src/llm/providers/claude_code.ts";
import { claudeCodePin, pinFromLock } from "../src/llm/providers/claude_code_pin.ts";
import { testTmp } from "./support/tmp.ts";

const LOCK = `{
  "lockfileVersion": 1,
  "packages": {
    "@anthropic-ai/claude-agent-sdk": ["@anthropic-ai/claude-agent-sdk@0.3.7", "", { "optionalDependencies": {} }, "sha512-sdk"],
    "@anthropic-ai/claude-agent-sdk-linux-x64": ["@anthropic-ai/claude-agent-sdk-linux-x64@0.3.7", "", { "os": "linux" }, "sha512-linux"],
    "@anthropic-ai/claude-agent-sdk-darwin-arm64": ["@anthropic-ai/claude-agent-sdk-darwin-arm64@0.3.7", "", { "os": "darwin" }, "sha512-darwin"],
    "@anthropic-ai/claude-agent-sdk-win32-x64": ["@anthropic-ai/claude-agent-sdk-win32-x64@0.3.6", "", { "os": "win32" }, "sha512-stale"],
    "zod": ["zod@0.3.7", "", {}, "sha512-zod"],
  },
}
`;

test("the pin is the Agent SDK's version in bun.lock and the checksum of each of its platform packages at that version", () => {
  expect(pinFromLock(LOCK)).toEqual({ version: "0.3.7", integrity: { "linux-x64": "sha512-linux", "darwin-arm64": "sha512-darwin" } });
});

test("a bun.lock without the Agent SDK has no pin", () => {
  expect(() => pinFromLock(`{ "packages": { "zod": ["zod@3.0.0", "", {}, "sha512-zod"] } }`)).toThrow(new Error("bun.lock has no @anthropic-ai/claude-agent-sdk"));
});

test("the daemon pins the Claude Code that its own bun.lock and node_modules have", async () => {
  const daemon = join(import.meta.dir, "..");
  const sdk = JSON.parse(await readFile(join(daemon, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"), "utf8")) as { version: string; optionalDependencies: Record<string, string> };
  const pin = claudeCodePin();
  expect(pin.version).toBe(sdk.version);
  expect(Object.keys(pin.integrity).sort()).toEqual(Object.keys(sdk.optionalDependencies).map((name) => name.slice("@anthropic-ai/claude-agent-sdk-".length)).sort());
  expect(CLAUDE_CODE_PIN).toEqual(pin);

  const folder = testTmp("claude-code-pin");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "bun.lock"), LOCK);
  expect(claudeCodePin(join(folder, "bun.lock")).version).toBe("0.3.7");
});
