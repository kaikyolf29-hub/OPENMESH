import { redact } from "./redact.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFormat = "pretty" | "json";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  time: string;
  level: LogLevel;
  msg: string;
  [field: string]: unknown;
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  /** Returns a logger that adds `fields` to every record. */
  child(fields: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  format?: LogFormat;
  /** Where formatted lines go. Defaults to stderr, so stdout stays free for CLI output. */
  sink?: (line: string) => void;
  /** Clock, for tests. */
  now?: () => Date;
}

function defaultSink(line: string): void {
  // Internal debug log, English only by design (AGENTS.md section 6). i18n-ignore
  process.stderr.write(`${line}\n`);
}

function formatPretty(record: LogRecord): string {
  const { time, level, msg, ...rest } = record;
  const extras = Object.entries(rest)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
  return `${time} ${level.toUpperCase().padEnd(5)} ${msg}${extras ? ` ${extras}` : ""}`;
}

/**
 * Structured logger. Every record (message and fields) goes through the secret redactor before
 * it is formatted, so a key can never reach the output even if a caller passes it by mistake.
 */
export function createLogger(options: LoggerOptions = {}, bound: Record<string, unknown> = {}): Logger {
  const minLevel = LEVEL_ORDER[options.level ?? "info"];
  const format = options.format ?? "pretty";
  const sink = options.sink ?? defaultSink;
  const now = options.now ?? (() => new Date());

  const write = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
    if (LEVEL_ORDER[level] < minLevel) return;
    const safe = redact({ ...bound, ...fields }) as Record<string, unknown>;
    const record: LogRecord = { time: now().toISOString(), level, msg: redact(msg) as string, ...safe };
    try {
      sink(format === "json" ? JSON.stringify(record) : formatPretty(record));
    } catch {
      // Logging must never break a request.
    }
  };

  return {
    debug: (msg, fields) => write("debug", msg, fields),
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
    child: (fields) => createLogger(options, { ...bound, ...fields }),
  };
}

/** Logger that drops everything (tests, embedding). */
export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
};
