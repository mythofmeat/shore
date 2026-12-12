import { describe, expect, test } from "bun:test";
import standaloneCode from "ajv/dist/standalone/index.js";
import { commandOperations } from "../src/commands/registry.ts";
import { assertContractBindings, operationSchema, parseOperationInput, parseOperationResult } from "../src/operations/contracts.ts";
import { defineOperation, discoverOperations } from "../src/operations/registry.ts";
import { coreRequests, requestCatalogue } from "../src/operations/requests.ts";
import schemas from "../src/operations/schemas.generated.json" with { type: "json" };
import { contractValidator } from "../src/operations/validation.ts";
import wire from "../src/protocol/wire.generated.json" with { type: "json" };

const EMPTY_LIST = { character: "ada", threads: [], current: "main", home: "main" };

describe("executable operation contracts", () => {

  test("every canonical operation has exactly one registered handler", () => {
    expect(() => assertContractBindings(Object.keys(commandOperations))).not.toThrow();
    expect(() => assertContractBindings(Object.keys(commandOperations).filter((name) => name !== "fork_thread"))).toThrow("Missing operation handler: fork_thread");
    expect(() => assertContractBindings([...Object.keys(commandOperations), "unregistered"])).toThrow("Missing operation contract: unregistered");
    expect(() => assertContractBindings([...Object.keys(commandOperations), "fork_thread"])).toThrow("Duplicate operation handler");
    expect(() => parseOperationInput("unregistered" as never, {})).toThrow("Missing operation contract: unregistered");
  });

  test("validation precedes the bound handler and a malformed result cannot become success", () => {
    let called = false;
    const operation = defineOperation("fork_thread", commandOperations.fork_thread.presentation, (_context: null, _input) => {
      called = true;
      return { ...EMPTY_LIST, fork: { fork_id: "fk_1", thread: "branch", source: "main", created_at: "now", messages: 2, turns: 1, scope: "full" as const } };
    });
    expect(() => { void operation.invoke(null, { name: "branch", turns: false }); }).toThrow();
    expect(called).toBe(false);
    expect(operation.invoke(null, { name: "branch" })).toMatchObject({ fork: { messages: 2, turns: 1 } });
    expect(called).toBe(true);
    expect(() => parseOperationResult("fork_thread", EMPTY_LIST)).toThrow("Invalid result for fork_thread");
    expect(() => parseOperationResult("create_character", { character: "ada" })).toThrow("Invalid result for create_character");
  });
});

describe("discovering the operations", () => {
  const forkThread = commandOperations.fork_thread;

  test("each generated contract names a different operation, and one with no contract has no schema", () => {
    expect(new Set(schemas.map((schema) => schema.name)).size).toBe(schemas.length);
    expect(() => operationSchema("unregistered" as never)).toThrow("Missing generated operation schema: unregistered");
  });

  test("refuses a registry that misses an operation, presents fields its contract lacks, or bases a policy on a field it doesn't take", () => {
    const { fork_thread: _, ...missing } = commandOperations;
    expect(() => discoverOperations(missing as typeof commandOperations)).toThrow("Missing operation handler: fork_thread");
    const withFields = (fields: object) => ({ ...commandOperations, fork_thread: { ...forkThread, presentation: { ...forkThread.presentation, fields } } }) as typeof commandOperations;
    expect(() => discoverOperations(withFields({ ...forkThread.presentation.fields, color: { label: "Color" } }))).toThrow("Unaccounted operation fields: fork_thread");
    const policies = [{ condition: { kind: "equals" as const, field: "color", value: true }, effects: ["read" as const], confirmation: "none" as const }];
    const withPolicy = { ...commandOperations, fork_thread: { ...forkThread, presentation: { ...forkThread.presentation, policies } } };
    expect(() => discoverOperations(withPolicy)).toThrow("Unknown policy field: fork_thread.color");
  });

  test("a missing required argument is named, any other problem says where it is, and every problem is reported together", () => {
    expect(() => parseOperationInput("delete_character", {})).toThrow("Missing required argument: character; Missing required argument: confirm");
    expect(() => parseOperationInput("fork_thread", { name: 3 })).toThrow("/name must be string");
    expect(() => parseOperationInput("fork_thread", 5)).toThrow("arguments must be object");
    expect(parseOperationInput("fork_thread", { name: "branch" })).toEqual({ name: "branch" });
  });

  test("describes each operation with its presentation and its contract", () => {
    const forked = discoverOperations(commandOperations).find((operation) => operation.name === "fork_thread");
    expect(forked).toMatchObject({ label: "Fork thread", effects: ["history_write"], input: operationSchema("fork_thread").input, output: operationSchema("fork_thread").output });
  });
});

