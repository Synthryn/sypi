import {
  frameCard,
  hstack,
  Tabs,
  type BoundTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  clampLines,
  getKeybindings,
  SelectList,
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

function reviewAction(value: string): RefineReviewAction {
  switch (value) {
    case "accept":
    case "edit":
    case "retry":
    case "keep":
      return value;
    default:
      return "keep";
  }
}

export function createHomeBoard(
  theme: BoundTheme,
  done: (action: RefineHomeAction | undefined) => void,
): Component {
  const list = new SelectList(
    [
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
    ],
    2,
    {
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
      description: (text) => theme.fg("muted", text),
      scrollInfo: (text) => theme.fg("muted", text),
      noMatch: (text) => theme.fg("muted", text),
    },
    { minPrimaryColumnWidth: 18, maxPrimaryColumnWidth: 32, regionIdPrefix: "refine-home" },
  );
  list.onSelect = (item): void => done(item.value === "model" ? "model" : "draft");
  list.onCancel = (): void => done(undefined);
  return list;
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
  const list = new SelectList(
    [
      {
        value: "accept",
        label: issueCount === 0 ? "use rewrite" : "use rewrite anyway",
        description:
          issueCount === 0
            ? "place it in the prompt editor"
            : `${issueCount} exact anchors missing`,
      },
      { value: "edit", label: "edit rewrite", description: "adjust it before another review" },
      { value: "retry", label: "retry", description: "make one more bounded model call" },
      { value: "keep", label: "keep original", description: "restore the draft unchanged" },
    ],
    4,
    {
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
      description: (text) => theme.fg("muted", text),
      scrollInfo: (text) => theme.fg("muted", text),
      noMatch: (text) => theme.fg("muted", text),
    },
    { minPrimaryColumnWidth: 18, maxPrimaryColumnWidth: 30, regionIdPrefix: "refine-review" },
  );
  if (issueCount > 0) list.setSelectedIndex(1);
  list.onSelect = (item): void => done(reviewAction(item.value));
  list.onCancel = (): void => done("keep");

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
    else list.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: list.inputLayer.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") handleKey(event.data);
      else list.inputLayer.handleInput(event);
    },
  };

  return {
    cancelClaim: list.cancelClaim,
    inputLayer,
    handleInput: handleKey,
    invalidate(): void {
      list.invalidate();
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
      const actions = list.render(width, context?.offset(header.length));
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
