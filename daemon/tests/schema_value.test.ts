import { describe, expect, test } from "bun:test";

import { configSchema, findSchemaEntry, type SchemaEntry } from "../src/config/schema.ts";
import { schemaValueLiteral } from "../src/config/schema_value.ts";

const entries = configSchema({ instancesAt: () => [] });
const entry = (key: string): SchemaEntry => {
  const found = findSchemaEntry(entries, key);
  if (found === undefined) throw new Error(`no setting ${key}`);
  return found;
};

const literal = (key: string, raw: string): string => {
  try {
    return schemaValueLiteral(entry(key), raw);
  } catch (error) {
    return String(error);
  }
};

describe("a value set as text", () => {
  test("for a yes-or-no setting is true or false in any of the usual words, and anything else is refused", () => {
    expect([" Yes ", "off", "1", "maybe"].map((raw) => literal("compaction.label_segments", raw))).toEqual([
      "true", "false", "true", 'SchemaValueError: expected true or false, got "maybe"',
    ]);
  });

  test("for a number keeps its point, gains one when whole, and must be finite", () => {
    const key = 'chat."anthropic:claude-x".temperature';
    expect([" 0.5 ", "2", "", "warm", "Infinity"].map((raw) => literal(key, raw))).toEqual([
      "0.5", "2.0", 'SchemaValueError: expected a number, got ""', 'SchemaValueError: expected a number, got "warm"', 'SchemaValueError: expected a number, got "Infinity"',
    ]);
  });

  test("for a duration is written in its largest whole unit, and one that won't parse says what durations look like", () => {
    expect([" 90s ", "soon"].map((raw) => literal("chat.retry_backoff", raw))).toEqual([
      '"90s"', "SchemaValueError: invalid duration suffix: soon — durations look like `30s`, `5m`, `1h`, `7d`",
    ]);
  });

  test("for a choice is one of the choices", () => {
    expect([" never ", "sometimes"].map((raw) => literal("chat.user_timestamps", raw))).toEqual([
      '"never"', 'SchemaValueError: "sometimes" is not one of: auto, always, never',
    ]);
  });

  test("for a list is a TOML list or words between commas, and a TOML list that holds tables or lists, or is quoted but broken, is refused", () => {
    expect(["", "[]", '["a,b", "c"]', "[1, true]", "[a, b]", "[a, b", "a, b]", " 'a' , \"b\" ", '[["a"]]', "[{ a = 1 }]", '["a', "['a"].map((raw) => literal("tools.enabled", raw))).toEqual([
      "[]", "[]", '["a,b", "c"]', '["1", "true"]', '["a", "b"]', '["[a", "b"]', '["a", "b]"]', '["a", "b"]',
      "SchemaValueError: expected a list of scalar values", "SchemaValueError: expected a list of scalar values",
      "SchemaValueError: expected a valid quoted list", "SchemaValueError: expected a valid quoted list",
    ]);
    expect(literal("plan_limits.five_hour.warn_fractions", "[0.5, 1]")).toBe("[0.5, 1.0]");
  });

  test("for a table, or a list of tables, is refused, and so is a setting of a kind text can't give", () => {
    expect([literal("chat", "x"), literal("providers.x.keys", "x")]).toEqual([
      "SchemaValueError: `chat` is a table; set its individual fields instead",
      "SchemaValueError: `providers.x.keys` is a list of table; set its individual fields instead",
    ]);
    expect(() => schemaValueLiteral({ ...entry("compaction.label_segments"), kind: "unknown", type: "value" }, "x")).toThrow("`compaction.label_segments` is a value and cannot be set as text");
  });
});
