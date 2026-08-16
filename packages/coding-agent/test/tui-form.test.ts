import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  Form,
  type FormFieldDefinition,
  type FormSubmitContext,
  type FormTheme,
  type FormValues,
} from "../src/core/tui/form.ts";

const identityTheme: FormTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
  label: (text) => text,
  value: (text) => text,
  fieldDescription: (text) => text,
  error: (text) => text,
  action: (text) => text,
  legend: (text) => text,
};

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: (): void => settle?.() };
}

describe("core/tui Form", () => {
  it("collects typed text, choice, boolean, and confirm values", async () => {
    const fields = [
      {
        kind: "text",
        key: "name",
        label: "name",
        description: "display name",
        initialValue: "",
      },
      {
        kind: "choice",
        key: "retries",
        label: "retries",
        description: "retry budget",
        initialValue: 1,
        choices: [
          { value: 1, label: "one" },
          { value: 2, label: "two" },
        ],
      },
      {
        kind: "boolean",
        key: "images",
        label: "images",
        initialValue: false,
      },
      {
        kind: "confirm",
        key: "ready",
        label: "ready",
        initialValue: true,
      },
    ] as const satisfies readonly FormFieldDefinition[];
    const onSubmit = vi.fn<(values: FormValues<typeof fields>) => void>();
    const form = new Form({ fields, theme: identityTheme, onSubmit });

    form.handleInput("Ada");
    form.handleInput("\r");
    form.handleInput("\x1b[B");
    form.handleInput("\r");
    form.handleInput("\x1b[A");
    form.handleInput("\r");
    form.handleInput("\r");

    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        { name: "Ada", retries: 2, images: true, ready: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    expect(form.dirty).toBe(true);
  });

  it("blocks advance and submit with inline validation", async () => {
    const onSubmit = vi.fn<() => void>();
    const fields = [
      {
        kind: "text",
        key: "name",
        label: "name",
        initialValue: "",
        validate(value: string): string | undefined {
          return value.trim() === "" ? "name is required" : undefined;
        },
      },
    ] as const;
    const form = new Form({ fields, theme: identityTheme, onSubmit });

    form.handleInput("\r");

    expect(form.getFieldIssue("name")).toBe("name is required");
    expect(form.renderViewport(30, 4).join("\n")).toContain("name is required");
    expect(onSubmit).not.toHaveBeenCalled();

    form.handleInput("sypi");
    form.handleInput("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  });

  it("cycles focus in both directions and cancels exactly once", () => {
    const fields = [
      { kind: "text", key: "first", label: "first", initialValue: "" },
      { kind: "boolean", key: "second", label: "second", initialValue: false },
      { kind: "confirm", key: "third", label: "third", initialValue: false },
    ] as const;
    const onCancel = vi.fn<() => void>();
    const form = new Form({ fields, theme: identityTheme, onCancel });

    expect(form.focusedKey).toBe("first");
    form.handleInput("\t");
    expect(form.focusedKey).toBe("second");
    form.handleInput("\x1b[Z");
    expect(form.focusedKey).toBe("first");
    form.handleInput("\x1b[Z");
    expect(form.focusedKey).toBe("third");

    form.inputLayer.handleInput({ type: "key", data: "\x1b" });
    form.handleInput("\x1b");
    expect(onCancel).toHaveBeenCalledOnce();
    expect(form.cancelClaim.isActive()).toBe(false);
  });

  it("focuses fields and selects or submits through rendered pointer regions", async () => {
    const fields = [
      { kind: "text", key: "name", label: "name", initialValue: "sypi" },
      {
        kind: "choice",
        key: "mode",
        label: "mode",
        initialValue: "safe",
        choices: [
          { value: "safe", label: "safe" },
          { value: "fast", label: "fast" },
        ],
      },
    ] as const;
    const onSubmit = vi.fn<(values: FormValues<typeof fields>) => void>();
    const form = new Form({ fields, theme: identityTheme, onSubmit });
    let regions: RenderedRegion[] = [];

    form.render(50, regionsInto(regions));
    regions
      .find((region) => region.id === "form-field-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(form.focusedKey).toBe("mode");

    regions = [];
    form.render(50, regionsInto(regions));
    regions
      .find((region) => region.id === "form-choice-1-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await vi.waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({ name: "sypi", mode: "fast" }, expect.anything()),
    );

    const submit = vi.fn<() => void>();
    const clickable = new Form({ fields: [] as const, theme: identityTheme, onSubmit: submit });
    regions = [];
    clickable.render(30, regionsInto(regions));
    regions
      .find((region) => region.id === "form-submit")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
  });

  it("advertises pointer focus in its footer legend", () => {
    const fields = [{ kind: "text", key: "name", label: "name", initialValue: "sypi" }] as const;
    const form = new Form({ fields, theme: identityTheme });

    expect(form.render(80).join("\n")).toContain("click fields");
    expect(form.render(20).join("\n")).toContain("click");
  });

  it("keeps focused content and pointer regions safe across narrow resizes", () => {
    const fields = [
      {
        kind: "text",
        key: "long-name",
        label: "a label wider than the narrow terminal",
        description: "a long description that must wrap without overflowing the terminal width",
        initialValue: "a value that also needs truncation",
      },
      {
        kind: "boolean",
        key: "enabled",
        label: "enabled",
        description: "whether the behavior is enabled",
        initialValue: false,
      },
    ] as const;
    const form = new Form({ fields, theme: identityTheme });
    form.handleInput("\t");

    for (const [width, rows] of [
      [1, 1],
      [7, 2],
      [20, 3],
      [80, 6],
    ] as const) {
      const regions: RenderedRegion[] = [];
      const lines = form.renderViewport(width, rows, regionsInto(regions));
      expect(lines.length).toBeLessThanOrEqual(rows);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(regions.every((region) => region.row >= 0 && region.row < rows)).toBe(true);
    }
    expect(form.focusedKey).toBe("enabled");
  });

  it("reports deterministic empty and invalid choice states", async () => {
    const emptySubmit = vi.fn<(values: Readonly<Record<string, never>>) => void>();
    const empty = new Form({
      fields: [] as const,
      theme: identityTheme,
      emptyState: "nothing to configure",
      onSubmit: emptySubmit,
    });

    expect(empty.render(30).join("\n")).toContain("nothing to configure");
    empty.handleInput("\r");
    await vi.waitFor(() => expect(emptySubmit).toHaveBeenCalledWith({}, expect.anything()));

    const invalid = new Form({
      fields: [
        {
          kind: "choice",
          key: "target",
          label: "target",
          initialValue: "missing",
          choices: [],
        },
      ] as const,
      theme: identityTheme,
    });
    invalid.handleInput("\r");
    expect(invalid.getFieldIssue("target")).toBe("no options available");
    expect(invalid.render(30).join("\n")).toContain("no options available");
  });

  it("surfaces async submit failures and permits a retry", async () => {
    let attempts = 0;
    const form = new Form({
      fields: [{ kind: "text", key: "name", label: "name", initialValue: "sypi" }] as const,
      theme: identityTheme,
      onSubmit: (): void => {
        attempts += 1;
        if (attempts === 1) throw new Error("save failed");
      },
    });

    await expect(form.submit()).resolves.toBe(false);
    expect(form.render(30).join("\n")).toContain("save failed");
    await expect(form.submit()).resolves.toBe(true);
    expect(attempts).toBe(2);
  });

  it("aborts one in-flight submit and disposes idempotently", async () => {
    const pending = deferred();
    let submitSignal: AbortSignal | undefined;
    const onCancel = vi.fn<() => void>();
    const onSubmit = vi.fn<
      (_values: Readonly<{ name: string }>, context: FormSubmitContext) => Promise<void>
    >((_values, context): Promise<void> => {
      submitSignal = context.signal;
      return pending.promise;
    });
    const form = new Form({
      fields: [{ kind: "text", key: "name", label: "name", initialValue: "sypi" }] as const,
      theme: identityTheme,
      onSubmit,
      onCancel,
    });

    const first = form.submit();
    await expect(form.submit()).resolves.toBe(false);
    expect(form.submitting).toBe(true);
    expect(onSubmit).toHaveBeenCalledOnce();

    form.dispose();
    form.dispose();
    expect(submitSignal?.aborted).toBe(true);
    form.handleInput("\x1b");
    expect(onCancel).not.toHaveBeenCalled();

    pending.resolve();
    await expect(first).resolves.toBe(false);
  });
});
