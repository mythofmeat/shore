import type { ClientMessage, ImageUpload } from "../protocol/client";

const WIRE_TRIM_RE = /^\p{White_Space}+|\p{White_Space}+$/gu;

export function rustTrim(value: string): string {
  return value.replace(WIRE_TRIM_RE, "");
}

export class WireError extends Error {
  override readonly name = "WireError";
}

function respondsTo(value: unknown): { thread: string; msg_id: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const { thread, msg_id: msgId } = (typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  if (typeof thread !== "string" || typeof msgId !== "string") throw new WireError("Frame field \"responds_to\" needs a thread and a msg_id");
  return { thread, msg_id: msgId };
}

export function decodeClientMessage(value: unknown): ClientMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WireError("Frame is not a JSON object");
  }
  const raw = value as Record<string, unknown>;

  const str = (key: string, required: boolean): string | undefined => {
    const v = raw[key];
    if (v === undefined || v === null) {
      if (required) throw new WireError(`Frame is missing required field ${JSON.stringify(key)}`);
      return undefined;
    }
    if (typeof v !== "string") {
      throw new WireError(`Frame field ${JSON.stringify(key)} is not a string`);
    }
    return v;
  };
  const bool = (key: string): boolean => {
    const fieldValue = raw[key];
    if (fieldValue === undefined || fieldValue === null) return false;
    if (typeof fieldValue !== "boolean") {
      throw new WireError(`Frame field ${JSON.stringify(key)} is not a boolean`);
    }
    return fieldValue;
  };
  const arr = (key: string): unknown[] => {
    const fieldValue = raw[key];
    if (fieldValue === undefined || fieldValue === null) return [];
    if (!Array.isArray(fieldValue)) {
      throw new WireError(`Frame field ${JSON.stringify(key)} is not an array`);
    }
    return fieldValue;
  };
  const strArr = (key: string): string[] =>
    arr(key).map((element, index) => {
      if (typeof element !== "string") {
        throw new WireError(
          `Frame field ${JSON.stringify(key)} element ${String(index + 1)} is not a string`,
        );
      }
      return element;
    });
  const uploads = (): ImageUpload[] =>
    arr("image_data").map((element, index) => {
      if (typeof element !== "object" || element === null || Array.isArray(element)) {
        throw new WireError(`Frame attachment ${String(index + 1)} is not an object`);
      }
      const upload = element as Record<string, unknown>;
      const filename = upload.filename;
      const data = upload.data;
      const mimeType = upload.mime_type;
      if (typeof filename !== "string") {
        throw new WireError(`Frame attachment ${String(index + 1)} filename is not a string`);
      }
      if (typeof data !== "string") {
        throw new WireError(`Frame attachment ${String(index + 1)} data is not a string`);
      }
      if (mimeType !== undefined && mimeType !== null && typeof mimeType !== "string") {
        throw new WireError(`Frame attachment ${String(index + 1)} mime_type is not a string`);
      }
      return {
        filename,
        data,
        ...(typeof mimeType === "string" ? { mime_type: mimeType } : {}),
      };
    });
  const opt = <T,>(key: string, v: T | undefined): Record<string, T> =>
    v === undefined ? {} : ({ [key]: v });

  switch (raw.type) {
    case "hello":
      return {
        type: "hello",
        client_type: str("client_type", true) as string,
        client_name: str("client_name", true) as string,
        capabilities: strArr("capabilities"),
        ...opt("character", str("character", false)),
        ...opt("thread", str("thread", false)),
      };
    case "message":
      return {
        type: "message",
        ...opt("rid", str("rid", false)),
        text: str("text", true) as string,
        stream: bool("stream"),
        images: strArr("images"),
        image_data: uploads(),
        ...opt("absence_seconds", numberOrUndefined(raw.absence_seconds, "absence_seconds")),
        ...opt("responds_to", respondsTo(raw.responds_to)),
      };
    case "regen":
      return {
        type: "regen",
        ...opt("rid", str("rid", false)),
        stream: bool("stream"),
        ...opt("another_take", raw.another_take === undefined || raw.another_take === null ? undefined : bool("another_take")),
        ...opt("reason", str("reason", false) ?? str("guidance", false)),
        ...opt("tags", raw.tags === undefined || raw.tags === null ? undefined : strArr("tags")),
      };
    case "command":
      return {
        type: "command",
        ...opt("rid", str("rid", false)),
        name: str("name", true) as string,
        args: raw.args === undefined ? null : raw.args,
      };
    case "cancel":
      return { type: "cancel" };
    default:
      throw new WireError(`Unknown client message type ${JSON.stringify(raw.type)}`);
  }
}

function numberOrUndefined(v: unknown, key: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number") throw new WireError(`Frame field ${JSON.stringify(key)} is not a number`);
  return v;
}
