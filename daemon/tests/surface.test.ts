import { expect, test } from "bun:test";

import { parseConfigPath } from "../src/config/surface.ts";

test("a key is one dotted TOML key, and one that slips in another assignment is refused", () => {
  const path = (key: string): string[] | string => {
    try {
      return parseConfigPath(key);
    } catch (error) {
      return String(error);
    }
  };
  expect(["tools.bash.timeout", 'chat."anthropic:claude-x".temperature', "a.x = 0\na.y", "a = 1\n#"].map(path)).toEqual([
    ["tools", "bash", "timeout"], ["chat", "anthropic:claude-x", "temperature"], "Error: expected one TOML key path", "Error: expected one TOML key path",
  ]);
});