describe("the conversation requests offered", () => {
  const byName = (available: boolean) => new Map(requestCatalogue(available).map((request) => [request.name, request]));

  test("are every request a client sends besides its hello and its commands, each taking exactly the fields it presents and no request id", () => {
    const offered = requestCatalogue(true);
    expect(offered.map((request) => request.name)).toEqual(["message", "regen", "cancel"]);
    expect(wire.client.oneOf.map((variant) => variant.properties.type.const).filter((type) => type !== "hello" && type !== "command").sort()).toEqual(["cancel", "message", "regen"]);
    for (const request of offered) {
      const input = request.input as { properties: Record<string, unknown> };
      expect(Object.keys(input.properties).sort()).toEqual(Object.keys(coreRequests[request.name as keyof typeof coreRequests].presentation.fields).sort());
    }
  });

  test("take what their contract allows, refusing a missing message text, a request id and anything unknown", () => {
    const validator = contractValidator();
    const accepts = (name: string, input: unknown) => validator.compile(byName(true).get(name)?.input as object)(input);
    expect([accepts("message", { text: "hello", absence_seconds: 30 }), accepts("message", {}), accepts("message", { text: "hello", rid: "r1" }), accepts("message", { text: "hello", colour: "red" })])
      .toEqual([true, false, false, false]);
    expect([accepts("regen", {}), accepts("regen", { another_take: true }), accepts("cancel", {}), accepts("cancel", { rid: "r1" })]).toEqual([true, true, true, false]);
  });

  test("finish with the request's completion, except a cancel, which has no acknowledgement of its own", () => {
    const offered = byName(true);
    const finishedBy = (name: string) => (offered.get(name)?.output as { properties?: { type?: { const?: string } } } | undefined)?.properties?.type?.const;
    expect([finishedBy("message"), finishedBy("regen")]).toEqual(["request_finished", "request_finished"]);
    expect(offered.get("cancel")?.output).toEqual({ type: "null", description: "Cancellation has no separate acknowledgement. Observe the interrupted requests and their completion events." });
  });

  test("need a character to be available, except a cancel, and take the message as long text", () => {
    const available = (character: boolean) => [...byName(character).values()].map((request) => [request.name, request.available]);
    expect(available(false)).toEqual([["message", false], ["regen", false], ["cancel", true]]);
    expect(available(true)).toEqual([["message", true], ["regen", true], ["cancel", true]]);
    expect(byName(true).get("message")?.fields["text"]).toEqual({ label: "Message", multiline: true });
  });

  test("a message is a new generation, not a regeneration, and carries the time away only when the client gave one", () => {
    expect(coreRequests.message.invoke({ type: "message", text: "hello", stream: false, images: [] })).toMatchObject({ kind: "generation", regen: false });
    const body = (extra: object) => {
      const plan = coreRequests.message.invoke({ type: "message", text: "hello", stream: false, images: [], ...extra });
      return plan.kind === "generation" ? plan.body : undefined;
    };
    expect(body({ absence_seconds: 30 })).toMatchObject({ absence_seconds: 30 });
    expect(body({})).not.toHaveProperty("absence_seconds");
    expect(body({ responds_to: { thread: "lamp", msg_id: "m_1" } })).toMatchObject({ responds_to: { thread: "lamp", msg_id: "m_1" } });
    expect(body({})).not.toHaveProperty("responds_to");
  });
});

describe("checking values against a contract", () => {
  test("whole numbers fit their formats only inside their ranges, and fractions and negatives fit none of them", () => {
    const validator = contractValidator();
    const fits = (format: string, values: number[]) => values.map((value) => validator.validate({ type: "number", format }, value));
    expect(fits("int64", [-5, 0, 1.5, 2 ** 53])).toEqual([true, true, false, false]);
    expect(fits("uint64", [0, 7, -1, 1.5])).toEqual([true, true, false, false]);
    expect(fits("uint", [0, 7, -1, 1.5])).toEqual([true, true, false, false]);
    expect(fits("uint32", [0, 4294967295, 4294967296, -1, 1.5])).toEqual([true, true, false, false, false]);
    expect(fits("uint16", [0, 65535, 65536, -1, 1.5])).toEqual([true, true, false, false, false]);
    expect(fits("double", [1.5, -2, Infinity])).toEqual([true, true, false]);
  });

  test("a schema may allow more than one type but may not use a keyword the validator doesn't know", () => {
    const validator = contractValidator();
    expect([validator.validate({ type: ["string", "integer"] }, 3), validator.validate({ type: ["string", "integer"] }, null)]).toEqual([true, false]);
    expect(() => validator.compile({ type: "string", colour: "red" })).toThrow("strict mode: unknown keyword: \"colour\"");
  });

  test("checking leaves the value as it was, filling in no defaults", () => {
    const value = {};
    expect(contractValidator().validate({ type: "object", properties: { turns: { type: "integer", default: 3 } } }, value)).toBe(true);
    expect(value).toEqual({});
  });

  test("a validator asked for its source can be turned into standalone code", () => {
    const validator = contractValidator({ source: true });
    const check = validator.compile({ type: "object", required: ["name"], properties: { name: { type: "string" } } });
    expect(standaloneCode(validator, check)).toContain("name");
  });
});
