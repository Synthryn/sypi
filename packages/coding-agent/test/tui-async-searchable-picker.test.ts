import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AsyncSearchablePicker,
  type AsyncSearchablePickerOptions,
} from "../src/core/tui/async-searchable-picker.ts";
import { AsyncStateView } from "../src/core/tui/async-state.ts";
import type { PickerItem, PickerSelection } from "../src/core/tui/picker.ts";
import { SearchablePicker } from "../src/core/tui/searchable-picker.ts";

const ALPHA = { value: "alpha", label: "Alpha", description: "first choice" } as const;
const BETA = { value: "beta", label: "Beta", description: "second choice" } as const;
const GAMMA = { value: "gamma", label: "Gamma", description: "third choice" } as const;
const ITEMS = [ALPHA, BETA, GAMMA] as const satisfies readonly PickerItem<string>[];

const theme = {
  selectedPrefix: (text: string): string => text,
  selectedText: (text: string): string => text,
  description: (text: string): string => text,
  scrollInfo: (text: string): string => text,
  noMatch: (text: string): string => text,
  match: (text: string): string => `[[${text}]]`,
};

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
} {
  let resolveValue: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolveValue = resolve;
  });
  return { promise, resolve: (value) => resolveValue?.(value) };
}

function regionsInto(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (rows, columns = 0): RenderContext =>
      regionsInto(regions, row + rows, column + columns),
  };
}

