import type { ClientMessage } from "../protocol/client.ts";
import type { OperationDescriptor, OperationField } from "../protocol/operations.ts";
import type { EngineBody, RegenChoice } from "../handler/router.ts";
import wire from "../protocol/wire.generated.json" with { type: "json" };
import { required } from "../util/required.ts";

export type CoreRequest = Exclude<ClientMessage, { type: "hello" | "command" }>;
type RequestPlan = { kind: "cancel" } | { kind: "generation"; body: EngineBody; regen: boolean };
type Presentation<N extends CoreRequest["type"]> = Pick<OperationDescriptor, "label" | "scope" | "effects"> & {
  fields: { [K in Exclude<keyof Extract<CoreRequest, { type: N }>, "type" | "rid">]-?: OperationField };
};

function register<N extends CoreRequest["type"]>(name: N, presentation: Presentation<N>, prepare: (request: Extract<CoreRequest, { type: N }>) => RequestPlan) {
  return { name, presentation, invoke: (request: CoreRequest): RequestPlan => prepare(request as Extract<CoreRequest, { type: N }>) };
}

const stream = { label: "Stream response", hint: "Show the response as it arrives. Turn off to wait for the completed response." };
export const coreRequests = {
  message: register("message", { label: "Send message", scope: "character", effects: ["history_write", "provider_call"], fields: {
    text: { label: "Message", multiline: true }, stream,
    images: { label: "Original image paths", hint: "Record the original names of images that could not be uploaded. Paths alone do not attach files; use Attach images to upload them." },
    image_data: { label: "Attached images", hint: "Choose files or paste images into the composer." },
    absence_seconds: { label: "Time away in seconds", hint: "Compatibility field. This daemon accepts the value but does not use it to change responses." },
    responds_to: { label: "Responds to", hint: "A message in one of the character's scheduled conversations that this message answers: its thread and msg_id." },
  } }, (request) => ({ kind: "generation", regen: false, body: {
    rid: request.rid ?? null, text: request.text, stream: request.stream, images: request.images ?? [], image_data: request.image_data ?? [],
    ...(request.absence_seconds === undefined ? {} : { absence_seconds: request.absence_seconds }),
    ...(request.responds_to === undefined ? {} : { responds_to: request.responds_to }),
  } })),
  regen: register("regen", { label: "Regenerate response", scope: "character", effects: ["history_write", "workspace_write", "provider_call"], fields: {
    stream,
    another_take: { label: "Another take", hint: "Show the new attempt the earlier ones and ask for something different. This is not a dislike." },
    reason: { label: "Reason", multiline: true, hint: "Why the shown attempt missed. The new attempt sees the earlier ones and this reason, and the shown attempt is disliked with it." },
    tags: { label: "Reason tags", hint: "Tags from marks.dislike_tags in your config, given with or instead of a written reason" },
  } }, (request) => ({ kind: "generation", regen: true, body: {
    rid: request.rid ?? null, text: "", stream: request.stream, images: [], image_data: [],
    regen: regenChoice(request.another_take === true, request.reason ?? undefined, request.tags ?? []),
  } })),
  cancel: register("cancel", { label: "Stop work", scope: "global", effects: ["runtime_write"], fields: {} }, () => ({ kind: "cancel" })),
} satisfies Record<CoreRequest["type"], { invoke(request: CoreRequest): RequestPlan }>;

function regenChoice(anotherTake: boolean, reason: string | undefined, tags: readonly string[]): RegenChoice {
  const written = reason?.trim() ?? "";
  if (written !== "" || tags.length > 0) return { kind: "with_reason", ...(written === "" ? {} : { reason: written }), tags: [...tags] };
  return { kind: anotherTake ? "another_take" : "reroll" };
}

export function requestCatalogue(characterAvailable: boolean): OperationDescriptor[] {
  const definitions: Record<string, { type: string; properties?: Record<string, unknown>; required?: readonly string[] }> = wire.client.$defs;
  const completion = wire.server.oneOf.find((item) => item.properties.type.const === "request_finished");
  return Object.values(coreRequests).map(({ name, presentation }) => {
    const variant = required(wire.client.oneOf.find((item) => item.properties.type.const === name));
    const payload = required(definitions[variant.$ref.slice("#/$defs/".length)]);
    const properties = Object.fromEntries(Object.entries(payload.properties ?? {}).filter(([key]) => key !== "rid"));
    return { name, ...presentation, category: "Conversation", prerequisites: [], confirmation: "none", available: presentation.scope !== "character" || characterAvailable,
      input: { type: "object", properties, required: (payload.required ?? []).filter((key) => key !== "rid"), additionalProperties: false, $defs: wire.client.$defs },
      output: name === "cancel" ? { type: "null", description: "Cancellation has no separate acknowledgement. Observe the interrupted requests and their completion events." } : { ...completion, $defs: wire.server.$defs },
    };
  });
}
