import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type EntryLevel = Exclude<LogLevel, "debug">;
export type LogValues = Readonly<Record<string, unknown>>;

export interface LogFields {
  readonly character?: string;
  readonly thread?: string;
}

export interface LogSettings {
  readonly level: LogLevel;
  readonly json: boolean;
  readonly unknownLevel?: string;
}

export type LogSink = Pick<Console, LogLevel>;
export type Logger = Record<LogLevel, (...args: unknown[]) => void> & {
  log: (level: EntryLevel, message: string, values?: LogValues) => void;
};

const fields = new AsyncLocalStorage<LogFields>();

export function withLogFields<T>(added: LogFields, run: () => T): T {
  return fields.run({ ...fields.getStore(), ...added }, run);
}

export function logSettings(env: Readonly<Record<string, string | undefined>>): LogSettings {
  const asked = env["SHORE_LOG_LEVEL"]?.trim().toLowerCase() ?? "";
  const level = LOG_LEVELS.find((known) => known === asked);
  const json = env["SHORE_LOG_FORMAT"]?.trim().toLowerCase() === "json";
  return { level: level ?? "info", json, ...(asked === "" || level !== undefined ? {} : { unknownLevel: asked }) };
}

function label(current: LogFields): string | undefined {
  if (current.character === undefined) return undefined;
  return current.thread === undefined ? `[${current.character}]` : `[${current.character}/${current.thread}]`;
}

export function createLogger(settingsOf: () => LogSettings, sink: LogSink = console, now: () => Date = () => new Date()): Logger {
  let warnedAbout: string | undefined;
  const settled = (level: LogLevel): LogSettings | undefined => {
    const settings = settingsOf();
    if (settings.unknownLevel !== warnedAbout) {
      warnedAbout = settings.unknownLevel;
      if (warnedAbout !== undefined) sink.warn(`shore: SHORE_LOG_LEVEL=${warnedAbout} isn't debug, info, warn or error, so Shore logs at info`);
    }
    return LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(settings.level) ? undefined : settings;
  };
  const json = (level: LogLevel, record: LogValues): void => {
    sink[level](JSON.stringify({ time: now().toISOString(), level, ...fields.getStore(), ...record }));
  };
  const writer = (level: LogLevel) => (...args: unknown[]): void => {
    const settings = settled(level);
    if (settings === undefined) return;
    if (settings.json) {
      json(level, { message: format(...args) });
      return;
    }
    const tag = label(fields.getStore() ?? {});
    sink[level](...(tag === undefined ? args : [tag, ...args]));
  };
  const logger: Logger = {
    debug: writer("debug"), info: writer("info"), warn: writer("warn"), error: writer("error"),
    log: (level, message, values = {}) => {
      const settings = settled(level);
      if (settings === undefined) return;
      if (settings.json) {
        json(level, { message, ...values });
        return;
      }
      logger.error(`${level.toUpperCase()} ${message}${Object.entries(values).map(([key, value]) => ` ${key}=${String(value)}`).join("")}`);
    },
  };
  return logger;
}

export const shoreLog: Logger = createLogger(() => logSettings(process.env));
