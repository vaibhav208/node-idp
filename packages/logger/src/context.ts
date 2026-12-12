import { AsyncLocalStorage } from 'node:async_hooks';

/** Fields added to every log line inside withLogContext (request ID, correlation ID, ...). */
export type LogContext = Readonly<Record<string, string | number | boolean>>;

const storage = new AsyncLocalStorage<LogContext>();

/**
 * Run fn with extra log context. Nested calls merge with the outer context,
 * and the context follows async work started inside fn.
 *
 * @example withLogContext({ requestId }, () => handle(request))
 */
export function withLogContext<T>(context: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...context }, fn);
}

/** The current log context ({} outside withLogContext). */
export function getLogContext(): LogContext {
  return storage.getStore() ?? {};
}
