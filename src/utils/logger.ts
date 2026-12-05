import pino from "pino";
import { redactDeep, redactSecrets } from "./redact.js";

// Options use environment variables directly: this avoids the async config
// initialization issue. Exported for tests.
export const loggerOptions: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL || "info",
  transport:
    process.env.NODE_ENV === "development"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        }
      : undefined,
  formatters: {
    level: (label) => {
      return { level: label };
    },
    // Every string in the logged object goes through the secret filter.
    log: (object) => redactDeep(object),
  },
  hooks: {
    // The message and its format arguments go through the same filter.
    logMethod(args, method) {
      const cleaned = args.map((arg) => (typeof arg === "string" ? redactSecrets(arg) : redactDeep(arg)));
      method.apply(this, cleaned as Parameters<typeof method>);
    },
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

export const logger = pino(loggerOptions);

// Create component-specific loggers
export function getComponentLogger(component: string) {
  return logger.child({ component });
}
