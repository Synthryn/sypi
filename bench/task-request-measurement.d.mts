export interface TaskRequest {
  readonly id: string;
  readonly kind: "task" | "auxiliary";
  readonly outcome: "success" | "failure";
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly retryOf: string | null;
}
export function createTaskCostFixture(): {
  requests: TaskRequest[];
  respond<T>(
    round: number,
    response: (usage: { input_tokens: number; output_tokens: number }) => T,
  ): Promise<T>;
};
export function summarizeTaskRequests(
  observations: readonly TaskRequest[],
  outcome: "success" | "failure",
): {
  requests: number;
  failed: number;
  auxiliary: number;
  retries: number;
  inputTokens: number;
  outputTokens: number;
  outcome: "success" | "failure";
  monetaryCost: "unknown";
};
