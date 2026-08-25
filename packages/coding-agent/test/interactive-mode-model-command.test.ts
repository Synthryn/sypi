import type { Api, Model } from "@synthryn/sypi-ai/compat";
import { describe, expect, test } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type FakeInteractiveMode = {
  session: {
    modelRuntime: {
      refresh: () => Promise<void>;
      getAvailable: () => Promise<Model<Api>[]>;
    };
  };
  showError(message: string): void;
  showModelSelector(searchTerm?: string): void;
  findExactModelMatch(
    this: FakeInteractiveMode,
    searchTerm: string,
  ): Promise<{ model: Model<Api> | undefined; refreshError?: string }>;
  getModelCandidates(
    this: FakeInteractiveMode,
  ): Promise<{ models: Model<Api>[]; refreshError?: string }>;
};

const modelPrototype = InteractiveMode.prototype as unknown as {
  handleModelCommand(this: FakeInteractiveMode, searchTerm?: string): Promise<void>;
  findExactModelMatch: FakeInteractiveMode["findExactModelMatch"];
  getModelCandidates: FakeInteractiveMode["getModelCandidates"];
};

function createFakeThis(refresh: () => Promise<void>): {
  fakeThis: FakeInteractiveMode;
  errors: string[];
  selectorCalls: Array<string | undefined>;
} {
  const errors: string[] = [];
  const selectorCalls: Array<string | undefined> = [];
  const fakeThis: FakeInteractiveMode = {
    session: { modelRuntime: { refresh, getAvailable: async () => [] } },
    showError: (message) => errors.push(message),
    showModelSelector: (searchTerm) => selectorCalls.push(searchTerm),
    findExactModelMatch(searchTerm) {
      return modelPrototype.findExactModelMatch.call(this, searchTerm);
    },
    getModelCandidates() {
      return modelPrototype.getModelCandidates.call(this);
    },
  };
  return { fakeThis, errors, selectorCalls };
}

describe("InteractiveMode.handleModelCommand", () => {
  test("surfaces a model-catalog refresh failure instead of opening an empty-looking picker", async () => {
    const { fakeThis, errors, selectorCalls } = createFakeThis(async () => {
      throw new Error("model catalog unreachable");
    });

    await modelPrototype.handleModelCommand.call(fakeThis, "haiku");

    expect(errors).toEqual(["model catalog unreachable"]);
    expect(selectorCalls).toEqual(["haiku"]);
  });

  test("opens the picker with no error when refresh succeeds but nothing matches", async () => {
    const { fakeThis, errors, selectorCalls } = createFakeThis(async () => {});

    await modelPrototype.handleModelCommand.call(fakeThis, "nonexistent-model");

    expect(errors).toEqual([]);
    expect(selectorCalls).toEqual(["nonexistent-model"]);
  });
});
