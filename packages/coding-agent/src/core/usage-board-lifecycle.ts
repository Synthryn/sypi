/** Refresh state owned by package-backed usage boards. */
export interface UsageBoardLifecycleOptions<T> {
  readonly initial: T;
  readonly refresh: () => Promise<T>;
  readonly requestRender: () => void;
  readonly onRefreshed?: (value: T) => void;
}

export interface UsageBoardLifecycle<T> {
  current(): T;
  isRefreshing(): boolean;
  refreshError(): string | undefined;
  refresh(): Promise<void> | undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Keep async refresh state outside a board component so every package consumer
 * repaints consistently while a refresh is pending or has failed.
 */
export function createUsageBoardLifecycle<T>(
  options: UsageBoardLifecycleOptions<T>,
): UsageBoardLifecycle<T> {
  let value = options.initial;
  let refreshing = false;
  let failure: string | undefined;

  return {
    current: () => value,
    isRefreshing: () => refreshing,
    refreshError: () => failure,
    refresh: () => {
      if (refreshing) return undefined;
      refreshing = true;
      failure = undefined;
      options.requestRender();
      return (async () => {
        try {
          const next = await options.refresh();
          value = next;
          options.onRefreshed?.(next);
        } catch (error: unknown) {
          failure = errorText(error);
        } finally {
          refreshing = false;
          options.requestRender();
        }
      })();
    },
  };
}
