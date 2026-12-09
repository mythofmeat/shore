import { InvalidArgs, ToolIoError } from "./errors.ts";
import { cleanTag, isValidThreadId, MAX_THREAD_ID_LENGTH, ThreadError, threadErrorText, type ThreadRecord } from "../engine/threads.ts";
import type { Texts } from "../texts/texts.ts";

export interface StartThreadRequest {
  name: string;
  label: string;
  purpose?: string;
  pins?: string[];
  opening?: string;
  tags?: string[];
}

function text(texts: Texts, input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field] as string | null | undefined;
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function tagList(texts: Texts, input: Record<string, unknown>): string[] | undefined {
  const tags = input["tags"];
  if (tags === undefined || tags === null) return undefined;
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string")) throw new InvalidArgs(texts.always("threads_tags_form"));
  try {
    return tags.map(cleanTag);
  } catch (e) {
    throw new ThreadError((e as ThreadError).kind, threadErrorText(texts, e as ThreadError));
  }
}

export function startThreadRequest(texts: Texts, input: Record<string, unknown>): StartThreadRequest {
  const name = text(texts, input, "name");
  if (name === undefined || !isValidThreadId(name)) throw new InvalidArgs(texts.always("threads_name_form", { max: String(MAX_THREAD_ID_LENGTH) }));
  const label = text(texts, input, "label");
  if (label === undefined) throw new InvalidArgs(texts.always("threads_label_required"));
  const pins = input["pins"];
  if (pins !== undefined && (!Array.isArray(pins) || !pins.every((pin) => typeof pin === "string"))) throw new InvalidArgs(texts.always("threads_pins_form"));
  const purpose = text(texts, input, "purpose");
  const opening = text(texts, input, "opening");
  const tags = tagList(texts, input) ?? [];
  const given = pins?.map((pin) => pin.trim()).filter((pin) => pin !== "") ?? [];
  return {
    name,
    label,
    ...(purpose === undefined ? {} : { purpose }),
    ...(given.length === 0 ? {} : { pins: given }),
    ...(opening === undefined ? {} : { opening }),
    ...(tags.length === 0 ? {} : { tags }),
  };
}

export function startRefusal(texts: Texts, e: ThreadError, name: unknown, userName: string): ToolIoError {
  if (e.kind !== "on_hold") return new ToolIoError(threadErrorText(texts, e));
  return new ToolIoError(texts.always("threads_name_on_hold", { user: userName, name: JSON.stringify(name) }));
}

export async function handleStartThread(
  texts: Texts,
  input: Record<string, unknown>,
  start: ((request: StartThreadRequest) => Promise<ThreadRecord>) | undefined,
  userName: string,
): Promise<string> {
  if (start === undefined) throw new ToolIoError(texts.always("threads_start_unavailable"));
  let request: StartThreadRequest;
  let started: ThreadRecord;
  try {
    request = startThreadRequest(texts, input);
    started = await start(request);
  } catch (e) {
    if (e instanceof ThreadError) throw startRefusal(texts, e, input["name"], userName);
    throw e;
  }
  return texts.render("threads_started", { name: request.name, label: request.label, opening: request.opening === undefined ? undefined : "yes", tags: started.tags?.join(", "), user: userName }) ?? "";
}
