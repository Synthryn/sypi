import {
  frameCard,
  hstack,
  Picker,
  Tabs,
  type BoundTheme,
  type PickerItem,
  type PickerTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  clampLines,
  getKeybindings,
  type Component,
  type RenderContext,
  type TuiInputLayer,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { sanitizePromptText } from "./model.ts";

export type RefineHomeAction = "draft" | "model";
export type RefineReviewAction = "accept" | "edit" | "retry" | "keep";

export const HOME_HINT = "up/down move · enter/click select · q/esc close";
export const REVIEW_HINT =
  "up/down move · enter/click choose · left/right/tab compare · a accept · e edit · r retry · q/esc keep";

export interface ReviewContent {
  readonly original: string;
  readonly rewrite: string;
  readonly model: string;
  readonly usage: string;
  readonly missing: readonly string[];
}

function pickerTheme(theme: BoundTheme): PickerTheme {
  return {
    selectedPrefix: (text) => theme.fg("accent", text),
    selectedText: (text) => theme.fg("accent", text),
    description: (text) => theme.fg("muted", text),
    scrollInfo: (text) => theme.fg("muted", text),
    noMatch: (text) => theme.fg("muted", text),
    emptyState: (text) => theme.fg("muted", text),
  };
}

export function createHomeBoard(
  theme: BoundTheme,
  done: (action: RefineHomeAction | undefined) => void,
): Component {
  const items = [
    {
      value: "draft",
      label: "refine a draft",
      description: "write or paste text, then review the rewrite",
    },
    {
      value: "model",
      label: "choose model",
      description: "use the session model or pin a configured model",
    },
  ] satisfies readonly PickerItem<RefineHomeAction>[];
  return new Picker<RefineHomeAction>({
    items,
    theme: pickerTheme(theme),
    layout: {
      minPrimaryColumnWidth: 18,
      maxPrimaryColumnWidth: 32,
      regionIdPrefix: "refine-home",
    },
    maxVisibleRows: 2,
    legend: false,
    onSelect: ({ value }): void => done(value),
    onCancel: (): void => done(undefined),
  });
}

function previewLines(value: string, width: number, limit = 7): string[] {
  const wrapped = sanitizePromptText(value)
    .split(/\r?\n/u)
    .flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width))));
  if (wrapped.length <= limit) return wrapped;
  return [
    ...wrapped.slice(0, Math.max(1, limit - 1)),
    `… ${wrapped.length - limit + 1} more lines`,
  ];
}

function comparison(
  content: ReviewContent,
  width: number,
  theme: BoundTheme,
  tabs: Tabs,
  context?: RenderContext,
): string[] {
  const cardFor =
    (title: string, value: string) =>
    (cardWidth: number): string[] =>
      frameCard(
        theme.fg("accent", theme.bold(title)),
        previewLines(value, Math.max(1, cardWidth - 4)).map((line) => theme.fg("text", line)),
        undefined,
        cardWidth,
        theme.fg,
      );
  if (width >= 72) {
    return hstack(
      [
        { child: cardFor("original", content.original), size: "grow" },
        { child: cardFor("rewrite", content.rewrite), size: "grow" },
      ],
      { gap: 1 },
    )(width);
  }
  return tabs.render(width, context);
}

export function createReviewBoard(
  content: ReviewContent,
  theme: BoundTheme,
  requestRender: () => void,
  done: (action: RefineReviewAction) => void,
): Component {
  const issueCount = content.missing.length;
  const items = [
    {
      value: "accept",
      label: issueCount === 0 ? "use rewrite" : "use rewrite anyway",
      description:
        issueCount === 0 ? "place it in the prompt editor" : `${issueCount} exact anchors missing`,
    },
    { value: "edit", label: "edit rewrite", description: "adjust it before another review" },
    { value: "retry", label: "retry", description: "make one more bounded model call" },
    { value: "keep", label: "keep original", description: "restore the draft unchanged" },
  ] satisfies readonly PickerItem<RefineReviewAction>[];
  const picker = new Picker<RefineReviewAction>({
    items,
    selectedValue: issueCount > 0 ? "edit" : "accept",
    theme: pickerTheme(theme),
    layout: {
      minPrimaryColumnWidth: 18,
      maxPrimaryColumnWidth: 30,
      regionIdPrefix: "refine-review",
    },
    maxVisibleRows: 4,
    legend: false,
    onSelect: ({ value }): void => done(value),
    onCancel: (): void => done("keep"),
  });

  const pane = (label: string, value: string) => ({
    label,
    valid: true,
    body: (width: number): string[] =>
      frameCard(
        theme.fg("accent", theme.bold(label)),
        previewLines(value, Math.max(1, width - 4)).map((line) => theme.fg("text", line)),
        undefined,
        width,
        theme.fg,
      ),
  });
  const tabs = new Tabs([pane("original", content.original), pane("rewrite", content.rewrite)], {
    theme,
    showLegend: false,
    pointerPrefix: "refine-preview",
  });
  tabs.setActive(1);
  let narrow = true;

  const handleKey = (data: string): void => {
    const keybindings = getKeybindings();
    if (data === "a") done("accept");
    else if (data === "e") done("edit");
    else if (data === "r") done("retry");
    else if (data === "q" || keybindings.matches(data, "tui.select.cancel")) done("keep");
    else if (narrow && tabs.handleInput(data) === "moved") requestRender();
    else picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: picker.inputLayer.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") handleKey(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };

  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    handleInput: handleKey,
    invalidate(): void {
      picker.invalidate();
    },
    render(width: number, context?: RenderContext): string[] {
      narrow = width < 72;
      const exact =
        issueCount === 0
          ? theme.fg("success", "exact anchors preserved")
          : theme.fg(
              "warning",
              sanitizePromptText(
                `${issueCount} exact anchor${issueCount === 1 ? "" : "s"} missing: ${content.missing.slice(0, 3).join(", ")}${issueCount > 3 ? "…" : ""}`,
              ),
            );
      const header = [
        theme.fg("muted", sanitizePromptText(`${content.model} · ${content.usage}`)),
        ...wrapTextWithAnsi(exact, Math.max(1, width)),
        "",
      ];
      const actions = picker.render(width, context?.offset(header.length));
      const previewOffset = header.length + actions.length + 1;
      return clampLines(
        [
          ...header,
          ...actions,
          "",
          ...comparison(content, width, theme, tabs, context?.offset(previewOffset)),
        ],
        width,
      );
    },
  };
}