function createPicker(
  overrides: Partial<AsyncSearchablePickerOptions<string>> = {},
): AsyncSearchablePicker<string> {
  return new AsyncSearchablePicker<string>({
    items: ITEMS,
    loadItems: async () => ITEMS,
    autoLoad: false,
    theme,
    onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
    onCancel: vi.fn<() => void>(),
    ...overrides,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("core/tui AsyncSearchablePicker", () => {
  it("loads typed items and delegates query filtering to SearchablePicker", async () => {
    const load = deferred<readonly PickerItem<string>[]>();
    const requestRender = vi.fn<() => void>();
    const picker = createPicker({ items: [], loadItems: () => load.promise, requestRender });

    const refresh = picker.refresh();
    expect(picker.currentState).toEqual({ status: "loading" });
    expect(picker.renderViewport(30, 3).join("\n")).toContain("loading options");

    load.resolve(ITEMS);
    await refresh;
    expect(picker.currentState).toEqual({ status: "results", items: ITEMS });
    expect(requestRender).toHaveBeenCalledTimes(2);

    picker.setQuery("et");
    const rendered = picker.renderViewport(40, 5).join("\n");
    expect(picker.getQuery()).toBe("et");
    expect(rendered).toContain("B[[et]]a");
    expect(rendered).not.toContain("Alpha");
    expect(rendered).not.toContain("Gamma");
    expect(requestRender).toHaveBeenCalledTimes(3);
  });

  it("forwards custom query matching across refresh and disposal", async () => {
    const matchesQuery = vi.fn<
      (item: PickerItem<string>, query: string, sourceIndex: number) => boolean
    >((item: PickerItem<string>, query: string, sourceIndex: number): boolean =>
      `${item.label} ${item.description ?? ""} ${sourceIndex}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
    const picker = createPicker({ items: [], matchesQuery, loadItems: async () => ITEMS });

    await picker.refresh();
    picker.setQuery("third choice 2");
    const lines = picker.renderViewport(13, 5);
    expect(lines.join("\n")).toContain("Gamma");
    expect(lines.join("\n")).not.toContain("Alpha");
    expect(matchesQuery).toHaveBeenCalledWith(GAMMA, "third choice 2", 2);
    expect(lines.every((line) => visibleWidth(line) <= 13)).toBe(true);

    const callsBeforeDispose = matchesQuery.mock.calls.length;
    picker.dispose();
    picker.setQuery("alpha");
    picker.setItems([ALPHA]);
    expect(matchesQuery).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it("aborts superseded loads and ignores their stale results", async () => {
    const requests: Array<ReturnType<typeof deferred<readonly PickerItem<string>[]>>> = [];
    const signals: AbortSignal[] = [];
    const requestRender = vi.fn<() => void>();
    const picker = createPicker({
      items: [],
      requestRender,
      loadItems: ({ signal }) => {
        const request = deferred<readonly PickerItem<string>[]>();
        requests.push(request);
        signals.push(signal);
        return request.promise;
      },
    });

    const first = picker.refresh();
    const second = picker.refresh();
    const firstRequest = requests[0];
    const secondRequest = requests[1];
    if (firstRequest === undefined || secondRequest === undefined) {
      throw new Error("expected two picker loads");
    }
    expect(signals[0]?.aborted).toBe(true);

    secondRequest.resolve([BETA]);
    await second;
    firstRequest.resolve([ALPHA]);
    await first;

    expect(picker.getItems().map((item) => item.value)).toEqual(["beta"]);
    expect(picker.currentState.status).toBe("results");
    expect(requestRender).toHaveBeenCalledTimes(3);
  });

  it("retries and cancels errors through keyboard and pointer actions", async () => {
    let pointerAttempts = 0;
    const pointerCancel = vi.fn<() => void>();
    const pointerPicker = createPicker({
      items: [],
      onCancel: pointerCancel,
      loadItems: async () => {
        pointerAttempts++;
        if (pointerAttempts === 1) throw new Error("catalog unavailable");
        return ITEMS;
      },
    });
    await pointerPicker.refresh();
    expect(pointerPicker.currentState).toEqual({
      status: "error",
      message: "catalog unavailable",
    });
    const pointerRegions: RenderedRegion[] = [];
    const errorLines = pointerPicker.renderViewport(30, 3, regionsInto(pointerRegions));
    expect(errorLines.join("\n")).toContain("r retry");
    expect(errorLines.join("\n")).toContain("esc cancel");
    expect(pointerRegions.every((region) => region.clickOnly)).toBe(true);
    pointerRegions
      .find((region) => region.id === "async-searchable-picker-retry")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await vi.waitFor(() => expect(pointerPicker.currentState.status).toBe("results"));

    let keyboardAttempts = 0;
    const keyboardCancel = vi.fn<() => void>();
    const keyboardPicker = createPicker({
      items: [],
      onCancel: keyboardCancel,
      loadItems: async () => {
        keyboardAttempts++;
        if (keyboardAttempts === 1) throw new Error("try again");
        return ITEMS;
      },
    });
    await keyboardPicker.refresh();
    keyboardPicker.handleInput("r");
    await vi.waitFor(() => expect(keyboardPicker.currentState.status).toBe("results"));

    const cancelPicker = createPicker({
      items: [],
      onCancel: pointerCancel,
      loadItems: async () => {
        throw new Error("still unavailable");
      },
    });
    await cancelPicker.refresh();
    const cancelRegions: RenderedRegion[] = [];
    cancelPicker.renderViewport(30, 3, regionsInto(cancelRegions));
    cancelRegions
      .find((region) => region.id === "async-searchable-picker-cancel")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    keyboardPicker.handleInput("\x1b");

    expect(pointerCancel).toHaveBeenCalledOnce();
    expect(keyboardCancel).toHaveBeenCalledOnce();
    expect(pointerAttempts).toBe(2);
    expect(keyboardAttempts).toBe(2);
  });

  it("preserves selection through mutable updates and renders responsive details", () => {
    const requestRender = vi.fn<() => void>();
    const onSelect = vi.fn<(selection: PickerSelection<string>) => void>();
    const picker = createPicker({
      selectedValue: "beta",
      requestRender,
      onSelect,
      detailRows: 2,
      renderDetail: (selection) => [
        `detail ${selection.value}`,
        "detail text that is deliberately much wider than a narrow terminal",
      ],
    });

    expect(picker.renderViewport(30, 6).join("\n")).toContain("detail beta");
    picker.handleInput("\x1b[A");
    expect(picker.getSelection()?.value).toBe("alpha");
    expect(picker.renderViewport(30, 6).join("\n")).toContain("detail alpha");

    picker.setItems([GAMMA, ALPHA, BETA]);
    expect(picker.getSelection()).toEqual({ value: "alpha", item: ALPHA, index: 1 });
    picker.updateItems((items) =>
      items.map((item) => ({ ...item, label: `${item.label} updated` })),
    );
    expect(picker.getSelection()?.value).toBe("alpha");
    expect(picker.renderViewport(30, 6).join("\n")).toContain("Alpha updated");

    picker.setItems([]);
    expect(picker.currentState.status).toBe("empty");
    picker.setItems([GAMMA, ALPHA, BETA]);
    expect(picker.getSelection()?.value).toBe("alpha");

    const regions: RenderedRegion[] = [];
    picker.renderViewport(30, 8, regionsInto(regions));
    regions
      .find((region) => region.id === "picker-item-2")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "beta", index: 2 }));

    for (const width of [1, 7, 20, 80]) {
      for (const line of picker.renderViewport(width, 6)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    expect(requestRender).toHaveBeenCalled();
  });

  it("keeps empty refreshes useful without losing the retained query", async () => {
    const picker = createPicker({
      initialQuery: "alp",
      emptyState: "no remote options",
      loadItems: async () => [],
    });

    await picker.refresh();
    expect(picker.currentState).toEqual({ status: "empty", items: [] });
    expect(picker.getQuery()).toBe("alp");
    expect(picker.renderViewport(30, 4).join("\n")).toContain("no remote options");
  });

  it("delegates invalidation, aborts on dispose, and ignores late completion", async () => {
    const pickerInvalidate = vi.spyOn(SearchablePicker.prototype, "invalidate");
    const stateInvalidate = vi.spyOn(AsyncStateView.prototype, "invalidate");
    const pickerDispose = vi.spyOn(SearchablePicker.prototype, "dispose");
    const stateDispose = vi.spyOn(AsyncStateView.prototype, "dispose");
    const load = deferred<readonly PickerItem<string>[]>();
    const signals: AbortSignal[] = [];
    const requestRender = vi.fn<() => void>();
    const picker = createPicker({
      items: [],
      requestRender,
      loadItems: ({ signal }) => {
        signals.push(signal);
        return load.promise;
      },
    });

    picker.invalidate();
    expect(pickerInvalidate).toHaveBeenCalledOnce();
    expect(stateInvalidate).toHaveBeenCalledOnce();
    const refresh = picker.refresh();
    picker.dispose();
    picker.dispose();
    expect(signals[0]?.aborted).toBe(true);
    expect(pickerDispose).toHaveBeenCalledOnce();
    expect(stateDispose).toHaveBeenCalledOnce();

    const rendersBeforeCompletion = requestRender.mock.calls.length;
    load.resolve(ITEMS);
    await refresh;
    expect(requestRender).toHaveBeenCalledTimes(rendersBeforeCompletion);
    expect(picker.getItems()).toEqual([]);
  });
});
