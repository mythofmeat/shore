import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { operationSchemas, webSchemas, wireSchemas } from "../src/protocol/documents.ts";
import * as types from "../src/protocol/types.ts";
import { Defaulted, definitions, emit, EmptyObject, Enum, Nullable, Omittable, OneOf, Ref, Tagged, Tuple, U16, U64 } from "../src/protocol/schema.ts";
import { contractValidator } from "../src/operations/validation.ts";

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

describe("writing a schema document from the definitions", () => {
  const Leaf = Type.Object({ name: Type.String() });
  const Middle = Type.Object({ leaf: Ref(Leaf), leaves: Type.Array(Ref(Leaf)) });
  const Top = Type.Object({ middle: Ref(Middle), plain: Type.Boolean() });
  const Alone = Type.Object({ count: U64() });
  const names = definitions({ Leaf, Middle, Top, Alone });

  test("a root carries its name, the draft and every definition it reaches, each once", () => {
    expect(emit(names, Top)).toEqual({
      $schema: DRAFT,
      title: "Top",
      type: "object",
      required: ["middle", "plain"],
      properties: { middle: { $ref: "#/$defs/Middle" }, plain: { type: "boolean" } },
      $defs: {
        Middle: { type: "object", required: ["leaf", "leaves"], properties: { leaf: { $ref: "#/$defs/Leaf" }, leaves: { type: "array", items: { $ref: "#/$defs/Leaf" } } } },
        Leaf: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
      },
    });
  });

  test("a root that reaches no definition has no $defs", () => {
    expect(emit(names, Alone)).toEqual({ $schema: DRAFT, title: "Alone", type: "object", required: ["count"], properties: { count: { type: "integer", format: "uint64", minimum: 0 } } });
  });

  test("a schema must be exported to be a root or to be referenced, and exported once", () => {
    const Hidden = Type.String();
    expect(() => emit(names, Hidden)).toThrow("A root schema must be an exported definition");
    const Shown = Type.Object({ hidden: Ref(Hidden) });
    expect(() => emit(definitions({ Shown }), Shown)).toThrow("A referenced schema must be an exported definition");
    expect(() => definitions({ Leaf }, { Again: Leaf })).toThrow("Again is exported twice as Leaf");
    expect(definitions({ Leaf, helper: () => Leaf, label: "Leaf" }).size).toBe(1);
  });

  test("definitions that refer to each other are written once each", () => {
    const document = emit(definitions(types), types.ToolResultContent);
    expect(document["anyOf"]).toEqual([{ type: "string" }, { type: "array", items: { $ref: "#/$defs/ContentBlock" } }]);
    expect(Object.keys(document["$defs"] as object).sort()).toEqual(["ContentBlock", "ImageSource", "ToolResultContent"]);
  });
});

describe("the shapes the helpers write", () => {
  const Item = Type.Object({ id: Type.String() });
  const inline = (schema: Parameters<typeof emit>[1]) => {
    const { $schema: _draft, title: _title, ...rest } = emit(definitions({ Item, Root: schema }), schema);
    return rest;
  };

  test("null joins a single type, and stands beside anything else", () => {
    expect(inline(Nullable(Type.String()))).toEqual({ type: ["string", "null"] });
    expect(inline(Nullable(Type.Array(Type.String())))).toEqual({ type: ["array", "null"], items: { type: "string" } });
    expect(inline(Nullable(Ref(Item)))).toEqual({ anyOf: [{ $ref: "#/$defs/Item" }, { type: "null" }], $defs: { Item: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } });
  });

  test("a field that may be left out is not required, whether or not its type says so", () => {
    const Fields = Type.Object({ kept: Type.String(), skipped: Omittable(Type.String()), filled: Defaulted(Type.Boolean({ default: false })) });
    expect(inline(Fields)).toEqual({
      type: "object",
      required: ["kept"],
      properties: { kept: { type: "string" }, skipped: { type: ["string", "null"] }, filled: { type: "boolean", default: false } },
    });
  });

  test("a tagged variant names its tag beside the definition it extends", () => {
    expect(inline(OneOf([Tagged("kind", "item", Item), Type.Object({ kind: Type.Literal("none") })]))).toEqual({
      oneOf: [
        { type: "object", properties: { kind: { type: "string", const: "item" } }, required: ["kind"], $ref: "#/$defs/Item" },
        { type: "object", required: ["kind"], properties: { kind: { type: "string", const: "none" } } },
      ],
      $defs: { Item: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
    });
  });

  test("enums, pairs, empty objects and bounded integers", () => {
    expect(inline(Enum(["a", "b"]))).toEqual({ type: "string", enum: ["a", "b"] });
    expect(inline(Tuple([Type.String(), U16()]))).toEqual({ type: "array", prefixItems: [{ type: "string" }, { type: "integer", format: "uint16", minimum: 0, maximum: 65535 }], minItems: 2, maxItems: 2 });
    expect(inline(EmptyObject())).toEqual({ type: "object" });
    expect(inline(EmptyObject({ additionalProperties: false }))).toEqual({ type: "object", additionalProperties: false });
    expect(inline(Type.Object({}, { additionalProperties: false }))).toEqual({ type: "object", additionalProperties: false });
  });
});

describe("the documents the daemon and the browser check against", () => {
  test("every document compiles, and each operation has one input and one output", () => {
    const validator = contractValidator();
    const wire = wireSchemas();
    expect(validator.compile(wire.client)({ type: "hello", client_type: "cli", client_name: "shore" })).toBe(true);
    expect(validator.compile(wire.server)({ type: "ping" })).toBe(true);
    expect(validator.compile(wire.server)({ type: "nonsense" })).toBe(false);
    for (const schema of Object.values(webSchemas())) expect(() => validator.compile(schema)).not.toThrow();
    const operations = operationSchemas();
    expect(new Set(operations.map((operation) => operation.name)).size).toBe(operations.length);
    for (const operation of operations) {
      expect(() => validator.compile(operation.input)).not.toThrow();
      expect(() => validator.compile(operation.output)).not.toThrow();
    }
  });
});
