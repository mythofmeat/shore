import { IsSchema, Type, type Static, type TOptional, type TSchema, type TSchemaOptions, type TUnsafe } from "typebox";

const TARGET = Symbol("shore.protocol.ref");
const DRAFT = "https://json-schema.org/draft/2020-12/schema";

type Target = () => TSchema;
type JsonSchema = { readonly [key: string]: unknown };

export function Ref<T extends TSchema>(target: T | (() => T)): TUnsafe<Static<T>> {
  const resolve: Target = typeof target === "function" ? target : () => target;
  return Type.Unsafe<Static<T>>({ [TARGET]: resolve });
}

export function Nullable<T extends TSchema>(schema: T): TUnsafe<Static<T> | null> {
  const { type } = schema as { type?: unknown };
  if (typeof type === "string") return Type.Unsafe<Static<T> | null>({ ...schema, type: [type, "null"] });
  return Type.Unsafe<Static<T> | null>({ anyOf: [schema, Type.Null()] });
}

export function Omittable<T extends TSchema>(schema: T): TOptional<TUnsafe<Static<T>>> {
  return Type.Optional(Type.Unsafe<Static<T>>(Nullable(schema)));
}

export function Defaulted<T extends TSchema>(schema: T): TUnsafe<Static<T>> {
  return Type.Optional(schema) as unknown as TUnsafe<Static<T>>;
}

export function Enum<const V extends readonly string[]>(values: V): TUnsafe<V[number]> {
  return Type.Unsafe<V[number]>({ type: "string", enum: values });
}

export function Tagged<K extends string, V extends string, T extends TSchema>(key: K, value: V, target: T): TUnsafe<{ [P in K]: V } & Static<T>> {
  return Type.Unsafe<{ [P in K]: V } & Static<T>>({ ...Ref(target), type: "object", properties: { [key]: Type.Literal(value) }, required: [key] });
}

export function OneOf<const T extends readonly TSchema[]>(variants: T): TUnsafe<{ [I in keyof T]: Static<T[I]> }[number]> {
  return Type.Unsafe<{ [I in keyof T]: Static<T[I]> }[number]>({ oneOf: variants });
}

export function Dict<T extends TSchema>(values: T): TUnsafe<Record<string, Static<T>>> {
  return Type.Unsafe<Record<string, Static<T>>>({ type: "object", additionalProperties: values });
}

export function EmptyObject(options: TSchemaOptions = {}): TUnsafe<Record<symbol, never>> {
  return Type.Unsafe<Record<symbol, never>>({ type: "object", ...options });
}

export function Tuple<const T extends readonly TSchema[]>(items: T): TUnsafe<{ -readonly [I in keyof T]: Static<T[I]> }> {
  return Type.Unsafe<{ -readonly [I in keyof T]: Static<T[I]> }>({ type: "array", prefixItems: items, minItems: items.length, maxItems: items.length });
}

export function Const<const V extends number>(value: V): TUnsafe<V> {
  return Type.Unsafe<V>({ type: "integer", const: value });
}

type Contract = { readonly input: TSchema; readonly output: TSchema };
type Contracts = { readonly [name: string]: Contract };
type Response<T extends Contracts> = { [N in keyof T & string]: { name: N; data: Static<T[N]["output"]> } }[keyof T & string];
export type Requests<T extends Contracts> = { [N in keyof T & string]: { name: N; args: Static<T[N]["input"]> } }[keyof T & string];

export function Responses<const T extends Contracts>(contracts: T): TUnsafe<Response<T>> {
  return Type.Unsafe<Response<T>>({ oneOf: Object.entries(contracts).map(([name, contract]) => Type.Object({ name: Type.Literal(name), data: Ref(contract.output) })) });
}

export const U64 = (options: TSchemaOptions = {}) => Type.Integer({ format: "uint64", minimum: 0, ...options });
export const U32 = (options: TSchemaOptions = {}) => Type.Integer({ format: "uint32", minimum: 0, ...options });
export const U16 = (options: TSchemaOptions = {}) => Type.Integer({ format: "uint16", minimum: 0, maximum: 65535, ...options });
export const Usize = (options: TSchemaOptions = {}) => Type.Integer({ format: "uint", minimum: 0, ...options });
export const I64 = (options: TSchemaOptions = {}) => Type.Integer({ format: "int64", ...options });
export const F64 = (options: TSchemaOptions = {}) => Type.Number({ format: "double", ...options });

export type Definitions = ReadonlyMap<TSchema, string>;

export function definitions(...modules: readonly Record<string, unknown>[]): Definitions {
  const names = new Map<TSchema, string>();
  for (const module of modules) {
    for (const [name, value] of Object.entries(module)) {
      if (!IsSchema(value)) continue;
      if (names.has(value)) throw new Error(`${name} is exported twice as ${String(names.get(value))}`);
      names.set(value, name);
    }
  }
  return names;
}

export function emit(names: Definitions, root: TSchema): JsonSchema {
  const title = names.get(root);
  if (title === undefined) throw new Error("A root schema must be an exported definition");
  const defs = new Map<string, unknown>();
  const plain = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(plain);
    if (node === null || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "properties" && value !== null && typeof value === "object" && Object.keys(value).length === 0) continue;
      out[key] = plain(value);
    }
    const target = (node as { [TARGET]?: Target })[TARGET];
    if (target === undefined) return out;
    const schema = target();
    const name = names.get(schema);
    if (name === undefined) throw new Error(`A referenced schema must be an exported definition: ${JSON.stringify(schema).slice(0, 200)}`);
    out["$ref"] = `#/$defs/${name}`;
    if (!defs.has(name)) {
      defs.set(name, undefined);
      defs.set(name, plain(schema));
    }
    return out;
  };
  const body = plain(root) as Record<string, unknown>;
  return { $schema: DRAFT, title, ...body, ...(defs.size === 0 ? {} : { $defs: Object.fromEntries(defs) }) };
}
