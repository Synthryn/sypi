import { type Api, type Model, modelsAreEqual } from "@synthryn/sypi-ai";

import type { ModelItem } from "./model-selector-workspace.ts";

export const MODEL_SPLIT_MIN_WIDTH = 72;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type ModelSelectionResult = boolean | void | Promise<boolean | void>;

export class ModelPaneController {
  private readonly routeInput: (data: string) => void;

  constructor(routeInput: (data: string) => void) {
    this.routeInput = routeInput;
  }

  render(): string[] {
    return [];
  }

  handleInput(data: string): void {
    this.routeInput(data);
  }

  invalidate(): void {}
}

export function sortModelItems(
  models: readonly ModelItem[],
  currentModel: Model<Api> | undefined,
): ModelItem[] {
  const sorted = [...models];
  sorted.sort((a, b) => {
    const aIsCurrent = modelsAreEqual(currentModel, a.model);
    const bIsCurrent = modelsAreEqual(currentModel, b.model);
    if (aIsCurrent && !bIsCurrent) return -1;
    if (!aIsCurrent && bIsCurrent) return 1;
    return a.provider.localeCompare(b.provider);
  });
  return sorted;
}
