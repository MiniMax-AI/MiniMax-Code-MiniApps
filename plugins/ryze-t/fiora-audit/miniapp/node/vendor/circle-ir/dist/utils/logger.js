/**
 * Centralized logging module with dependency injection.
 *
 * By default uses a simple console-based logger (zero dependencies).
 * Consumers can inject a custom logger (e.g. pino) via setLogger().
 *
 * Usage:
 *   import { logger } from './utils/logger.js';
 *   logger.info('Processing file', { file: 'test.java' });
 *   logger.error('Failed to parse', { error: err.message });
 *
 * Injecting a custom logger (e.g. pino):
 *   import pino from 'pino';
 *   import { setLogger } from 'circle-ir';
 *   setLogger(pino({ level: 'debug' }));
 *
 * Log Levels (in order of severity):
 *   - trace: Very detailed debugging
 *   - debug: Debugging information
 *   - info: General information
 *   - warn: Warnings
 *   - error: Errors
 *   - fatal: Fatal errors
 *   - silent: No logging (default in 3.89.1+ — keeps stdout clean for
 *     consumers piping JSON/SARIF output; opt in via setLogLevel() or,
 *     in the CLI, the `--log-level` flag / `COGNIUM_LOG_LEVEL` env var)
 *
 * IMPORTANT (3.89.1+): All log calls write to **stderr** (via
 * `console.error` / `console.warn` / `console.debug`). They never touch
 * stdout. This is required so CLI consumers can pipe `--format json` or
 * `--format sarif` output to downstream tooling without corruption.
 */
const LOG_LEVELS = {
    trace: 0,
    debug: 1,
    info: 2,
    warn: 3,
    error: 4,
    fatal: 5,
    silent: 6,
};
let currentLevel = 'silent';
let customLogger = null;
function shouldLog(level) {
    return LOG_LEVELS[level] >= LOG_LEVELS[currentLevel];
}
/**
 * Configure the logger. Should be called early in application startup.
 */
export function configureLogger(config) {
    if (config.level) {
        currentLevel = config.level;
    }
}
/**
 * Inject a custom logger implementation (e.g. pino).
 * The custom logger receives all log calls regardless of level filtering —
 * it is expected to handle its own level filtering.
 */
export function setLogger(instance) {
    customLogger = instance;
}
/**
 * Set the log level dynamically
 */
export function setLogLevel(level) {
    currentLevel = level;
}
/**
 * Get the current log level
 */
export function getLogLevel() {
    return currentLevel;
}
/**
 * The main logger instance.
 * Use this for all logging throughout the application.
 */
export const logger = {
    trace: (msg, obj) => {
        if (customLogger) {
            customLogger.trace(msg, obj);
            return;
        }
        if (shouldLog('trace'))
            console.debug(obj ? `[TRACE] ${msg} ${JSON.stringify(obj)}` : `[TRACE] ${msg}`);
    },
    debug: (msg, obj) => {
        if (customLogger) {
            customLogger.debug(msg, obj);
            return;
        }
        if (shouldLog('debug'))
            console.debug(obj ? `[DEBUG] ${msg} ${JSON.stringify(obj)}` : `[DEBUG] ${msg}`);
    },
    info: (msg, obj) => {
        if (customLogger) {
            customLogger.info(msg, obj);
            return;
        }
        if (shouldLog('info'))
            console.error(obj ? `[INFO] ${msg} ${JSON.stringify(obj)}` : `[INFO] ${msg}`);
    },
    warn: (msg, obj) => {
        if (customLogger) {
            customLogger.warn(msg, obj);
            return;
        }
        if (shouldLog('warn'))
            console.warn(obj ? `[WARN] ${msg} ${JSON.stringify(obj)}` : `[WARN] ${msg}`);
    },
    error: (msg, obj) => {
        if (customLogger) {
            customLogger.error(msg, obj);
            return;
        }
        if (shouldLog('error'))
            console.error(obj ? `[ERROR] ${msg} ${JSON.stringify(obj)}` : `[ERROR] ${msg}`);
    },
    fatal: (msg, obj) => {
        if (customLogger) {
            customLogger.fatal(msg, obj);
            return;
        }
        if (shouldLog('fatal'))
            console.error(obj ? `[FATAL] ${msg} ${JSON.stringify(obj)}` : `[FATAL] ${msg}`);
    },
    isLevelEnabled: (level) => {
        return shouldLog(level);
    },
};
//# sourceMappingURL=logger.js.map