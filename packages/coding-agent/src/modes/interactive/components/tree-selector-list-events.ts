export function runTreeCallback(
  callback: () => void | Promise<void>,
  onError: ((error: unknown) => void) | undefined,
): void {
  try {
    void Promise.resolve(callback()).catch((error: unknown) => onError?.(error));
  } catch (error: unknown) {
    onError?.(error);
  }
}
