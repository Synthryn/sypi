/**
 * Reject when `promise` does not settle in `milliseconds`. A test that awaits an event which never
 * arrives otherwise outlives its node:test timeout: the timeout fails the test but cannot cancel
 * the body, so cleanup in `finally` never runs and the process keeps the runtime alive.
 */
export async function withDeadline<T>(
  promise: Promise<T>,
  milliseconds: number,
  description: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${description} did not occur within ${milliseconds} ms`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
