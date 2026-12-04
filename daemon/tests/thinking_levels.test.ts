import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import { noteRefusedThinkingLevel, readRefusedThinkingLevels, recordRefusedThinkingLevel, refusedThinkingLevel, refusedThinkingLevelsPath } from "../src/llm/thinking_levels.ts";
import { reasoningSuggestions, validateSetting, withoutRefusedEfforts } from "../src/llm/settings.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { testTmp } from "./support/tmp.ts";

const freshCache = (): string => testTmp(`thinking-levels-${randomUUID()}`);
const GEMINI_SAYS = "Thinking level XHIGH is not supported for this model. Please retry with other thinking level.";

function learned(cache: string, text: string): string {
  const path = refusedThinkingLevelsPath(cache, "gemini");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const quietly = <T>(run: () => T): T => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    return run();
  } finally {
    warned.mockRestore();
  }
};

describe("the thinking levels a provider's models have refused", () => {
  test("are read back model by model, keeping only the levels written as text", () => {
    const cache = freshCache();
    learned(cache, JSON.stringify({ version: 1, models: { carbon: ["xhigh", 3, "minimal"], none: [], odd: "xhigh", worse: [null] } }));
    expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({ carbon: ["xhigh", "minimal"] });
  });

  test("are none when the file is missing, unreadable, or holds no models", () => {
    const cache = freshCache();
    expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({});
    for (const text of ["{not json", "null", "5", '"models"', '{"version":1}', '{"models":null}', '{"models":7}']) {
      learned(cache, text);
      expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({});
    }
  });

  test("a refusal is written as version 1, after what the model and the others already refused, in two-space JSON, and said once", () => {
    const cache = freshCache();
    const path = learned(cache, JSON.stringify({ version: 1, models: { carbon: ["minimal"], argon: ["xhigh"] } }));
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      recordRefusedThinkingLevel(cache, "gemini", "carbon", "xhigh");
      recordRefusedThinkingLevel(cache, "gemini", "fresh", "xhigh");
      expect(warned.mock.calls.map(([message]) => String(message))).toEqual([
        "shore: gemini/carbon refused thinking level xhigh; no longer offering it for this model, and a saved choice of it now falls back to the model's default",
        "shore: gemini/fresh refused thinking level xhigh; no longer offering it for this model, and a saved choice of it now falls back to the model's default",
      ]);
    } finally {
      warned.mockRestore();
    }
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ version: 1, models: { carbon: ["minimal", "xhigh"], argon: ["xhigh"], fresh: ["xhigh"] } }, null, 2)}\n`);
  });

  test("a refusal into an empty cache makes the folders it needs", () => {
    const cache = freshCache();
    quietly(() => recordRefusedThinkingLevel(cache, "gemini", "carbon", "xhigh"));
    expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({ carbon: ["xhigh"] });
  });

  test("a refusal already known leaves the file as it is and says nothing", () => {
    const cache = freshCache();
    const text = '{"version":1,"models":{"carbon":["xhigh"]}}';
    const path = learned(cache, text);
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      recordRefusedThinkingLevel(cache, "gemini", "carbon", "xhigh");
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
    }
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  test("a refusal that can't be written is only warned about, once", () => {
    const cache = freshCache();
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "providers"), "a file where the folder should be");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      recordRefusedThinkingLevel(cache, "gemini", "carbon", "xhigh");
      expect(warned.mock.calls.map(([message]) => String(message).split(":")[1])).toEqual([" could not record that gemini/carbon refuses thinking level xhigh"]);
    } finally {
      warned.mockRestore();
    }
  });
});

describe("telling a refused thinking level from other errors", () => {
  test("Gemini's refusal names the level, which is kept in lower case, whether or not the error carries a client status", () => {
    expect(refusedThinkingLevel(new Error(GEMINI_SAYS))).toBe("xhigh");
    expect(refusedThinkingLevel(Object.assign(new Error(`{"error":{"code":400,"message":"${GEMINI_SAYS}"}}`), { status: 400 }))).toBe("xhigh");
    expect(refusedThinkingLevel(Object.assign(new Error("Thinking level MINIMAL is not supported for this model."), { status: 499 }))).toBe("minimal");
    expect(refusedThinkingLevel({ kind: "http_status", status: 400, body: GEMINI_SAYS })).toBe("xhigh");
  });

  test("the same words with a status that isn't a client error, or any other error, are not a refusal", () => {
    expect(refusedThinkingLevel(Object.assign(new Error(GEMINI_SAYS), { status: 500 }))).toBeUndefined();
    expect(refusedThinkingLevel(Object.assign(new Error(GEMINI_SAYS), { status: 399 }))).toBeUndefined();
    expect(refusedThinkingLevel(new Error("API key not valid. Please pass a valid API key."))).toBeUndefined();
    expect(refusedThinkingLevel(new Error("Thinking level is not supported for this model."))).toBeUndefined();
    expect(refusedThinkingLevel(null)).toBeUndefined();
  });

  test("a refusal is recorded against the request's provider and model, or its sdk when it names no provider, and only for Gemini; any other error records nothing", () => {
    const cache = freshCache();
    const request = (over: Partial<SidecarRequest>): SidecarRequest =>
      ({ sdk: "gemini", model: "gemini-4-carbon", api_key: "k", max_tokens: 1, reasoning_replay: "off", messages: [], ...over }) as SidecarRequest;
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      noteRefusedThinkingLevel(cache, request({ provider_key: "google" }), new Error(GEMINI_SAYS));
      noteRefusedThinkingLevel(cache, request({}), new Error("Thinking level LOW is not supported for this model."));
      noteRefusedThinkingLevel(cache, request({ sdk: "openai", provider_key: "openai" }), new Error(GEMINI_SAYS));
      noteRefusedThinkingLevel(cache, request({ provider_key: "quiet", model: "gemini-4-argon" }), new Error("quota exhausted"));
      expect(warned.mock.calls.map(([message]) => String(message).split(";")[0])).toEqual([
        "shore: google/gemini-4-carbon refused thinking level xhigh",
        "shore: gemini/gemini-4-carbon refused thinking level low",
      ]);
    } finally {
      warned.mockRestore();
    }
    expect(readRefusedThinkingLevels(cache, "google")).toStrictEqual({ "gemini-4-carbon": ["xhigh"] });
    expect(readRefusedThinkingLevels(cache, "gemini")).toStrictEqual({ "gemini-4-carbon": ["low"] });
    expect([existsSync(refusedThinkingLevelsPath(cache, "openai")), existsSync(refusedThinkingLevelsPath(cache, "quiet"))]).toEqual([false, false]);
  });
});

describe("a model's levels less the ones it refused", () => {
  test("with nothing refused, what the provider said about the model is kept as it was", () => {
    const support = { supported_parameters: ["temperature"] };
    expect(withoutRefusedEfforts("gemini", support, [])).toBe(support);
    expect(withoutRefusedEfforts("gemini", undefined, [])).toBeUndefined();
  });

  test("a Gemini model that refused xhigh and minimal is offered only the levels left, keeps the rest of what is known about it, and a saved xhigh no longer passes", () => {
    const support = withoutRefusedEfforts("gemini", { supported_parameters: ["temperature"] }, ["xhigh", "minimal"]);
    expect(support).toStrictEqual({ supported_parameters: ["temperature"], effort: { supported: true, levels: ["low", "medium", "high"] } });
    expect(reasoningSuggestions("gemini", support)).toEqual(["low", "medium", "high"]);
    expect(validateSetting("gemini", "reasoning_effort", "xhigh", support)).toContain("out of domain");
    expect(validateSetting("gemini", "reasoning_effort", "high", support)).toBeUndefined();
  });

  test("levels the provider advertised for the model are narrowed, and whether it takes an effort at all is kept", () => {
    expect(withoutRefusedEfforts("anthropic", { effort: { supported: false, levels: ["low", "high", "max"] } }, ["max"]))
      .toStrictEqual({ effort: { supported: false, levels: ["low", "high"] } });
  });
});
