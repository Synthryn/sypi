import { getBuiltinModel } from "@synthryn/sypi-ai/providers/all";
import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import {
  fastModelMarker,
  fastModelPricingNotice,
  isFastModel,
  renderModelSelectorWorkspace,
  type ModelItem,
} from "../src/modes/interactive/components/model-selector-workspace.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const baseModel = getBuiltinModel("openai", "gpt-5.4");
const fastModel = getBuiltinModel("openai", "gpt-5.4-fast");

function item(model: typeof baseModel): ModelItem {
  return { provider: model.provider, id: model.id, model };
}

describe("model selector fast-model warnings", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  it("recognizes metadata and provider-native fast model IDs", () => {
    expect(isFastModel(fastModel)).toBe(true);
    expect(isFastModel(baseModel)).toBe(false);
    expect(isFastModel({ id: "grok-code-fast-1" })).toBe(true);
  });

  it("marks fast models and explains the pricing warning in the detail pane", () => {
    const fastItem = item(fastModel);
    const rendered = renderModelSelectorWorkspace(
      120,
      undefined,
      [],
      {
        allModels: [fastItem],
        filteredModels: [fastItem],
        selectedIndex: 0,
        currentModel: undefined,
        providerIndex: 0,
        paneFocus: "models",
        errorMessage: undefined,
        refreshStatusMessage: "",
        refreshStatusSuccess: false,
        searchText: "",
      },
      {
        setPaneFocus: () => {},
        moveProvider: () => {},
        moveModel: () => {},
        selectProvider: () => {},
        selectModel: () => {},
        activateModel: () => {},
        dismiss: () => {},
      },
    );
    const text = stripAnsi(rendered.join("\n"));

    expect(stripAnsi(fastModelMarker(fastModel))).not.toBe("");
    expect(fastModelPricingNotice(fastModel)).toBeDefined();
    expect(text).toContain("fast pricing may cost more");
  });

  it("defers provider and model row activation until matching release", () => {
    const model = item(baseModel);
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region): void => {
        regions.push(region);
      },
      offset: () => context,
    };

    renderModelSelectorWorkspace(
      120,
      context,
      [],
      {
        allModels: [model],
        filteredModels: [model],
        selectedIndex: 0,
        currentModel: undefined,
        providerIndex: 0,
        paneFocus: "models",
        errorMessage: undefined,
        refreshStatusMessage: "",
        refreshStatusSuccess: false,
        searchText: "",
      },
      {
        setPaneFocus: () => {},
        moveProvider: () => {},
        moveModel: () => {},
        selectProvider: () => {},
        selectModel: () => {},
        activateModel: () => {},
        dismiss: () => {},
      },
    );

    expect(
      regions
        .filter((region) => region.id.startsWith("model-"))
        .every((region) => region.activateOnRelease),
    ).toBe(true);
  });
});
