// Minimal structured logger (F2, §14.5). One JSON object per line on stdout/stderr, with the
// correlation id when there is one. Callers must never pass passwords, tokens, secrets, file
// content or IP addresses (§14.5 "operational logs"); this logger does not try to scrub them.
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';
type Fields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
  child(fields: Fields): Logger;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/** Turns an unknown thrown value into loggable fields (message and stack, nothing else). */
export const errorFields = (error: unknown): Fields =>
  error instanceof Error
    ? { error: error.message, errorName: error.name, stack: error.stack }
    : { error: String(error) };

export const createLogger = (level: LogLevel, base: Fields = {}): Logger => {
  const write = (at: Exclude<LogLevel, 'silent'>, message: string, fields?: Fields) => {
    if (RANK[at] < RANK[level]) return;
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level: at,
      message,
      ...base,
      ...fields,
    });
    if (at === 'error' || at === 'warn') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  };
  return {
    debug: (message, fields) => {
      write('debug', message, fields);
    },
    info: (message, fields) => {
      write('info', message, fields);
    },
    warn: (message, fields) => {
      write('warn', message, fields);
    },
    error: (message, fields) => {
      write('error', message, fields);
    },
    child: (fields) => createLogger(level, { ...base, ...fields }),
  };
};
