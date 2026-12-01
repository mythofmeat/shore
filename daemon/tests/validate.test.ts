import { describe, expect, test } from "bun:test";

import { Texts } from "../src/texts/texts.ts";
import { compileToolSchema, InvalidToolSchema, schemasFrom, schemaViolation } from "../src/tools/validate.ts";

const texts = new Texts();

function refusal(run: () => unknown): { name: string; message: string } {
  try {
    run();
  } catch (error) {
    return { name: (error as Error).name, message: (error as Error).message };
  }
  return { name: "", message: "nothing was thrown" };
}

describe("a tool's schema", () => {
  test("is refused when it isn't a JSON object, saying which tool's it was", () => {
    for (const schema of ["nope", [], null]) {
      expect(refusal(() => compileToolSchema("lamp", schema))).toEqual({ name: "InvalidToolSchema", message: "invalid JSON Schema for tool 'lamp': the schema must be a JSON object" });
    }
    expect(new InvalidToolSchema("lamp", "why")).toBeInstanceOf(Error);
  });

  test("is refused when it can't be compiled, or uses a keyword JSON Schema doesn't have, with the validator's reason", () => {
    const nonsense = refusal(() => compileToolSchema("lamp", { type: "nonsense" }));
    expect(nonsense.name).toBe("InvalidToolSchema");
    expect(nonsense.message).toStartWith("invalid JSON Schema for tool 'lamp': schema is invalid: data/type must be equal to one of the allowed values");
    expect(refusal(() => compileToolSchema("lamp", { type: "object", glow: true }))).toEqual({ name: "InvalidToolSchema", message: 'invalid JSON Schema for tool \'lamp\': strict mode: unknown keyword: "glow"' });
  });

  test("is read as draft-07 or 2020-12, with or without the trailing #, and any other dialect is refused naming it", () => {
    const tuple = (dialect: string) => ({ $schema: dialect, type: "array", items: [{ type: "string" }], minItems: 1, additionalItems: false });
    const dated = (dialect: string) => ({ $schema: dialect, type: "object", properties: { at: { type: "string", format: "date-time" } } });
    for (const dialect of ["http://json-schema.org/draft-07/schema", "http://json-schema.org/draft-07/schema#"]) {
      expect(schemaViolation(texts, compileToolSchema("lamp", dated(dialect)), { at: "soon" })).toBe('argument `at` must match the "date-time" format');
      expect(schemaViolation(texts, compileToolSchema("lamp", tuple(dialect)), [3])).toBe("the arguments must be a JSON object, not an array");
    }
    for (const dialect of ["https://json-schema.org/draft/2020-12/schema", "https://json-schema.org/draft/2020-12/schema#"]) {
      expect(refusal(() => compileToolSchema("lamp", tuple(dialect))).message).toStartWith("invalid JSON Schema for tool 'lamp': schema is invalid: data/items must be object,boolean");
      expect(schemaViolation(texts, compileToolSchema("lamp", dated(dialect)), { at: "soon" })).toBe('argument `at` must match the "date-time" format');
    }
    expect(refusal(() => compileToolSchema("lamp", { $schema: "http://json-schema.org/draft-04/schema#", type: "object" }))).toEqual({
      name: "InvalidToolSchema",
      message: "invalid JSON Schema for tool 'lamp': unsupported JSON Schema dialect \"http://json-schema.org/draft-04/schema#\"; supported dialects are draft-07 and 2020-12",
    });
    expect(refusal(() => compileToolSchema("lamp", { $schema: 7, type: "object" })).message).toBe("invalid JSON Schema for tool 'lamp': unsupported JSON Schema dialect a number; supported dialects are draft-07 and 2020-12");
  });

  test("is compiled once however often it is asked for", () => {
    const schema = { type: "object" };
    expect(compileToolSchema("lamp", schema)).toBe(compileToolSchema("lamp", schema));
  });

  test("may share an $id with another tool's, and may give a property more than one type", () => {
    const one = { $id: "https://example.com/args", type: "object", properties: { size: { type: ["string", "number"] } } };
    const tools = schemasFrom([{ name: "one", input_schema: one }, { name: "two", input_schema: { ...one } }]);
    expect(schemaViolation(texts, tools.get("two"), { size: 3 })).toBeUndefined();
  });

  test("is refused when two tools are given the same name", () => {
    expect(refusal(() => schemasFrom([{ name: "lamp", input_schema: { type: "object" } }, { name: "lamp", input_schema: { type: "object" } }]))).toEqual({
      name: "InvalidToolSchema",
      message: "invalid JSON Schema for tool 'lamp': the tool name was registered more than once",
    });
  });
});

describe("checking arguments against a schema", () => {
  test("names every problem, not just the first", () => {
    const schema = { type: "object", properties: { path: { type: "string" }, name: { type: "string" }, count: { type: "integer" } }, required: ["path"] };
    expect(schemaViolation(texts, schema, { name: 3, count: "two" })).toBe("the required argument `path` was missing; argument `name` must be a string; argument `count` must be an integer");
  });

  test("leaves the arguments as they were, filling in no defaults", () => {
    const input = {};
    expect(schemaViolation(texts, { type: "object", properties: { mode: { type: "string", default: "slow" } } }, input)).toBeUndefined();
    expect(input).toStrictEqual({});
  });

  test("calls a problem with the arguments as a whole a problem at the root", () => {
    expect(schemaViolation(texts, { type: "object", minProperties: 1 }, {})).toBe("argument `<root>` must NOT have fewer than 1 properties");
  });
});
