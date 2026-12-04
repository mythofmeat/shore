import * as client from "./client.ts";
import * as operations from "./operations.ts";
import { definitions, emit } from "./schema.ts";
import * as server from "./server.ts";
import * as types from "./types.ts";
import * as web from "./web.ts";

const names = definitions(types, client, server, web, operations);

export function wireSchemas() {
  return { client: emit(names, client.ClientMessage), server: emit(names, server.ServerMessage) };
}

export function webSchemas() {
  return Object.fromEntries(Object.entries(web.webContracts).map(([key, schema]) => [key, emit(names, schema)]));
}

export function operationSchemas() {
  return Object.entries(operations.operationContracts).map(([name, contract]) => ({ name, input: emit(names, contract.input), output: emit(names, contract.output) }));
}
