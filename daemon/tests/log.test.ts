import { expect, test } from "bun:test";
import { createLogger, logSettings, withLogFields, type LogLevel, type LogSink } from "../src/log.ts";

function sink() {
  const lines: [LogLevel, unknown[]][] = [];
  const write = (level: LogLevel) => (...args: unknown[]) => { lines.push([level, args]); };
  const out: LogSink = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  return { out, lines };
}

const NOW = () => new Date("2026-12-05T10:00:00.000Z");

test.each([
  [{}, { level: "info", json: false }],
  [{ SHORE_LOG_LEVEL: "" }, { level: "info", json: false }],
  [{ SHORE_LOG_LEVEL: "debug" }, { level: "debug", json: false }],
  [{ SHORE_LOG_LEVEL: " WARN " }, { level: "warn", json: false }],
  [{ SHORE_LOG_LEVEL: "error", SHORE_LOG_FORMAT: "JSON" }, { level: "error", json: true }],
  [{ SHORE_LOG_FORMAT: "text" }, { level: "info", json: false }],
  [{ SHORE_LOG_LEVEL: "loud" }, { level: "info", json: false, unknownLevel: "loud" }],
] as const)("the environment %j sets logging to %j", (env, settings) => {
  expect(logSettings(env)).toEqual(settings);
});

test.each([
  ["debug", ["debug", "info", "warn", "error"]],
  ["info", ["info", "warn", "error"]],
  ["warn", ["warn", "error"]],
  ["error", ["error"]],
] as const)("at %s, only %j are written, each to its own stream", (level, written) => {
  const { out, lines } = sink();
  const log = createLogger(() => ({ level, json: false }), out);
  log.debug("d"); log.info("i"); log.warn("w"); log.error("e");
  expect(lines.map(([to]) => to)).toEqual([...written]);
  expect(lines.map(([, args]) => args)).toEqual(written.map((to) => [to[0]]));
});

test("a line names the character and thread it was written for, inner fields adding to outer ones", async () => {
  const { out, lines } = sink();
  const log = createLogger(() => ({ level: "info", json: false }), out);
  log.info("shore: outside", 1);
  withLogFields({ character: "ada" }, () => { log.warn("shore: for ada"); });
  await withLogFields({ character: "ada" }, async () => {
    await Promise.resolve();
    await withLogFields({ thread: "main" }, async () => {
      await Promise.resolve();
      log.error("shore: in main", { at: 2 });
    });
  });
  log.info("shore: after");
  expect(lines).toEqual([
    ["info", ["shore: outside", 1]],
    ["warn", ["[ada]", "shore: for ada"]],
    ["error", ["[ada/main]", "shore: in main", { at: 2 }]],
    ["info", ["shore: after"]],
  ]);
});

test("in JSON a line is one object with the time, level, fields and the formatted message", () => {
  const { out, lines } = sink();
  const log = createLogger(() => ({ level: "debug", json: true }), out, NOW);
  log.debug("shore: plain");
  withLogFields({ character: "ada", thread: "side" }, () => { log.warn("shore: %d turns failed:", 2, new Error("boom")); });
  expect(lines.map(([level]) => level)).toEqual(["debug", "warn"]);
  const [plain, failed] = lines.map(([, args]) => JSON.parse(String(args[0])) as Record<string, unknown>);
  expect(plain).toEqual({ time: "2026-12-05T10:00:00.000Z", level: "debug", message: "shore: plain" });
  expect(failed).toMatchObject({ time: "2026-12-05T10:00:00.000Z", level: "warn", character: "ada", thread: "side" });
  expect(String(failed?.["message"])).toStartWith("shore: 2 turns failed: Error: boom");
  expect(lines.every(([, args]) => args.length === 1)).toBe(true);
});

test("an unknown level is said once, as a warning, and info is used, and said again if it changes", () => {
  const { out, lines } = sink();
  const env: Record<string, string> = { SHORE_LOG_LEVEL: "loud" };
  const log = createLogger(() => logSettings(env), out);
  log.debug("hidden"); log.info("shown"); log.info("again");
  env["SHORE_LOG_LEVEL"] = "warn";
  log.info("quiet now"); log.warn("still said");
  env["SHORE_LOG_LEVEL"] = "louder";
  log.info("info again");
  expect(lines).toEqual([
    ["warn", ["shore: SHORE_LOG_LEVEL=loud isn't debug, info, warn or error, so Shore logs at info"]],
    ["info", ["shown"]],
    ["info", ["again"]],
    ["warn", ["still said"]],
    ["warn", ["shore: SHORE_LOG_LEVEL=louder isn't debug, info, warn or error, so Shore logs at info"]],
    ["info", ["info again"]],
  ]);
});

test("a structured line is its level, message and values on stderr, or an object in JSON, and obeys the level", () => {
  const text = sink();
  const settings = { level: "warn" as LogLevel, json: false };
  const log = createLogger(() => settings, text.out, NOW);
  log.log("info", "Listening", { origin: "http://127.0.0.1:1" });
  log.log("warn", "Shutdown step timed out", { step: "web", timeout_ms: 5 });
  log.log("error", "Daemon stopped");
  withLogFields({ character: "ada" }, () => { log.log("warn", "Seeding failed"); });
  settings.level = "info";
  log.log("info", "Listening", { origin: "http://127.0.0.1:1" });
  expect(text.lines).toEqual([
    ["error", ["WARN Shutdown step timed out step=web timeout_ms=5"]],
    ["error", ["ERROR Daemon stopped"]],
    ["error", ["[ada]", "WARN Seeding failed"]],
    ["error", ["INFO Listening origin=http://127.0.0.1:1"]],
  ]);
  const json = sink();
  const structured = createLogger(() => ({ level: "info", json: true }), json.out, NOW);
  withLogFields({ character: "ada", thread: "main" }, () => { structured.log("warn", "Shutdown step failed", { step: "web" }); });
  structured.log("info", "Daemon shut down cleanly");
  expect(json.lines.map(([level, args]) => [level, JSON.parse(String(args[0])) as unknown])).toEqual([
    ["warn", { time: "2026-12-05T10:00:00.000Z", level: "warn", character: "ada", thread: "main", message: "Shutdown step failed", step: "web" }],
    ["info", { time: "2026-12-05T10:00:00.000Z", level: "info", message: "Daemon shut down cleanly" }],
  ]);
});
