import type { WriterSink, WriterWriteResult } from "./writer.ts";

interface StdioWriterOutput {
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  write(bytes: Uint8Array): boolean;
}

export function createStdioWriter(output: StdioWriterOutput = process.stdout): WriterSink {
  return Object.freeze({
    write: (bytes: Uint8Array, offset: number): WriterWriteResult | Promise<WriterWriteResult> => {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.byteLength) {
        throw new RangeError("stdio writer offset must be within the byte range");
      }
      const remaining = bytes.byteLength - offset;
      if (remaining === 0) return { status: "accepted", acceptedBytes: 0 };
      const drain = waitForDrain(output);
      let accepted: boolean;
      try {
        accepted = output.write(bytes.subarray(offset));
      } catch (cause: unknown) {
        drain.cancel();
        throw cause;
      }
      if (accepted) {
        const failure = drain.failure;
        drain.cancel();
        if (failure !== undefined) throw failure;
        return { status: "accepted", acceptedBytes: remaining };
      }
      return drain.promise.then(() => {
        if (drain.failure !== undefined) throw drain.failure;
        return { status: "accepted", acceptedBytes: remaining };
      });
    },
  });
}

interface DrainWait {
  readonly cancel: () => void;
  readonly failure: Error | undefined;
  readonly promise: Promise<void>;
}

function waitForDrain(output: StdioWriterOutput): DrainWait {
  let settled = false;
  let failure: Error | undefined;
  let resolvePromise: (() => void) | undefined;
  const onDrain = (): void => {
    finish();
  };
  const onError = (cause: unknown): void => {
    finish(cause instanceof Error ? cause : new Error("stdio output failed"));
  };
  const onClose = (): void => {
    finish(new Error("stdio output closed before drain"));
  };
  const finish = (cause?: Error): void => {
    if (settled) return;
    settled = true;
    failure = cause;
    output.removeListener("drain", onDrain);
    output.removeListener("error", onError);
    output.removeListener("close", onClose);
    resolvePromise?.();
  };
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  output.on("drain", onDrain);
  output.on("error", onError);
  output.on("close", onClose);
  return Object.freeze({
    cancel: finish,
    get failure(): Error | undefined {
      return failure;
    },
    promise,
  });
}
