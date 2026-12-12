import { PUSH_CHARS } from "../autonomy/push.ts";
import { MOST_FILES } from "../autonomy/schedule_file.ts";
import { DEFAULT_WAKE_LIMIT_MS } from "../autonomy/runner.ts";
import { CHECK_ERROR_CHARS, CHECK_OUTPUT_CHARS } from "../autonomy/trigger_check.ts";
import { triggerSettings } from "../autonomy/trigger_service.ts";
import { ConfigDuration } from "../config/duration.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { ASKED_FEED, MAX_TAG_LENGTH, MAX_THREAD_TAGS } from "../engine/threads.ts";
import { renderTemplate } from "../texts/template.ts";
import { InvalidArgs } from "./errors.ts";
import { byteSize, MAX_THREAD_PIN_BYTES, MAX_THREAD_PINS_BYTES } from "./thread_file_text.ts";
import type { Texts } from "../texts/texts.ts";

const GUIDE_TOPICS = ["schedules", "wakes", "threads", "messages"] as const;

function span(ms: number): string {
  return ConfigDuration.fromMillis(ms).toString();
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function either(holds: boolean, whenTrue: string, whenFalse: string): [string, string] {
  return [holds ? whenTrue : whenFalse, "yes"];
}

export function guideValues(config: LoadedConfig, userName: string): Map<string, string> {
  const { notifications, wakes: limits } = config.app;
  const triggers = triggerSettings(config.app);
  return new Map([
    ["user", userName],
    ["folders", limits.folders.map((folder) => `\`${folder}\``).join(", ")],
    either(triggers.enabled, "wakes_on", "wakes_off"),
    either(triggers.checks, "checks_on", "checks_off"),
    ["wake_cooldown", span(triggers.wakeCooldownMs)],
    ["check_time_limit", span(triggers.checkLimitMs)],
    ["max_wake_limit", span(triggers.maxWakeLimitMs)],
    ["default_wake_limit", span(DEFAULT_WAKE_LIMIT_MS)],
    ["check_output_chars", count(CHECK_OUTPUT_CHARS)],
    ["check_error_chars", count(CHECK_ERROR_CHARS)],
    ["wrap_up_rounds", String(limits.max_wrap_up_rounds)],
    ["dormant_after_wakes", String(limits.max_idle_wakes)],
    ["dormant_after_idle", limits.idle_timeout.toString()],
    ["thread_pin_size", byteSize(MAX_THREAD_PIN_BYTES)],
    ["schedule_files", String(MOST_FILES)],
    ["asked_feed", ASKED_FEED],
    ["thread_pins_size", byteSize(MAX_THREAD_PINS_BYTES)],
    ["tag_length", String(MAX_TAG_LENGTH)],
    ["thread_tags", `up to ${String(MAX_THREAD_TAGS)}`],
    either(notifications.push_topic !== "", "push_on", "push_off"),
    ["push_every", notifications.push_every.toString()],
    ["push_chars", count(PUSH_CHARS)],
  ]);
}

function guideText(texts: Texts, name: string): string {
  return texts.wording(name) ?? "";
}

export function readGuide(texts: Texts, input: Record<string, unknown>, values: ReadonlyMap<string, string>): string {
  const asked = typeof input["topic"] === "string" ? input["topic"].trim() : "";
  if (asked === "") return renderTemplate(guideText(texts, "guide_index"), values);
  const topic = GUIDE_TOPICS.find((each) => each === asked);
  if (topic === undefined) throw new InvalidArgs(texts.always("guide_no_topic", { asked: JSON.stringify(asked), topics: GUIDE_TOPICS.join(", ") }));
  return renderTemplate(guideText(texts, `guide_${topic}`), values);
}
