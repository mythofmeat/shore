import type { ContentBlock } from "../engine/types.ts";
import type { SidecarProvider, SidecarRequest, StreamEvent, WireMessage } from "./types.ts";
import { capRequestImages, countImageBlocks, isImageRejection, requestImageCapFor, stripImageBlocks, textOnlyReason } from "./image_support.ts";
import { requestTexts } from "./images.ts";
import { limitRequestMedia } from "./media_support.ts";
import { watchedNative, type ToolPhase } from "../tools/execute.ts";

export interface ImagePolicy {
  rejected: (request: SidecarRequest) => void;
  warn: (message: string) => void;
}

export function withToolImages(provider: SidecarProvider, policy: ImagePolicy): SidecarProvider {
  let refused = false;
  let capWarned = false;
  const project = (call: SidecarRequest): SidecarRequest => {
    const texts = requestTexts(call);
    const req = limitRequestMedia(call);
    if (!refused && req.supports_images !== false) {
      const capped = capRequestImages(texts, req.messages, requestImageCapFor(req));
      if (capped.stripped === 0) return req;
      if (!capWarned) policy.warn(`${capped.stripped} older image(s) omitted from this request to stay within per-request image limits. Original images remain in conversation history.`);
      capWarned = true;
      return { ...req, messages: capped.messages };
    }
    const model = `${req.provider_key ?? req.sdk}/${req.model}`;
    const stripped = stripImageBlocks(texts, req.messages, textOnlyReason(req.provider_key ?? req.sdk, req.model));
    if (stripped.stripped === 0) return req;
    policy.warn(`${model} does not accept images; ${stripped.stripped} image(s) omitted from this request. Original images remain in conversation history.`);
    return { ...req, messages: stripped.messages };
  };
  const askedAgain = async function* (
    req: SidecarRequest,
    signal: AbortSignal | undefined,
    ask: (call: SidecarRequest) => AsyncIterable<StreamEvent>,
    acted: () => boolean = () => false,
  ): AsyncIterable<StreamEvent> {
    let visible = false;
    const call = project(req);
    const pictured = countImageBlocks(call.messages) > 0;
    try {
      for await (const event of ask(call)) {
        if (event.type === "error" && !visible && !acted() && pictured && isImageRejection(event.cause ?? { kind: "stream_errored", ...event })) {
          throw event.cause ?? { kind: "stream_errored", ...event };
        }
        if (!["start", "ping", "provider_warning", "error"].includes(event.type)) visible = true;
        yield event;
      }
    } catch (error) {
      if (visible || acted() || signal?.aborted || !pictured || !isImageRejection(error)) throw error;
      refused = true;
      policy.rejected(req);
      yield* ask(project(req));
    }
  };
  const native = provider.streamWithTools?.bind(provider);
  return {
    stream: (req, signal) => askedAgain(req, signal, (call) => provider.stream(call, signal)),
    generate: (req, signal) => provider.generate(project(req), signal),
    ...(native === undefined ? {} : {
      streamWithTools: (req, tools, signal, options) => {
        const originals = new Map<string, ContentBlock>();
        let acted = false;
        const phase: ToolPhase = {
          ...tools,
          runTool: async (use) => {
            acted = true;
            const result = await tools.runTool(use);
            if (result.type === "tool_result") originals.set(result.tool_use_id, result);
            const message: WireMessage = { role: "user", content: [result] };
            return project({ ...req, messages: [message] }).messages[0]?.content[0] ?? result;
          },
          recordTurn: (role, blocks) => {
            acted = true;
            return tools.recordTurn(role, blocks.map((block) => block.type === "tool_result" ? originals.get(block.tool_use_id) ?? block : block));
          },
          ...(tools.native === undefined ? {} : { native: watchedNative(tools.native, () => {}, () => { acted = true; }) }),
        };
        return askedAgain(req, signal, (call) => native(call, phase, signal, options), () => acted);
      },
    }),
  };
}
