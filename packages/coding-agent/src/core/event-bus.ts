import { EventEmitter } from "node:events";

export interface EventBus {
  emit(channel: string, data: unknown): void;
  on(channel: string, handler: (data: unknown) => void | Promise<void>): () => void;
}

export interface EventBusController extends EventBus {
  clear(): void;
}

export function createEventBus(): EventBusController {
  const emitter = new EventEmitter();
  return {
    emit: (channel, data) => {
      emitter.emit(channel, data);
    },
    on: (channel, handler) => {
      const reportError = (error: unknown): void => {
        process.stderr.write(`Event handler error (${channel}): ${String(error)}\n`);
      };
      const safeHandler = (data: unknown): void => {
        try {
          void Promise.resolve(handler(data)).catch(reportError);
        } catch (error: unknown) {
          reportError(error);
        }
      };
      emitter.on(channel, safeHandler);
      return () => emitter.off(channel, safeHandler);
    },
    clear: () => {
      emitter.removeAllListeners();
    },
  };
}
